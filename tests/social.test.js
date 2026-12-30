import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/game.js';
import { AccountStore } from '../server/accounts.js';

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSession(id, name, account = null) {
  const messages = [];
  return {
    id,
    name,
    account,
    room: null,
    player: null,
    messages,
    send(msg) {
      messages.push(msg);
    },
    last(type) {
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i].t === type) return messages[i];
      return null;
    },
    clear() {
      messages.length = 0;
    },
  };
}

function setup({ inviteTtlMs = 5000 } = {}) {
  let now = 30_000_000;
  const store = new AccountStore({ file: ':memory:', now: () => now });
  const manager = new RoomManager({
    accounts: store,
    now: () => now,
    random: seeded(77),
    friendInviteTtlMs: inviteTtlMs,
    queueSlowMs: 5000,
    queueFastMs: 2000,
  });
  const sessions = new Map();
  manager.sessions = sessions;
  function addAccount(key) {
    const account = store.createAccount({ username: `user_${key}`, password: 'secret1', name: key.toUpperCase() });
    const session = makeSession(`s-${key}`, key.toUpperCase(), account);
    sessions.set(session.id, session);
    return session;
  }
  return {
    store,
    manager,
    sessions,
    addAccount,
    advance(ms) {
      now += ms;
    },
    now: () => now,
  };
}

function befriend(store, a, b) {
  const req = store.sendFriendRequest(a.account.id, b.account.username);
  store.acceptFriendRequest(b.account.id, req.request.id);
}

test('social: friend requests, online presence and accepted friendships are pushed to both players', () => {
  const { manager, sessions, addAccount } = setup();
  const a = addAccount('alpha');
  const b = addAccount('bravo');
  manager.onAccountOnline(a);

  manager.handle(a, { t: 'friend_request', username: 'user_bravo' });
  assert.equal(a.last('friend_result').ok, true);
  assert.equal(b.last('social').incoming.length, 1);
  assert.equal(b.last('social').incoming[0].from.username, 'user_bravo'.replace('bravo', 'alpha'));
  assert.equal(a.last('social').outgoing.length, 1);

  const requestId = b.last('social').incoming[0].id;
  manager.handle(b, { t: 'friend_accept', id: requestId });
  assert.equal(b.last('friend_result').ok, true);
  const socialA = a.last('social');
  assert.equal(socialA.friends.length, 1);
  assert.equal(socialA.friends[0].username, 'user_bravo');
  assert.equal(socialA.friends[0].online, true);
  assert.equal(socialA.friends[0].status, 'online');
  assert.equal(socialA.outgoing.length, 0);
  assert.equal(b.last('social').friends[0].name, 'ALPHA');

  // Going offline updates the friend's cached presence.
  sessions.delete(b.id);
  manager.onAccountOffline(b.account.id);
  assert.equal(a.last('social').friends[0].online, false);
  assert.equal(a.last('social').friends[0].status, 'offline');

  // Back online and entering a match marks the friend as busy.
  sessions.set(b.id, b);
  manager.onAccountOnline(b);
  assert.equal(a.last('social').friends[0].status, 'online');
  manager.handle(b, { t: 'play', mode: 'rumble', name: 'B' });
  assert.equal(manager.accountStatus(b.account.id), 'busy');
  assert.equal(manager.accountBusy(b.account.id), true);
  manager.broadcastSocial();
  assert.equal(a.last('social').friends[0].status, 'busy');
  manager.handle(b, { t: 'leave' });
  manager.broadcastSocial();
  assert.equal(a.last('social').friends[0].status, 'online');

  // Friend requests to unknown users fail cleanly.
  manager.handle(a, { t: 'friend_request', username: 'no_such_user' });
  assert.equal(a.last('friend_result').code, 'USER_NOT_FOUND');

  // Deleting a friend removes the relationship for both.
  manager.handle(a, { t: 'friend_remove', id: b.account.id });
  assert.equal(a.last('friend_result').ok, true);
  assert.equal(a.last('social').friends.length, 0);
  assert.equal(b.last('social').friends.length, 0);

  // Logged-out visitors get a clear error instead of modifying anything.
  const guest = makeSession('guest', 'GUEST');
  manager.handle(guest, { t: 'friend_request', username: 'user_bravo' });
  assert.equal(guest.last('friend_result').code, 'NOT_AUTHENTICATED');
});

