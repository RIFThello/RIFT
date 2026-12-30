import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createRiftServer } from '../server/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class TestClient {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.messages = [];
    this.cursor = 0;
    this.waiters = [];
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      this.messages.push(msg);
      for (const w of [...this.waiters]) {
        if (w.pred(msg)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          clearTimeout(w.timer);
          // A matched waiter consumes this message, so a later next() call
          // must not return the same buffered message again.
          this.cursor = this.messages.length;
          w.resolve(msg);
        }
      }
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }
  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }
  next(pred, timeout = 4000) {
    for (let i = this.cursor; i < this.messages.length; i++) {
      if (pred(this.messages[i])) {
        this.cursor = i + 1;
        return Promise.resolve(this.messages[i]);
      }
    }
    return new Promise((resolve, reject) => {
      const w = {
        pred,
        resolve,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          reject(new Error(`Timed out waiting for message; buffered: ${this.messages.slice(-6).map((m) => m.t).join(',')}`));
        }, timeout),
      };
      this.waiters.push(w);
    });
  }
  close() {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.once('close', resolve);
      this.ws.close();
    });
  }
}

test('network: online duel lifecycle, snapshots, ping and switching to rumble', async () => {
  const server = await createRiftServer({ port: 0, host: '127.0.0.1', quiet: true, accountFile: ':memory:' });
  const base = `http://127.0.0.1:${server.port}`;
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const a = new TestClient(wsUrl);
  const b = new TestClient(wsUrl);
  try {
    await Promise.all([a.open(), b.open()]);
    const welcomeA = await a.next((m) => m.t === 'welcome');
    await b.next((m) => m.t === 'welcome');
    assert.equal(welcomeA.tickRate, 40);
    assert.equal(welcomeA.snapshotRate, 20);
    const online = await a.next((m) => m.t === 'online' && m.online >= 2);
    assert.ok(online.modes && typeof online.modes.duel === 'number');

    // First duel player waits; no bots, no clock.
    a.send({ t: 'play', mode: 'duel', name: 'ALPHA' });
    const joinedA = await a.next((m) => m.t === 'joined');
    assert.equal(joinedA.room.mode, 'duel');
    assert.equal(joinedA.room.phase, 'waiting');
    assert.equal(joinedA.roster.length, 1);
    assert.equal(joinedA.room.maxHumans, 2);
    await a.next((m) => m.t === 's' && m.phase === 'waiting');

    // Second human starts the 1v1.
    b.send({ t: 'play', mode: 'duel', name: 'BRAVO' });
    const joinedB = await b.next((m) => m.t === 'joined');
    assert.equal(joinedB.room.mode, 'duel');
    assert.equal(joinedB.you !== joinedA.you, true);
    await a.next((m) => m.t === 'start');
    await b.next((m) => m.t === 'start');
    const roster2 = await a.next((m) => m.t === 'roster' && m.roster.length === 2);
    assert.deepEqual(roster2.roster.map((p) => p.name).sort(), ['ALPHA', 'BRAVO']);
    assert.ok(roster2.roster.every((p) => p.isBot === false));
    assert.equal(roster2.room.phase, 'playing');

    // A third human is rejected by the full duel room.
    const c = new TestClient(wsUrl);
    await c.open();
    await c.next((m) => m.t === 'welcome');
    c.send({ t: 'play', mode: 'duel', name: 'THIRD' });
    const err = await c.next((m) => m.t === 'error');
    assert.equal(err.code, 'ROOM_FULL');
    await c.close();

    // Move and rotate on the server through real 40 Hz inputs.
    const start = await a.next((m) => m.t === 's' && m.phase === 'playing' && m.me);
    const p0 = start.players.find((p) => p.id === joinedA.you);
    assert.equal(start.players.length, 2);
    assert.equal(start.mode, 'duel');
    assert.deepEqual(start.teamScores, [0, 0]);
    for (let seq = 1; seq <= 12; seq++) {
      a.send({ t: 'input', seq, forward: 0, strafe: 1, yaw: seq * 0.05, pitch: 0, jump: false, sprint: false, crouch: false, ads: false, adsSlow: 0.72, fire: false, rtt: 12 });
      await new Promise((r) => setTimeout(r, 12));
    }
    const snap = await a.next((m) => m.t === 's' && m.ack >= 12);
    const p1 = snap.players.find((p) => p.id === joinedA.you);
    assert.ok(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 0.2, 'server should move player from inputs');
    assert.ok(Math.abs(p1.yaw - 0.6) < 0.06, `server should apply view yaw from inputs, got ${p1.yaw}`);
    assert.equal(typeof snap.me.weapon, 'number');
    assert.equal(snap.me.weapons.length, 4);
    assert.equal(snap.me.shield, 75);
    assert.equal(snap.me.crouch ?? snap.me.cr, 0);

    // ADS input is accepted and reflected in the self snapshot.
    for (let seq = 13; seq <= 22; seq++) {
      a.send({ t: 'input', seq, forward: 0, strafe: 0, yaw: 0.6, pitch: 0, jump: false, sprint: false, crouch: false, ads: true, adsSlow: 0.72, fire: false, rtt: 10 });
      await new Promise((r) => setTimeout(r, 12));
    }
    const adsSnap = await a.next((m) => m.t === 's' && m.ack >= 22);
    assert.equal(adsSnap.players.find((p) => p.id === joinedA.you).a, 1, 'own ADS flag should be broadcast in snapshots');

    // Weapon switch request takes effect on the server.
    a.send({ t: 'switch', slot: 2 });
    const switched = await a.next((m) => m.t === 's' && m.me && m.me.weapon === 2);
    assert.equal(switched.me.weapons[2].ammo, 10);

    a.send({ t: 'ping', c: 12345 });
    const pong = await a.next((m) => m.t === 'pong');
    assert.equal(pong.c, 12345);

    const health = await (await fetch(`${base}/healthz`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.name, 'RIFT');
    assert.equal(health.online, 2);
    assert.equal(health.rooms, 1);

    // Opponent leaves mid-duel: the survivor goes back to an online waiting room.
    await b.close();
    const wait = await a.next((m) => m.t === 'wait');
    assert.equal(wait.mode, 'duel');
    const roster1 = await a.next((m) => m.t === 'roster' && m.roster.length === 1);
    assert.equal(roster1.room.phase, 'waiting');
    assert.equal(roster1.roster[0].name, 'ALPHA');

    // The survivor switches to rumble: a fresh mode room with 5 bots and 6 total.
    a.send({ t: 'play', mode: 'rumble', name: 'ALPHA' });
    const joinedRumble = await a.next((m) => m.t === 'joined' && m.room.mode === 'rumble');
    assert.equal(joinedRumble.roster.length, 6);
    assert.equal(joinedRumble.room.targetKills, 20);
    assert.equal(joinedRumble.roster.filter((p) => p.isBot).length, 5);
    const rumbleSnap = await a.next((m) => m.t === 's' && m.phase === 'playing' && m.players.length === 6);
    assert.ok(rumbleSnap.players.some((p) => p.w === 3), 'rumble bots should include the shotgun user');
    a.send({ t: 'play', mode: 'no-such-mode', name: 'ALPHA' });
    assert.equal((await a.next((m) => m.t === 'error')).code, 'NO_MODE');
  } finally {
    await Promise.allSettled([a.close(), b.close()]);
    await server.close();
  }
});

test('network: 5V5 queue countdown starts at 2 players, shortens at 4, and starts one 10-player match', async () => {
  const server = await createRiftServer({
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    accountFile: ':memory:',
    queueSlowMs: 800,
    queueFastMs: 200,
  });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const clients = [new TestClient(wsUrl), new TestClient(wsUrl), new TestClient(wsUrl), new TestClient(wsUrl)];
  const [a, b, c, d] = clients;
  try {
    await Promise.all(clients.map((cl) => cl.open()));
    await Promise.all(clients.map((cl) => cl.next((m) => m.t === 'welcome')));

    a.send({ t: 'play', mode: 'team', name: 'ALPHA' });
    const q1 = await a.next((m) => m.t === 'queue');
    assert.equal(q1.count, 1);
    assert.equal(q1.stage, 'none', 'one player must not start the countdown');
    assert.equal(q1.remainingMs, 0);
    assert.equal(q1.players.length, 1);
    assert.equal(a.messages.some((m) => m.t === 'joined'), false, 'no room is created before the countdown ends');

    b.send({ t: 'play', mode: 'team', name: 'BRAVO' });
    const q2 = await a.next((m) => m.t === 'queue' && m.count === 2);
    assert.equal(q2.stage, 'slow');
    assert.ok(q2.remainingMs > 0 && q2.remainingMs <= 800);
    assert.equal(q2.slowMs, 800);
    const q2b = await b.next((m) => m.t === 'queue' && m.count === 2);
    assert.equal(q2b.stage, 'slow');
    assert.equal(b.messages.some((m) => m.t === 'joined'), false);

    await new Promise((r) => setTimeout(r, 150));
    c.send({ t: 'play', mode: 'team', name: 'CHARLIE' });
    const q3 = await a.next((m) => m.t === 'queue' && m.count === 3);
    assert.equal(q3.stage, 'slow', 'a third player keeps the 5-minute style countdown');
    assert.ok(q3.remainingMs < 800 && q3.remainingMs > 200, `third player must not reset the timer, got ${q3.remainingMs}`);

    d.send({ t: 'play', mode: 'team', name: 'DELTA' });
    const q4 = await a.next((m) => m.t === 'queue' && m.count === 4);
    assert.equal(q4.stage, 'fast');
    assert.ok(q4.remainingMs > 0 && q4.remainingMs <= 200, `fourth player should shorten the countdown, got ${q4.remainingMs}`);
    assert.equal(q4.fastMs, 200);

    const joined = await Promise.all(clients.map((cl) => cl.next((m) => m.t === 'joined', 4000)));
    for (const j of joined) {
      assert.equal(j.room.mode, 'team');
      assert.equal(j.room.phase, 'playing');
      assert.equal(j.room.targetKills, 30);
      assert.equal(j.room.teamSize, 5);
      assert.equal(j.room.private, false);
    }
    assert.equal(new Set(joined.map((j) => j.room.code)).size, 1, 'everyone enters the same room');
    const roster = await a.next((m) => m.t === 'roster' && m.room.mode === 'team' && m.roster.filter((p) => !p.isBot).length === 4);
    assert.equal(roster.roster.length, 10);
    assert.equal(roster.roster.filter((p) => p.team === 0).length, 5);
    assert.equal(roster.roster.filter((p) => p.team === 1).length, 5);
    assert.equal(roster.roster.filter((p) => p.isBot).length, 6);
    assert.deepEqual(roster.roster.filter((p) => !p.isBot).map((p) => p.name).sort(), ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA']);

    const snap = await a.next((m) => m.t === 's' && m.players.length === 10);
    assert.equal(snap.mode, 'team');
    assert.deepEqual(snap.teamScores, [0, 0]);
    const me = snap.players.find((p) => p.id === joined[0].you);
    assert.ok(me.tm === 0 || me.tm === 1);
    assert.deepEqual(server.manager.modeCounts(), { team: 4, rumble: 0, duel: 0 });
    assert.equal(server.manager.teamQueue.size, 0);
  } finally {
    await Promise.allSettled(clients.map((cl) => cl.close()));
    await server.close();
  }
});

test('network: the 2-player 5V5 countdown expires by itself and fills both teams with bots', async () => {
  const server = await createRiftServer({
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    accountFile: ':memory:',
    queueSlowMs: 260,
    queueFastMs: 120,
  });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const a = new TestClient(wsUrl);
  const b = new TestClient(wsUrl);
  try {
    await Promise.all([a.open(), b.open()]);
    await Promise.all([a.next((m) => m.t === 'welcome'), b.next((m) => m.t === 'welcome')]);
    a.send({ t: 'play', mode: 'team', name: 'ONE' });
    await a.next((m) => m.t === 'queue' && m.count === 1);
    b.send({ t: 'play', mode: 'team', name: 'TWO' });
    const q = await b.next((m) => m.t === 'queue' && m.count === 2);
    assert.equal(q.stage, 'slow');
    assert.equal(q.count, 2);
    const joinedA = await a.next((m) => m.t === 'joined', 2500);
    const joinedB = await b.next((m) => m.t === 'joined', 2500);
    assert.equal(joinedA.room.code, joinedB.room.code);
    const roster = await a.next((m) => m.t === 'roster' && m.roster.length === 10);
    assert.equal(roster.roster.filter((p) => !p.isBot).length, 2);
    assert.equal(roster.roster.filter((p) => p.isBot).length, 8);
    assert.equal(roster.roster.filter((p) => p.team === 0).length, 5);
    assert.equal(roster.roster.filter((p) => p.team === 1).length, 5);
    assert.equal(server.manager.teamQueue.size, 0);
  } finally {
    await Promise.allSettled([a.close(), b.close()]);
    await server.close();
  }
});

test('network: accounts register/login/resume and phone binding enforces the two-account limit', async () => {
  const server = await createRiftServer({ port: 0, host: '127.0.0.1', quiet: true, accountFile: ':memory:' });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const a = new TestClient(wsUrl);
  const b = new TestClient(wsUrl);
  const c = new TestClient(wsUrl);
  const extra = [];
  try {
    await Promise.all([a.open(), b.open(), c.open()]);
    await Promise.all([a.next((m) => m.t === 'welcome'), b.next((m) => m.t === 'welcome'), c.next((m) => m.t === 'welcome')]);

    a.send({ t: 'register', username: 'net_alpha', password: 'secret1', name: '夜航' });
    const authA = await a.next((m) => m.t === 'auth');
    assert.equal(authA.ok, true);
    assert.equal(authA.account.username, 'net_alpha');
    assert.equal(authA.account.name, '夜航');
    assert.equal(authA.account.phoneBound, false);
    assert.equal(typeof authA.token, 'string');
    assert.equal(authA.account.salt, undefined);
    assert.equal(authA.account.passwordHash, undefined);
    assert.equal(authA.loadout.lr8.mag, 'none');

    // Account-bound gunsmith loadout: valid ids are stored, unavailable ids
    // fall back to none, and login/resume return the saved selection.
    a.send({
      t: 'loadout_set',
      loadout: {
        lr8: { muzzle: 'muzzleBrake', optic: 'precise', grip: 'vertical', mag: 'extended' },
        vk7: { muzzle: 'not-real', mag: 'fast' },
      },
    });
    const savedLoadout = await a.next((m) => m.t === 'loadout');
    assert.equal(savedLoadout.ok, true);
    assert.equal(savedLoadout.loadout.lr8.mag, 'extended');
    assert.equal(savedLoadout.loadout.lr8.optic, 'precise');
    assert.equal(savedLoadout.loadout.vk7.muzzle, 'none');
    assert.equal(savedLoadout.loadout.vk7.mag, 'fast');

    b.send({ t: 'register', username: 'net_bravo', password: 'secret2', name: '赤隼' });
    const authB = await b.next((m) => m.t === 'auth');
    assert.equal(authB.ok, true);
    c.send({ t: 'register', username: 'net_charlie', password: 'secret3', name: '北辰' });
    const authC = await c.next((m) => m.t === 'auth');
    assert.equal(authC.ok, true);

    // Duplicate names and wrong passwords report friendly errors.
    const dup = new TestClient(wsUrl);
    extra.push(dup);
    await dup.open();
    await dup.next((m) => m.t === 'welcome');
    dup.send({ t: 'register', username: 'NET_ALPHA', password: 'whatever', name: 'DUP' });
    assert.equal((await dup.next((m) => m.t === 'auth')).code, 'USERNAME_TAKEN');
    dup.send({ t: 'login', username: 'net_alpha', password: 'wrong-password' });
    assert.equal((await dup.next((m) => m.t === 'auth')).code, 'INVALID_CREDENTIALS');

    // Logout revokes the token; a fresh password login returns a usable token.
    a.send({ t: 'logout' });
    assert.equal((await a.next((m) => m.t === 'auth' && m.loggedOut)).ok, false);
    a.send({ t: 'login', username: 'net_alpha', password: 'secret1' });
    const relogin = await a.next((m) => m.t === 'auth' && m.ok);
    assert.notEqual(relogin.token, authA.token);
    assert.equal(relogin.account.name, '夜航');
    assert.equal(relogin.loadout.lr8.mag, 'extended');

    const resume = new TestClient(wsUrl);
    extra.push(resume);
    await resume.open();
    await resume.next((m) => m.t === 'welcome');
    resume.send({ t: 'auth', token: relogin.token });
    const resumed = await resume.next((m) => m.t === 'auth');
    assert.equal(resumed.ok, true);
    assert.equal(resumed.account.id, authA.account.id);
    assert.equal(resumed.loadout.lr8.optic, 'precise');
    assert.equal(resumed.loadout.vk7.mag, 'fast');
    // The logged-out token is no longer accepted.
    const stale = new TestClient(wsUrl);
    extra.push(stale);
    await stale.open();
    await stale.next((m) => m.t === 'welcome');
    stale.send({ t: 'auth', token: authA.token });
    assert.equal((await stale.next((m) => m.t === 'auth')).code, 'INVALID_TOKEN');

    // Phone binding: one number may be bound to at most two accounts.
    const phone = '13800138000';
    a.send({ t: 'phone_code', phone });
    const codeA = await a.next((m) => m.t === 'phone_code');
    assert.equal(codeA.ok, true);
    assert.match(codeA.devCode, /^\d{6}$/, 'LAN/dev mode returns a demo code');
    assert.equal(codeA.phoneMasked, '138****8000');
    a.send({ t: 'phone_bind', phone, code: codeA.devCode === '000000' ? '111111' : '000000' });
    assert.equal((await a.next((m) => m.t === 'phone_bind')).code, 'INVALID_CODE');
    a.send({ t: 'phone_bind', phone, code: codeA.devCode });
    const bindA = await a.next((m) => m.t === 'phone_bind' && m.ok);
    assert.equal(bindA.account.phoneBound, true);
    assert.equal(bindA.account.phoneMasked, '138****8000');
    assert.equal(bindA.account.phone, undefined);

    b.send({ t: 'phone_code', phone });
    const codeB = await b.next((m) => m.t === 'phone_code');
    assert.equal(codeB.ok, true);
    b.send({ t: 'phone_bind', phone, code: codeB.devCode });
    assert.equal((await b.next((m) => m.t === 'phone_bind')).ok, true);

    c.send({ t: 'phone_code', phone });
    const limit = await c.next((m) => m.t === 'phone_code');
    assert.equal(limit.ok, false);
    assert.equal(limit.code, 'PHONE_LIMIT');

    // Logged-out visitors cannot request a binding code.
    c.send({ t: 'logout' });
    await c.next((m) => m.t === 'auth' && m.loggedOut);
    c.send({ t: 'phone_code', phone });
    assert.equal((await c.next((m) => m.t === 'phone_code')).code, 'NOT_AUTHENTICATED');
  } finally {
    await Promise.allSettled([a, b, c, ...extra].map((cl) => cl.close()));
    await server.close();
  }
});

test('network: friends, online invitations and an isolated private duel lifecycle', async () => {
  const server = await createRiftServer({
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    accountFile: ':memory:',
    friendInviteTtlMs: 4000,
  });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const a = new TestClient(wsUrl);
  const b = new TestClient(wsUrl);
  const c = new TestClient(wsUrl);
  try {
    await Promise.all([a.open(), b.open(), c.open()]);
    await Promise.all([a.next((m) => m.t === 'welcome'), b.next((m) => m.t === 'welcome'), c.next((m) => m.t === 'welcome')]);
    a.send({ t: 'register', username: 'friend_a', password: 'secret1', name: 'ALPHA' });
    const authA = await a.next((m) => m.t === 'auth');
    b.send({ t: 'register', username: 'friend_b', password: 'secret1', name: 'BRAVO' });
    const authB = await b.next((m) => m.t === 'auth');
    c.send({ t: 'register', username: 'friend_c', password: 'secret1', name: 'CHARLIE' });
    const authC = await c.next((m) => m.t === 'auth');
    assert.ok(authA.ok && authB.ok && authC.ok);

    // Friend request -> accept.
    a.send({ t: 'friend_request', username: 'friend_b' });
    assert.equal((await a.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const incoming = await b.next((m) => m.t === 'social' && m.incoming && m.incoming.length === 1);
    const requestId = incoming.incoming[0].id;
    assert.equal(incoming.incoming[0].from.name, 'ALPHA');
    b.send({ t: 'friend_accept', id: requestId });
    assert.equal((await b.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const socialA = await a.next((m) => m.t === 'social' && m.friends.length === 1);
    assert.equal(socialA.friends[0].name, 'BRAVO');
    assert.equal(socialA.friends[0].online, true);
    assert.equal(socialA.friends[0].status, 'online');

    // A friend request to a third player is not a friendship yet.
    c.send({ t: 'friend_invite', to: authA.account.id });
    assert.equal((await c.next((m) => m.t === 'friend_result')).code, 'NOT_FRIENDS');

    // Invite -> target sees it -> accept -> both enter a private duel.
    a.send({ t: 'friend_invite', to: authB.account.id });
    const sent = await a.next((m) => m.t === 'friend_invite_sent');
    assert.equal(sent.invite.to.name, 'BRAVO');
    const pushed = await b.next((m) => m.t === 'friend_invite');
    assert.equal(pushed.invite.id, sent.invite.id);
    assert.equal(pushed.invite.from.name, 'ALPHA');
    assert.equal((await a.next((m) => m.t === 'social' && m.invite && m.invite.id === sent.invite.id)).invite.to.name, 'BRAVO');

    b.send({ t: 'friend_invite_accept', id: pushed.invite.id });
    const [joinedA, joinedB] = await Promise.all([
      a.next((m) => m.t === 'joined' && m.room.mode === 'duel'),
      b.next((m) => m.t === 'joined' && m.room.mode === 'duel'),
    ]);
    assert.equal(joinedA.room.private, true);
    assert.equal(joinedB.room.private, true);
    assert.equal(joinedA.room.friendDuel, true);
    const acceptedForA = await a.next((m) => m.t === 'friend_invite_result' && m.accepted === true && m.id === pushed.invite.id);
    assert.equal(acceptedForA.accepted, true);
    assert.equal((await b.next((m) => m.t === 'friend_result')).ok, true);
    assert.ok(await a.next((m) => m.t === 'start'));
    assert.ok(await b.next((m) => m.t === 'start'));
    // The final roster broadcast arrives as part of starting the private room.
    const privateRoster = await a.next((m) => m.t === 'roster' && m.roster.length === 2 && m.roster.every((p) => !p.isBot));
    assert.deepEqual(privateRoster.roster.map((p) => p.name).sort(), ['ALPHA', 'BRAVO']);
    const privateRosterB = await b.next((m) => m.t === 'roster' && m.roster.length === 2 && m.roster.every((p) => !p.isBot));
    assert.deepEqual(privateRosterB.roster.map((p) => p.name).sort(), ['ALPHA', 'BRAVO']);

    // A public duel player stays in the separate shared room.
    c.send({ t: 'play', mode: 'duel', name: 'CHARLIE' });
    const joinedC = await c.next((m) => m.t === 'joined');
    assert.equal(joinedC.room.mode, 'duel');
    assert.equal(joinedC.room.phase, 'waiting');
    assert.equal(joinedC.room.private, false);
    assert.equal(joinedC.roster.length, 1);
    assert.equal(server.manager.publicRooms(), 1, 'only the public duel room is listed publicly');

    // When the friend leaves, the other is returned to the lobby immediately.
    a.send({ t: 'leave' });
    assert.equal((await a.next((m) => m.t === 'left')).t, 'left');
    const closed = await b.next((m) => m.t === 'closed');
    assert.equal(closed.reason, 'friend_left');
    assert.match(closed.text, /ALPHA/);
    assert.equal((await a.next((m) => m.t === 'social' && m.friends.length === 1)).friends[0].status, 'online');

    // The friend can now invite the other direction and cancel it.
    b.send({ t: 'friend_invite', to: authA.account.id });
    const sentB = await b.next((m) => m.t === 'friend_invite_sent');
    await a.next((m) => m.t === 'friend_invite' && m.invite.id === sentB.invite.id);
    b.send({ t: 'friend_invite_cancel', id: sentB.invite.id });
    assert.equal((await b.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const cancelled = await a.next((m) => m.t === 'friend_invite_result' && m.id === sentB.invite.id);
    assert.equal(cancelled.cancelled, true);

    // Going offline makes an invitation impossible and cleans pending ones.
    a.send({ t: 'friend_invite', to: authB.account.id });
    await a.next((m) => m.t === 'friend_invite_sent');
    await b.close();
    const offlineResult = await a.next((m) => m.t === 'friend_invite_result' && m.cancelled === true);
    assert.ok(offlineResult);
    a.send({ t: 'friend_invite', to: authB.account.id });
    assert.equal((await a.next((m) => m.t === 'friend_result')).code, 'TARGET_OFFLINE');
  } finally {
    await Promise.allSettled([a.close(), b.close(), c.close()]);
    await server.close();
  }
});

test('network: friend requests can be sent directly by public UID', async () => {
  const server = await createRiftServer({ port: 0, host: '127.0.0.1', quiet: true, accountFile: ':memory:' });
  const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
  const a = new TestClient(wsUrl);
  const b = new TestClient(wsUrl);
  try {
    await Promise.all([a.open(), b.open()]);
    await Promise.all([a.next((m) => m.t === 'welcome'), b.next((m) => m.t === 'welcome')]);
    a.send({ t: 'register', username: 'uid_friend_a', password: 'secret1', name: 'ALPHA' });
    const authA = await a.next((m) => m.t === 'auth');
    b.send({ t: 'register', username: 'uid_friend_b', password: 'secret1', name: 'BRAVO' });
    const authB = await b.next((m) => m.t === 'auth');
    assert.ok(authA.ok && authB.ok);
    assert.match(authA.account.uid, /^\d{8}$/);
    assert.match(authB.account.uid, /^\d{8}$/);
    assert.notEqual(authA.account.uid, authB.account.uid);

    const labelledUid = `UID ${authB.account.uid.slice(0, 4)}-${authB.account.uid.slice(4)}`;
    a.send({ t: 'friend_request_uid', uid: labelledUid });
    const sent = await a.next((m) => m.t === 'friend_result' && m.action === 'friend_request_uid');
    assert.equal(sent.ok, true);
    assert.equal(sent.targetUid, authB.account.uid);
    assert.equal(sent.targetName, 'BRAVO');
    const incoming = await b.next((m) => m.t === 'social' && m.incoming.length === 1);
    assert.equal(incoming.incoming[0].from.uid, authA.account.uid);
    assert.equal(incoming.incoming[0].from.name, 'ALPHA');

    b.send({ t: 'friend_accept', id: incoming.incoming[0].id });
    assert.equal((await b.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const socialA = await a.next((m) => m.t === 'social' && m.friends.length === 1);
    const socialB = await b.next((m) => m.t === 'social' && m.friends.length === 1);
    assert.equal(socialA.friends[0].name, 'BRAVO');
    assert.equal(socialA.friends[0].uid, authB.account.uid);
    assert.equal(socialB.friends[0].uid, authA.account.uid);

    a.send({ t: 'friend_request_uid', uid: '00000000' });
    const missing = await a.next((m) => m.t === 'friend_result' && m.action === 'friend_request_uid' && !m.ok);
    assert.equal(missing.code, 'USER_NOT_FOUND');
    assert.ok(missing.message.includes('当前局域网') || missing.message.includes('当前服务器'));
  } finally {
    await Promise.allSettled([a.close(), b.close()]);
    await server.close();
  }
});

test('network: UID friends can be added, seen online, declined and removed across two LAN RIFT servers', async () => {
  const discoveryPort = 42874;
  const clients = [];
  let serverA;
  let serverB;
  try {
    serverA = await createRiftServer({
      port: 0, host: '0.0.0.0', quiet: true, accountFile: ':memory:', discoveryPort, federationRefreshMs: 200,
    });
    serverB = await createRiftServer({
      port: 0, host: '0.0.0.0', quiet: true, accountFile: ':memory:', discoveryPort, federationRefreshMs: 200,
    });
    await sleep(400);
    assert.ok(serverA.federation?.enabled && serverB.federation?.enabled, 'LAN federation should be enabled');

    const a = new TestClient(`ws://127.0.0.1:${serverA.port}/ws`);
    const b = new TestClient(`ws://127.0.0.1:${serverB.port}/ws`);
    const c = new TestClient(`ws://127.0.0.1:${serverB.port}/ws`);
    clients.push(a, b, c);
    await Promise.all([a.open(), b.open(), c.open()]);
    await Promise.all([
      a.next((m) => m.t === 'welcome'),
      b.next((m) => m.t === 'welcome'),
      c.next((m) => m.t === 'welcome'),
    ]);
    a.send({ t: 'register', username: 'lan_alice', password: 'secret1', name: 'ALICE' });
    const authA = await a.next((m) => m.t === 'auth');
    b.send({ t: 'register', username: 'lan_bob', password: 'secret1', name: 'BOB' });
    const authB = await b.next((m) => m.t === 'auth');
    c.send({ t: 'register', username: 'lan_charlie', password: 'secret1', name: 'CHARLIE' });
    const authC = await c.next((m) => m.t === 'auth');
    assert.ok(authA.ok && authB.ok && authC.ok);

    // UDP discovery finds the server that owns the UID.
    const found = await serverA.discovery.findUidOwner(authB.account.uid, 2500);
    assert.ok(found, 'the guest server should discover the UID owner on the LAN');
    assert.equal(found.port, serverB.port);
    assert.equal(found.uid, authB.account.uid);

    // A (server A) adds B (server B) by UID.
    a.send({ t: 'friend_request_uid', uid: authB.account.uid });
    const sent = await a.next((m) => m.t === 'friend_result' && m.action === 'friend_request_uid' && m.ok);
    assert.equal(sent.remote, true);
    assert.equal(sent.targetUid, authB.account.uid);
    assert.equal(sent.targetName, 'BOB');
    const incomingB = await b.next((m) => m.t === 'social' && m.incoming.some((r) => r.from.uid === authA.account.uid));
    const requestB = incomingB.incoming.find((r) => r.from.uid === authA.account.uid);
    assert.equal(requestB.remote, true);
    assert.equal(requestB.from.name, 'ALICE');
    assert.equal(requestB.from.uid, authA.account.uid);

    // B accepts; both sides gain a remote friend and A is notified.
    b.send({ t: 'friend_accept', id: requestB.id });
    assert.equal((await b.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const acceptedA = await a.next((m) => m.t === 'friend_result' && m.code === 'FRIEND_ACCEPTED');
    assert.match(acceptedA.message, /BOB/);
    // Presence polling (or a refresh right after the accept) reports each
    // remote friend as online. The social push can arrive before this check.
    await sleep(250);
    await Promise.all([serverA.federation.refreshPresence(), serverB.federation.refreshPresence()]);
    const socialA = await a.next((m) => m.t === 'social' && m.friends.some((f) => f.uid === authB.account.uid && f.status === 'online'));
    const socialB = await b.next((m) => m.t === 'social' && m.friends.some((f) => f.uid === authA.account.uid && f.status === 'online'));
    const remoteA = socialA.friends.find((f) => f.uid === authB.account.uid);
    const remoteB = socialB.friends.find((f) => f.uid === authA.account.uid);
    assert.equal(remoteA.remote, true);
    assert.equal(remoteA.id, `remote:${authB.account.uid}`);
    assert.equal(remoteA.online, true);
    assert.equal(remoteB.remote, true);
    assert.equal(remoteB.uid, authA.account.uid);
    assert.equal(remoteB.online, true);

    // A removes the remote friend; the peer is told and removes the reverse entry.
    a.send({ t: 'friend_remove', id: remoteA.id });
    assert.equal((await a.next((m) => m.t === 'friend_result' && m.ok && /删除/.test(m.message || ''))).ok, true);
    const removedB = await b.next((m) => m.t === 'social' && !m.friends.some((f) => f.uid === authA.account.uid));
    assert.equal(removedB.friends.some((f) => f.uid === authA.account.uid), false);

    // A sends a new remote request to C; C declines and both sides clean up.
    a.send({ t: 'friend_request_uid', uid: authC.account.uid });
    assert.equal((await a.next((m) => m.t === 'friend_result' && m.action === 'friend_request_uid' && m.ok)).targetName, 'CHARLIE');
    const incomingC = await c.next((m) => m.t === 'social' && m.incoming.some((r) => r.from.uid === authA.account.uid));
    const requestC = incomingC.incoming.find((r) => r.from.uid === authA.account.uid);
    assert.equal(requestC.remote, true);
    const outgoingA = await a.next((m) => m.t === 'social' && m.outgoing.some((r) => r.to.uid === authC.account.uid));
    assert.equal(outgoingA.outgoing.find((r) => r.to.uid === authC.account.uid).remote, true);
    c.send({ t: 'friend_decline', id: requestC.id });
    assert.equal((await c.next((m) => m.t === 'friend_result' && m.ok)).ok, true);
    const declinedA = await a.next((m) => m.t === 'friend_result' && m.code === 'FRIEND_DECLINED');
    assert.equal(declinedA.code, 'FRIEND_DECLINED');
    const afterDeclineA = await a.next((m) => m.t === 'social' && !m.outgoing.some((r) => r.to.uid === authC.account.uid));
    assert.equal(afterDeclineA.outgoing.some((r) => r.to.uid === authC.account.uid), false);
    const afterDeclineC = await c.next((m) => m.t === 'social' && !m.incoming.some((r) => r.from?.uid === authA.account.uid));
    assert.equal(afterDeclineC.incoming.some((r) => r.from?.uid === authA.account.uid), false);

    // A UID that no server on the LAN owns produces a clear error.
    a.send({ t: 'friend_request_uid', uid: '00000000' });
    const missing = await a.next((m) => m.t === 'friend_result' && m.code === 'USER_NOT_FOUND', 5000);
    assert.ok(missing.message.includes('当前局域网'));
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    for (const server of [serverB, serverA]) {
      if (server) {
        try { await server.close(); } catch { /* noop */ }
      }
    }
  }
});

test('network: static server blocks traversal and serves shared modules', async () => {
  const server = await createRiftServer({ port: 0, host: '127.0.0.1', quiet: true, accountFile: ':memory:' });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const shared = await fetch(`${base}/shared/defs.js`);
    assert.equal(shared.status, 200);
    assert.match(shared.headers.get('content-type'), /javascript/);
    const vendor = await fetch(`${base}/vendor/three.module.min.js`);
    assert.equal(vendor.status, 200);
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('btn-mode-team') && html.includes('btn-mode-rumble') && html.includes('btn-mode-duel'));
    for (const id of ['btn-auth', 'btn-friends', 'queue-panel', 'auth-modal', 'account-modal', 'friends-modal', 'duel-invite-banner']) {
      assert.ok(html.includes(`id="${id}"`), `new UI marker ${id} should exist`);
    }
    for (const old of ['btn-quick', 'btn-friend', 'friend-modal', 'btn-create-room', 'join-code', 'invite-banner']) {
      assert.ok(!html.includes(`id="${old}"`), `old lobby mode marker ${old} should be removed`);
    }
    for (const p of ['/..%2f..%2fpackage.json', '/shared/..%2f..%2fpackage.json', '/vendor/%2e%2e/package.json']) {
      const res = await fetch(`${base}${p}`);
      assert.ok([400, 404].includes(res.status), `traversal ${p} returned ${res.status}`);
    }
    const missing = await fetch(`${base}/does-not-exist.js`);
    assert.equal(missing.status, 404);
    const method = await fetch(`${base}/healthz`, { method: 'POST' });
    assert.equal(method.status, 405);
  } finally {
    await server.close();
  }
});
