import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/game.js';
import { TICK_DT, MATCH } from '../shared/defs.js';

function makeSession(id, name) {
  return {
    id,
    name,
    room: null,
    player: null,
    messages: [],
    send(message) {
      this.messages.push(message);
    },
    last(t) {
      for (let i = this.messages.length - 1; i >= 0; i--) {
        if (this.messages[i].t === t) return this.messages[i];
      }
      return null;
    },
  };
}

function makeManager() {
  let seed = 20261227;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return new RoomManager({ send: (session, message) => session.send(message), random });
}

test('room code: host creates a 5V5 room, a friend joins by code, the host starts with AI fill', () => {
  const manager = makeManager();
  const host = makeSession('h1', 'HOST');
  const guest = makeSession('g1', 'GUEST');

  manager.handle(host, { t: 'room_create', mode: 'team', name: 'HOST' });
  const joinedHost = host.last('joined');
  assert.ok(joinedHost, 'creating a room seats the host immediately');
  assert.equal(joinedHost.room.mode, 'team');
  assert.equal(joinedHost.room.phase, 'waiting');
  assert.equal(joinedHost.room.private, true);
  assert.equal(joinedHost.room.hostId, 'h1');
  assert.match(joinedHost.room.code, /^[A-Z0-9]{5}$/);
  assert.equal(joinedHost.roster.filter((p) => !p.isBot).length, 1);
  assert.equal(joinedHost.roster.length, 10, 'a 5V5 room is filled to ten with AI');
  assert.equal(manager.teamQueue.size, 0, 'room-code play must not use the legacy public queue');
  assert.equal(manager.publicRooms(), 0, 'room-code rooms do not show up as public rooms');

  manager.handle(guest, { t: 'room_join', code: joinedHost.room.code.toLowerCase(), name: 'GUEST' });
  const joinedGuest = guest.last('joined');
  assert.ok(joinedGuest, 'the room code is accepted case-insensitively');
  assert.equal(joinedGuest.room.code, joinedHost.room.code);
  assert.equal(joinedGuest.room.phase, 'waiting');
  assert.equal(joinedGuest.roster.filter((p) => !p.isBot).length, 2);
  assert.equal(joinedGuest.roster.length, 10);
  assert.equal(manager.rooms.size, 1, 'both players share the same room');
  const rosterOnHost = host.messages.filter((m) => m.t === 'roster').pop();
  assert.equal(rosterOnHost.roster.filter((p) => !p.isBot).length, 2);
  assert.equal(rosterOnHost.room.hostId, 'h1');

  manager.handle(guest, { t: 'room_start' });
  assert.equal(guest.last('error').code, 'NOT_HOST');
  assert.equal(manager.rooms.get(joinedHost.room.code).phase, 'waiting');

  manager.handle(host, { t: 'room_start' });
  const room = manager.rooms.get(joinedHost.room.code);
  assert.equal(room.phase, 'playing');
  assert.equal(host.messages.some((m) => m.t === 'start'), true);
  assert.equal(guest.messages.some((m) => m.t === 'start'), true);
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 8);
});

test('room code: unknown and full rooms are rejected with clear errors', () => {
  const manager = makeManager();
  const ghost = makeSession('x', 'GHOST');
  manager.handle(ghost, { t: 'room_join', code: 'ZZZZZ', name: 'GHOST' });
  assert.equal(ghost.last('error').code, 'ROOM_NOT_FOUND');
  assert.equal(ghost.room, null);

  const host = makeSession('h', 'HOST');
  manager.handle(host, { t: 'room_create', mode: 'rumble', name: 'HOST' });
  const code = host.last('joined').room.code;
  for (let i = 1; i < 8; i++) {
    const guest = makeSession(`g${i}`, `GUEST${i}`);
    manager.handle(guest, { t: 'room_join', code, name: `GUEST${i}` });
    assert.ok(guest.last('joined'), `guest ${i} should enter the 8-player rumble room`);
  }
  const extra = makeSession('extra', 'EXTRA');
  manager.handle(extra, { t: 'room_join', code, name: 'EXTRA' });
  assert.equal(extra.last('error').code, 'ROOM_FULL');
  assert.equal(extra.room, null);
  assert.equal(manager.rooms.get(code).humans.size, 8);

  const bad = makeSession('bad', 'BAD');
  manager.handle(bad, { t: 'room_create', mode: 'no-such-mode', name: 'BAD' });
  assert.equal(bad.last('error').code, 'NO_MODE');
  assert.equal(manager.rooms.size, 1, 'a failed room create must not leave a room behind');
});

test('room code: a private 5V5 match restarts in the same room instead of requeueing', () => {
  const manager = makeManager();
  const host = makeSession('h', 'HOST');
  const guest = makeSession('g', 'GUEST');
  manager.handle(host, { t: 'room_create', mode: 'team', name: 'HOST' });
  const code = host.last('joined').room.code;
  manager.handle(guest, { t: 'room_join', code, name: 'GUEST' });
  manager.handle(host, { t: 'room_start' });
  const room = manager.rooms.get(code);

  room.endMatch('score');
  assert.equal(room.phase, 'ended');
  const ticks = Math.ceil(MATCH.restartDelay / TICK_DT) + 2;
  for (let i = 0; i < ticks; i++) room.tick();
  assert.equal(room.phase, 'playing', 'the room starts its next round automatically');
  assert.equal(manager.teamQueue.size, 0, 'room-code players are never put into public matchmaking');
  assert.equal(manager.rooms.has(code), true);
  assert.equal(room.humans.size, 2);
  assert.equal(host.messages.some((m) => m.t === 'queue'), false);

  room.endMatch('time');
  manager.handle(host, { t: 'rematch' });
  assert.equal(room.phase, 'playing', 'the rematch button starts the next round in place');
  assert.equal(manager.teamQueue.size, 0);
});