test('social: accepting an invite creates an isolated private duel; leaving closes it and frees the friend', () => {
  const { store, manager, sessions, addAccount } = setup();
  const a = addAccount('alpha');
  const b = addAccount('bravo');
  const guest = makeSession('guest', 'GUEST');
  sessions.set(guest.id, guest);
  befriend(store, a, b);

  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  const sent = a.last('friend_invite_sent');
  assert.ok(sent && sent.invite);
  assert.equal(sent.invite.to.id, b.account.id);
  const received = b.last('friend_invite');
  assert.equal(received.invite.id, sent.invite.id);
  assert.equal(received.invite.from.name, 'ALPHA');
  assert.equal(b.last('social').incomingInvite.id, sent.invite.id);
  assert.equal(a.last('social').invite.id, sent.invite.id);

  manager.handle(b, { t: 'friend_invite_accept', id: sent.invite.id });
  const room = a.room;
  assert.ok(room);
  assert.equal(b.room, room);
  assert.equal(room.privateRoom, true);
  assert.equal(room.mode, 'duel');
  assert.equal(room.phase, 'playing');
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 0);
  assert.deepEqual(a.last('joined').room.private, true);
  assert.deepEqual(b.last('joined').room.friendDuel, true);
  assert.ok(a.last('start'));
  assert.ok(b.last('start'));
  assert.equal(a.last('social').invite, null);
  assert.equal(b.last('social').incomingInvite, null);

  // A public duel player gets the separate shared room, never the private one.
  manager.handle(guest, { t: 'play', mode: 'duel', name: 'GUEST' });
  assert.ok(guest.room);
  assert.notEqual(guest.room, room);
  assert.equal(guest.room.privateRoom, false);
  assert.equal(guest.room.phase, 'waiting');
  assert.equal(guest.room.humans.size, 1);

  // If one friend leaves, the private room closes and the other is returned to
  // the lobby with a `closed` message instead of waiting for a stranger.
  manager.handle(b, { t: 'leave' });
  assert.equal(b.room, null);
  const closed = a.last('closed');
  assert.ok(closed);
  assert.equal(closed.reason, 'friend_left');
  assert.equal(a.room, null);
  assert.equal(manager.rooms.has(room.code), false);
  assert.equal(guest.room.phase, 'waiting', 'the public duel room is unaffected');
  assert.equal(manager.rooms.has(guest.room.code), true);
});

