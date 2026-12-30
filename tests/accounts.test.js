import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccountStore, AccountError, maskPhone, normalizePhone, normalizeUid, isValidUid } from '../server/accounts.js';

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rift-accounts-'));
  return { dir, file: path.join(dir, 'accounts.json') };
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => err instanceof AccountError && err.code === code, `expected AccountError ${code}`);
}

test('accounts: register, password hashing, login throttling, tokens and persistence', () => {
  const { dir, file } = tempFile();
  let now = 10_000_000;
  try {
    const store = new AccountStore({ file, now: () => now });
    expectCode(() => store.createAccount({ username: 'ab', password: 'secret1', name: 'X' }), 'BAD_USERNAME');
    expectCode(() => store.createAccount({ username: 'bad name', password: 'secret1' }), 'BAD_USERNAME');
    expectCode(() => store.createAccount({ username: 'alpha', password: '123' }), 'BAD_PASSWORD');

    const account = store.createAccount({ username: 'Alpha_1', password: 'secret1', name: '  <b>夜航</b>  ' });
    assert.equal(account.name, 'b夜航/b');
    assert.equal(account.phone, null);
    // Passwords are salted and hashed, never stored in clear text.
    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(raw.includes('secret1'), false);
    assert.notEqual(account.passwordHash, 'secret1');
    assert.equal(account.passwordHash.length, 64);

    // Usernames are unique case-insensitively.
    expectCode(() => store.createAccount({ username: 'alpha_1', password: 'secret2' }), 'USERNAME_TAKEN');
    expectCode(() => store.authenticate({ username: 'alpha_1', password: 'wrong' }), 'INVALID_CREDENTIALS');
    expectCode(() => store.authenticate({ username: 'nobody', password: 'wrong' }), 'INVALID_CREDENTIALS');
    const loggedIn = store.authenticate({ username: 'ALPHA_1', password: 'secret1' });
    assert.equal(loggedIn.id, account.id);

    const { token } = store.createSession(account.id);
    assert.equal(token.length, 64);
    assert.notEqual(store.data.sessions[0].tokenHash, token, 'session tokens are stored hashed');
    assert.equal(store.resolveSession(token).id, account.id);
    assert.equal(store.resolveSession('not-a-token'), null);
    assert.equal(store.getAccount(account.id).phone, null);

    // Changing the callsign is reflected on the account; phone stays private.
    const pub = store.publicAccount(account);
    assert.deepEqual(Object.keys(pub).sort(), ['createdAt', 'id', 'name', 'phoneBound', 'phoneMasked', 'uid', 'username']);
    const savedLoadout = { lr8: { muzzle: 'muzzleBrake', optic: 'precise', grip: 'vertical', mag: 'extended' } };
    store.setLoadout(account.id, savedLoadout);

    // Re-open the same file in a new process-equivalent store.
    const reloaded = new AccountStore({ file, now: () => now });
    assert.equal(reloaded.resolveSession(token).id, account.id);
    assert.equal(reloaded.authenticate({ username: 'alpha_1', password: 'secret1' }).name, 'b夜航/b');
    assert.deepEqual(reloaded.getAccount(account.id).loadout, savedLoadout, 'gunsmith loadout must survive a reload');

    // Rejecting another login after logging out works.
    reloaded.revokeSession(token);
    assert.equal(reloaded.resolveSession(token), null);

    // Brute force protection: eight bad attempts lock the name briefly.
    for (let i = 0; i < 8; i++) {
      expectCode(() => reloaded.authenticate({ username: 'alpha_1', password: 'wrong' }), 'INVALID_CREDENTIALS');
    }
    expectCode(() => reloaded.authenticate({ username: 'alpha_1', password: 'secret1' }), 'TOO_MANY_ATTEMPTS');
    now += 61_000;
    assert.equal(reloaded.authenticate({ username: 'alpha_1', password: 'secret1' }).id, account.id);

    // Sessions expire after 30 days.
    const second = reloaded.createSession(account.id);
    assert.ok(reloaded.resolveSession(second.token));
    now += 31 * 24 * 60 * 60 * 1000;
    assert.equal(reloaded.resolveSession(second.token), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uids: every account gets a unique persistent 8-digit UID, including migrated legacy accounts', () => {
  const { dir, file } = tempFile();
  try {
    const store = new AccountStore({ file, now: () => 20_000_000 });
    const a = store.createAccount({ username: 'uid_alpha', password: 'secret1', name: 'ALPHA' });
    const b = store.createAccount({ username: 'uid_bravo', password: 'secret1', name: 'BRAVO' });
    const c = store.createAccount({ username: 'uid_charlie', password: 'secret1', name: 'CHARLIE' });
    for (const account of [a, b, c]) assert.match(account.uid, /^\d{8}$/);
    assert.equal(new Set([a.uid, b.uid, c.uid]).size, 3, 'UIDs must be unique');
    assert.equal(store.publicAccount(a).uid, a.uid, 'UID is part of the public account');
    assert.equal(store.findByUid(a.uid).id, a.id);
    assert.equal(store.findByUid(`UID ${a.uid.slice(0, 4)}-${a.uid.slice(4)}`).id, a.id, 'UID lookup tolerates labels, spaces and hyphens');
    assert.deepEqual(store.searchAccounts(a.uid).map((account) => account.id), [a.id]);
    assert.equal(normalizeUid(' uid:12-34 5678 '), '12345678');
    assert.equal(isValidUid('12345678'), true);
    assert.equal(isValidUid('1234567'), false);
    assert.equal(isValidUid('1234567x'), false);

    // Simulate an account file from an older RIFT release: one valid UID, one
    // duplicate and one missing/invalid UID. Loading repairs all of them and
    // persists the result immediately.
    const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
    legacy.accounts[0].uid = '12345678';
    legacy.accounts[1].uid = '12345678';
    delete legacy.accounts[2].uid;
    fs.writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`);

    const migrated = new AccountStore({ file, now: () => 20_000_000 });
    const migratedA = migrated.getAccount(a.id);
    const migratedB = migrated.getAccount(b.id);
    const migratedC = migrated.getAccount(c.id);
    assert.equal(migratedA.uid, '12345678', 'an existing valid UID is kept');
    for (const account of [migratedA, migratedB, migratedC]) assert.match(account.uid, /^\d{8}$/);
    assert.equal(new Set([migratedA.uid, migratedB.uid, migratedC.uid]).size, 3, 'duplicate/invalid UIDs are repaired');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk.accounts.find((account) => account.id === c.id).uid, migratedC.uid, 'migrated UIDs are written to disk');

    const reopened = new AccountStore({ file });
    assert.equal(reopened.getAccount(a.id).uid, migratedA.uid);
    assert.equal(reopened.getAccount(b.id).uid, migratedB.uid);
    assert.equal(reopened.getAccount(c.id).uid, migratedC.uid);
    assert.equal(reopened.findByUid(migratedC.uid).id, c.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('accounts: two RIFT processes sharing one account file see each other\'s new accounts and friendships', () => {
  const { dir, file } = tempFile();
  try {
    // Both stores open the same file (two game windows on one PC).
    const first = new AccountStore({ file });
    const second = new AccountStore({ file });
    const alice = first.createAccount({ username: 'shared_alice', password: 'secret1', name: 'ALICE' });
    assert.equal(second.findByUid(alice.uid)?.id, alice.id, 'the second process sees an account created by the first');
    const bob = second.createAccount({ username: 'shared_bob', password: 'secret1', name: 'BOB' });
    assert.equal(first.findByUid(bob.uid)?.id, bob.id, 'the first process sees an account created by the second');

    first.sendFriendRequestByUid(alice.id, bob.uid);
    const bobFromSecond = second.findByUid(bob.uid);
    assert.equal(bobFromSecond.incoming.length, 1, 'the recipient sees a request written by the other process');
    second.acceptFriendRequest(bob.id, bobFromSecond.incoming[0].id);
    assert.ok(first.getAccount(alice.id).friends.includes(bob.id), 'the requester sees the accepted friendship');
    assert.equal(second.publicAccount(second.getAccount(bob.id)).uid, bob.uid);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone binding: verified codes, resend cooldown, expiry and the two-account limit', () => {
  const { dir, file } = tempFile();
  let now = 20_000_000;
  try {
    const store = new AccountStore({ file, now: () => now });
    const a = store.createAccount({ username: 'phone_a', password: 'secret1', name: 'A' });
    const b = store.createAccount({ username: 'phone_b', password: 'secret1', name: 'B' });
    const c = store.createAccount({ username: 'phone_c', password: 'secret1', name: 'C' });
    const phone = '13800138000';
    assert.equal(normalizePhone('138-0013-8000'), phone);
    assert.equal(maskPhone(phone), '138****8000');
    assert.equal(store.publicAccount(a).phoneBound, false);

    expectCode(() => store.requestPhoneCode(a.id, '12345'), 'BAD_PHONE');
    expectCode(() => store.bindPhone(a.id, phone, '000000'), 'CODE_NOT_REQUESTED');

    const codeA = store.requestPhoneCode(a.id, phone);
    assert.match(codeA.code, /^\d{6}$/);
    assert.equal(codeA.devCode, undefined, 'the raw code is only exposed by the transport layer');
    expectCode(() => store.requestPhoneCode(a.id, phone), 'CODE_COOLDOWN');
    expectCode(() => store.bindPhone(a.id, phone, codeA.code === '000000' ? '111111' : '000000'), 'INVALID_CODE');
    const boundA = store.bindPhone(a.id, phone, codeA.code);
    assert.equal(boundA.phone, phone);
    assert.equal(store.publicAccount(boundA).phoneBound, true);
    assert.equal(store.publicAccount(boundA).phoneMasked, '138****8000');
    expectCode(() => store.bindPhone(a.id, phone, codeA.code), 'ALREADY_BOUND');
    expectCode(() => store.requestPhoneCode(a.id, phone), 'ALREADY_BOUND');

    const codeB = store.requestPhoneCode(b.id, phone);
    store.bindPhone(b.id, phone, codeB.code);
    assert.equal(store.accountsWithPhone(phone).length, 2);
    // A third account cannot even request a code for a number that already has
    // two bound accounts.
    expectCode(() => store.requestPhoneCode(c.id, phone), 'PHONE_LIMIT');

    // Re-binding A to a different number frees one slot on the old number.
    const newPhone = '13900139000';
    const codeA2 = store.requestPhoneCode(a.id, newPhone);
    store.bindPhone(a.id, newPhone, codeA2.code);
    assert.equal(store.getAccount(a.id).phone, newPhone);
    assert.equal(store.accountsWithPhone(phone).length, 1);
    const codeC = store.requestPhoneCode(c.id, phone);
    store.bindPhone(c.id, phone, codeC.code);
    assert.equal(store.accountsWithPhone(phone).length, 2);
    expectCode(() => store.requestPhoneCode(a.id, newPhone), 'ALREADY_BOUND');

    // Persisted state keeps the binding.
    const reloaded = new AccountStore({ file, now: () => now });
    assert.equal(reloaded.getAccount(c.id).phone, phone);
    assert.equal(reloaded.accountsWithPhone(phone).length, 2);

    // Expired and repeated-wrong codes fail.
    const d = reloaded.createAccount({ username: 'phone_d', password: 'secret1', name: 'D' });
    const fresh = reloaded.requestPhoneCode(d.id, '13700137000');
    now += 6 * 60 * 1000;
    expectCode(() => reloaded.bindPhone(d.id, '13700137000', fresh.code), 'CODE_EXPIRED');

    const weak = '13600136000';
    const codeWeak = reloaded.requestPhoneCode(d.id, weak);
    for (let i = 0; i < 5; i++) {
      const wrong = codeWeak.code === '000000' ? '111111' : '000000';
      expectCode(() => reloaded.bindPhone(d.id, weak, wrong), 'INVALID_CODE');
    }
    expectCode(() => reloaded.bindPhone(d.id, weak, codeWeak.code), 'CODE_NOT_REQUESTED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('friend store: requests, crossing auto-accept, declines, removal and validation', () => {
  const store = new AccountStore({ file: ':memory:' });
  const a = store.createAccount({ username: 'friend_a', password: 'secret1', name: 'A' });
  const b = store.createAccount({ username: 'friend_b', password: 'secret1', name: 'B' });
  const c = store.createAccount({ username: 'friend_c', password: 'secret1', name: 'C' });

  expectCode(() => store.sendFriendRequest(a.id, 'friend_a'), 'SELF_REQUEST');
  expectCode(() => store.sendFriendRequest(a.id, 'missing'), 'USER_NOT_FOUND');
  const req = store.sendFriendRequest(a.id, 'friend_b');
  assert.equal(req.autoAccepted, false);
  expectCode(() => store.sendFriendRequest(a.id, 'friend_b'), 'ALREADY_REQUESTED');
  assert.equal(store.findByUsername('friend_b').incoming.length, 1);
  assert.equal(store.areFriends(a.id, b.id), false);

  expectCode(() => store.acceptFriendRequest(c.id, req.request.id), 'REQUEST_NOT_FOUND');
  const accepted = store.acceptFriendRequest(b.id, req.request.id);
  assert.equal(accepted.friend.id, a.id);
  assert.equal(store.areFriends(a.id, b.id), true);
  assert.equal(store.areFriends(b.id, a.id), true);
  assert.equal(store.getAccount(a.id).outgoing.length, 0);
  assert.equal(store.getAccount(b.id).incoming.length, 0);
  expectCode(() => store.sendFriendRequest(a.id, 'friend_b'), 'ALREADY_FRIENDS');

  // A request from C to B followed by B requesting C auto-accepts the pair.
  store.sendFriendRequest(c.id, 'friend_b');
  const auto = store.sendFriendRequest(b.id, 'friend_c');
  assert.equal(auto.autoAccepted, true);
  assert.equal(store.areFriends(b.id, c.id), true);
  assert.equal(store.getAccount(b.id).outgoing.length, 0);
  assert.equal(store.getAccount(c.id).incoming.length, 0);

  // Decline A -> B after removal.
  store.removeFriend(a.id, b.id);
  assert.equal(store.areFriends(a.id, b.id), false);
  const req2 = store.sendFriendRequest(a.id, 'friend_b');
  const declined = store.declineFriendRequest(b.id, req2.request.id);
  assert.equal(declined.requesterId, a.id);
  assert.equal(store.getAccount(a.id).outgoing.length, 0);
  assert.equal(store.areFriends(a.id, b.id), false);
  expectCode(() => store.removeFriend(a.id, b.id), 'NOT_FRIENDS');
});