test('room code: rumble fills AI, and when the host leaves the remaining player becomes host', () => {
  const manager = makeManager();
  const host = makeSession('h', 'HOST');
  const guest = makeSession('g', 'GUEST');
  manager.handle(host, { t: 'room_create', mode: 'rumble', name: 'HOST' });
  const code = host.last('joined').room.code;
  let room = manager.rooms.get(code);
  assert.equal(room.phase, 'waiting');
  assert.equal(room.bots.size, 5, 'one human + five AI = six players');

  manager.handle(guest, { t: 'room_join', code, name: 'GUEST' });
  room = manager.rooms.get(code);
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 4);

  manager.handle(host, { t: 'leave' });
  assert.equal(host.room, null);
  assert.equal(room.humans.size, 1, 'the room stays open for the guest');
  assert.equal(room.hostId, 'g', 'host is transferred to the remaining player');
  const lastRoster = guest.messages.filter((m) => m.t === 'roster').pop();
  assert.equal(lastRoster.room.hostId, 'g');
  assert.equal(room.phase, 'waiting');

  manager.handle(guest, { t: 'room_start' });
  assert.equal(room.phase, 'playing');
  assert.equal(guest.messages.some((m) => m.t === 'start'), true);
  assert.equal(manager.rooms.has(code), true);
});

test('room code: a 1V1 room waits for the host, starts with two humans and no AI', () => {
  const manager = makeManager();
  const host = makeSession('h', 'HOST');
  const guest = makeSession('g', 'GUEST');
  manager.handle(host, { t: 'room_create', mode: 'duel', name: 'HOST' });
  const joinedHost = host.last('joined');
  assert.ok(joinedHost, 'creating a 1V1 room seats the host');
  assert.equal(joinedHost.room.mode, 'duel');
  assert.equal(joinedHost.room.phase, 'waiting');
  assert.equal(joinedHost.room.private, true);
  assert.equal(joinedHost.room.friendDuel, false);
  assert.equal(joinedHost.room.maxHumans, 2);
  assert.equal(joinedHost.roster.filter((p) => !p.isBot).length, 1);
  assert.equal(joinedHost.roster.length, 1, 'a 1V1 room never adds AI');
  const code = joinedHost.room.code;

  manager.handle(host, { t: 'room_start' });
  assert.equal(host.last('error').code, 'NEED_OPPONENT');
  const room = manager.rooms.get(code);
  assert.equal(room.phase, 'waiting', 'the host cannot start a 1V1 alone');

  manager.handle(guest, { t: 'room_join', code: code.toLowerCase(), name: 'GUEST' });
  const joinedGuest = guest.last('joined');
  assert.ok(joinedGuest, 'the second player joins by room code');
  assert.equal(joinedGuest.room.phase, 'waiting', 'room-code 1V1 waits for the host to start');
  assert.equal(guest.messages.some((m) => m.t === 'start'), false);
  assert.equal(room.phase, 'waiting');
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 0);

  const extra = makeSession('x', 'EXTRA');
  manager.handle(extra, { t: 'room_join', code, name: 'EXTRA' });
  assert.equal(extra.last('error').code, 'ROOM_FULL');
  assert.equal(room.humans.size, 2);

  manager.handle(host, { t: 'room_start' });
  assert.equal(room.phase, 'playing');
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 0);
  assert.equal(host.messages.some((m) => m.t === 'start'), true);
  assert.equal(guest.messages.some((m) => m.t === 'start'), true);
});

test('room code: leaving a 1V1 room keeps it open, returns to waiting and transfers host', () => {
  const manager = makeManager();
  const host = makeSession('h', 'HOST');
  const guest = makeSession('g', 'GUEST');
  manager.handle(host, { t: 'room_create', mode: 'duel', name: 'HOST' });
  const code = host.last('joined').room.code;
  manager.handle(guest, { t: 'room_join', code, name: 'GUEST' });
  const room = manager.rooms.get(code);
  manager.handle(host, { t: 'room_start' });
  assert.equal(room.phase, 'playing');

  manager.handle(guest, { t: 'leave' });
  assert.equal(room.humans.size, 1);
  assert.equal(room.hostId, 'h');
  assert.equal(room.phase, 'waiting', 'the room waits for a new opponent instead of closing');
  assert.equal(room.humans.has('h'), true);
  const waited = host.messages.filter((m) => m.t === 'wait').pop();
  assert.ok(waited && waited.mode === 'duel');

  const third = makeSession('t', 'THIRD');
  manager.handle(third, { t: 'room_join', code, name: 'THIRD' });
  assert.equal(third.last('joined').room.phase, 'waiting');
  assert.equal(room.humans.size, 2);
  manager.handle(host, { t: 'room_start' });
  assert.equal(room.phase, 'playing');

  manager.handle(host, { t: 'leave' });
  assert.equal(room.humans.size, 1);
  assert.equal(room.hostId, 't', 'the remaining player becomes host');
  assert.equal(room.phase, 'waiting');
  assert.equal(manager.rooms.has(code), true);

  const fourth = makeSession('f', 'FOURTH');
  manager.handle(fourth, { t: 'room_join', code, name: 'FOURTH' });
  assert.equal(room.humans.size, 2);
  manager.handle(third, { t: 'room_start' });
  assert.equal(room.phase, 'playing');
  assert.ok(third.messages.some((m) => m.t === 'start'));
  assert.ok(fourth.messages.some((m) => m.t === 'start'));
});