test('social: invite validation, decline/cancel, expiry, busy and offline targets', () => {
  const { store, manager, sessions, addAccount, advance } = setup({ inviteTtlMs: 4000 });
  const a = addAccount('alpha');
  const b = addAccount('bravo');
  const c = addAccount('charlie');
  befriend(store, a, b);

  // Only friends can be invited.
  manager.handle(a, { t: 'friend_invite', to: c.account.id });
  assert.equal(a.last('friend_result').code, 'NOT_FRIENDS');

  // One pending invite per account pair / account.
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  const invite = a.last('friend_invite_sent').invite;
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  assert.equal(a.last('friend_result').code, 'ALREADY_INVITING');

  // The recipient declines.
  manager.handle(b, { t: 'friend_invite_decline', id: invite.id });
  assert.equal(b.last('friend_result').ok, true);
  const declined = a.last('friend_invite_result');
  assert.equal(declined.id, invite.id);
  assert.equal(declined.declined, true);
  assert.equal(a.last('social').invite, null);

  // The sender can cancel.
  manager.handle(b, { t: 'friend_invite', to: a.account.id });
  const cancelId = b.last('friend_invite_sent').invite.id;
  manager.handle(b, { t: 'friend_invite_cancel', id: cancelId });
  assert.equal(b.last('friend_result').ok, true);
  assert.equal(a.last('friend_invite_result').cancelled, true);
  assert.equal(a.last('social').incomingInvite, null);

  // Invitations expire after the configured TTL.
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  const expiringId = a.last('friend_invite_sent').invite.id;
  advance(4000);
  manager.tick();
  const expired = a.last('friend_invite_result');
  assert.equal(expired.id, expiringId);
  assert.equal(expired.expired, true);
  assert.equal(b.last('social').incomingInvite, null);

  // A friend who is in a match/queue cannot be invited.
  manager.handle(b, { t: 'play', mode: 'rumble', name: 'B' });
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  assert.equal(a.last('friend_result').code, 'TARGET_BUSY');
  manager.handle(b, { t: 'leave' });

  // An offline friend cannot be invited; the account disconnecting cancels any
  // already-pending invitations.
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  const pendingId = a.last('friend_invite_sent').invite.id;
  sessions.delete(b.id);
  manager.onAccountOffline(b.account.id);
  assert.equal(a.last('friend_invite_result').cancelled, true);
  assert.equal(a.last('friend_invite_result').id, pendingId);
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  assert.equal(a.last('friend_result').code, 'TARGET_OFFLINE');

  // Inviter busy: the sender cannot invite while in a room.
  sessions.set(b.id, b);
  manager.onAccountOnline(b);
  manager.handle(a, { t: 'play', mode: 'rumble', name: 'A' });
  manager.handle(a, { t: 'friend_invite', to: b.account.id });
  assert.equal(a.last('friend_result').code, 'YOU_BUSY');
});

test('friends: search by username or callsign lists matching players and updates relations', () => {
  const { manager, addAccount } = setup();
  const alice = addAccount('alice');
  const bob = addAccount('bob');
  addAccount('carol');
  manager.onAccountOnline(alice);
  manager.onAccountOnline(bob);

  // Searching from Bob: the self match (Bob) is excluded.
  manager.handle(bob, { t: 'friend_search', query: 'bo' });
  let result = bob.last('friend_search');
  assert.equal(result.ok, true);
  assert.equal(result.results.some((r) => r.username === 'user_bob'), false, 'self must not appear in results');

  // Substring of the username.
  manager.handle(bob, { t: 'friend_search', query: 'user_ali' });
  result = bob.last('friend_search');
  assert.equal(result.ok, true);
  assert.equal(result.results[0].username, 'user_alice');
  assert.equal(result.results[0].uid, alice.account.uid);
  assert.equal(result.results[0].name, 'ALICE');
  assert.equal(result.results[0].relation, 'none');
  assert.equal(result.results[0].status, 'online');
  assert.equal('phone' in result.results[0], false, 'search results never expose phone data');

  // Case-insensitive search by the in-game callsign (name).
  manager.handle(bob, { t: 'friend_search', query: 'alice' });
  result = bob.last('friend_search');
  assert.equal(result.results.some((r) => r.username === 'user_alice'), true, 'callsign / name matches are searchable');

  // Search by partial username of another account.
  manager.handle(bob, { t: 'friend_search', query: 'carol' });
  result = bob.last('friend_search');
  assert.equal(result.results[0].username, 'user_carol');

  // Send a request using the username from the search result.
  manager.handle(bob, { t: 'friend_request', username: 'user_alice' });
  assert.equal(bob.last('friend_result').ok, true);
  manager.handle(bob, { t: 'friend_search', query: 'alice' });
  result = bob.last('friend_search');
  assert.equal(result.results.find((r) => r.username === 'user_alice').relation, 'outgoing');
  manager.handle(alice, { t: 'friend_search', query: 'bob' });
  result = alice.last('friend_search');
  assert.equal(result.results.find((r) => r.username === 'user_bob').relation, 'incoming');

  // Searching by an unknown name returns an empty result list.
  manager.handle(bob, { t: 'friend_search', query: 'no-such-player' });
  result = bob.last('friend_search');
  assert.equal(result.ok, true);
  assert.deepEqual(result.results, []);

  // Empty query returns nothing instead of the whole account list.
  manager.handle(bob, { t: 'friend_search', query: '   ' });
  result = bob.last('friend_search');
  assert.deepEqual(result.results, []);
});

test('friends: add directly by UID with validation, acceptance and reverse-request auto accept', () => {
  const { manager, addAccount } = setup();
  const alice = addAccount('alice');
  const bob = addAccount('bob');
  const carol = addAccount('carol');
  manager.onAccountOnline(alice);
  manager.onAccountOnline(bob);
  manager.onAccountOnline(carol);
  for (const player of [alice, bob, carol]) assert.match(player.account.uid, /^\d{8}$/);

  // A labelled, spaced and hyphenated UID is accepted, and the target's
  // social payload exposes the UID so both ends can display/share it.
  const formatted = `UID ${bob.account.uid.slice(0, 4)}-${bob.account.uid.slice(4)}`;
  manager.handle(alice, { t: 'friend_request_uid', uid: formatted });
  let result = alice.last('friend_result');
  assert.equal(result.ok, true);
  assert.equal(result.action, 'friend_request_uid');
  assert.equal(result.targetUid, bob.account.uid);
  assert.equal(result.targetName, 'BOB');
  assert.ok(result.message.includes(bob.account.uid));
  const incoming = bob.last('social').incoming;
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].from.uid, alice.account.uid);

  // The normal accept path works and friends on both ends carry UIDs.
  const requestId = incoming[0].id;
  manager.handle(bob, { t: 'friend_accept', id: requestId });
  assert.equal(bob.last('friend_result').ok, true);
  assert.equal(alice.last('social').friends[0].uid, bob.account.uid);
  assert.equal(bob.last('social').friends[0].uid, alice.account.uid);
  manager.handle(alice, { t: 'friend_search', query: bob.account.uid });
  assert.equal(alice.last('friend_search').results[0].id, bob.account.id);
  assert.equal(alice.last('friend_search').results[0].uid, bob.account.uid);

  // Duplicate, self, unknown and malformed UIDs are rejected clearly.
  manager.handle(alice, { t: 'friend_request_uid', uid: bob.account.uid });
  assert.equal(alice.last('friend_result').code, 'ALREADY_FRIENDS');
  manager.handle(alice, { t: 'friend_request_uid', uid: alice.account.uid });
  assert.equal(alice.last('friend_result').code, 'SELF_REQUEST');
  manager.handle(carol, { t: 'friend_request_uid', uid: '00000000' });
  assert.equal(carol.last('friend_result').code, 'USER_NOT_FOUND');
  assert.ok(carol.last('friend_result').message.includes('当前服务器'));
  manager.handle(carol, { t: 'friend_request_uid', uid: '1234' });
  assert.equal(carol.last('friend_result').code, 'BAD_UID');
  manager.handle(carol, { t: 'friend_request_uid', uid: '1234abcd' });
  assert.equal(carol.last('friend_result').code, 'BAD_UID');

  // If the other player already sent a request, adding them by UID accepts it
  // immediately and notifies both sides.
  manager.handle(carol, { t: 'friend_request_uid', uid: alice.account.uid });
  assert.equal(carol.last('friend_result').ok, true);
  assert.ok(alice.last('social').incoming.some((r) => r.from.id === carol.account.id));
  manager.handle(alice, { t: 'friend_request_uid', uid: carol.account.uid });
  result = alice.last('friend_result');
  assert.equal(result.ok, true);
  assert.equal(result.action, 'friend_request_uid');
  const notified = carol.last('friend_result');
  assert.equal(notified.code, 'FRIEND_ACCEPTED');
  assert.equal(notified.action, 'friend_request_auto_accepted');
  assert.ok(alice.last('social').friends.some((friend) => friend.id === carol.account.id));
  assert.ok(carol.last('social').friends.some((friend) => friend.id === alice.account.id));
  assert.ok(carol.last('social').friends.every((friend) => /^\d{8}$/.test(friend.uid)));
});
