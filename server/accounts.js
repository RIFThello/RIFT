// Persistent player accounts, login sessions, friendships and phone binding.
//
// Storage is a single JSON document (no external database or native module is
// needed). Passwords are salted+hashed with scrypt and login tokens are stored
// only as SHA-256 digests, so the file never contains reusable credentials.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const USERNAME_RE = /^[A-Za-z0-9_\u4e00-\u9fff]{3,20}$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const UID_RE = /^\d{8}$/;
const UID_MIN = 10000000;
const UID_MAX = 99999999;
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const PHONE_CODE_TTL = 5 * 60 * 1000;
const PHONE_CODE_COOLDOWN = 60 * 1000;
const PHONE_CODE_MAX_ATTEMPTS = 5;
const MAX_ACTIVE_SESSIONS = 12;

export class AccountError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AccountError';
    this.code = code;
  }
}

function nowMs(now) {
  const value = typeof now === 'function' ? now() : now;
  return typeof value === 'number' ? value : Date.now();
}

export function normalizePhone(raw) {
  return String(raw ?? '').replace(/[\s-]/g, '');
}

export function isValidPhone(raw) {
  return PHONE_RE.test(normalizePhone(raw));
}

export function maskPhone(raw) {
  const phone = normalizePhone(raw);
  if (!PHONE_RE.test(phone)) return '';
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

// Public player UID: eight digits, unique within one RIFT server. The input
// parser tolerates a leading "UID" label, spaces and hyphens so players can
// paste the UID exactly as it is displayed.
export function normalizeUid(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^uid[\s:_#-]*/i, '')
    .replace(/[\s-]+/g, '');
}

export function isValidUid(raw) {
  return UID_RE.test(normalizeUid(raw));
}

export function cleanDisplayName(raw, fallback = '') {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...(name || fallback || '游侠')].slice(0, 12);
  return chars.join('') || '游侠';
}

function cleanRemoteRef(ref = {}, fallback = {}) {
  const uid = normalizeUid(ref.uid ?? fallback.uid);
  if (!UID_RE.test(uid)) throw new AccountError('BAD_UID', 'UID 应为 8 位数字');
  const username = String(ref.username ?? fallback.username ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 20);
  const baseUrl = String(ref.baseUrl ?? fallback.baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '')
    .slice(0, 300);
  return {
    uid,
    name: cleanDisplayName(ref.name ?? fallback.name, '玩家'),
    username,
    baseUrl,
  };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export class AccountStore {
  constructor({ file = ':memory:', now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.data = { version: 1, accounts: [], sessions: [] };
    this.phoneCodes = new Map();
    this.loginFailures = new Map();
    this._lastPersistAt = 0;
    this._fileSignature = null;
    if (file && file !== ':memory:') this.load();
  }

  // -----------------------------------------------------------------------
  // Persistence
  // -----------------------------------------------------------------------

  load() {
    if (!fs.existsSync(this.file)) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      throw new Error(`账号数据文件损坏或无法解析：${this.file}（${err.message}）`);
    }
    if (!raw || typeof raw !== 'object') throw new Error(`账号数据文件格式无效：${this.file}`);
    this.data = {
      version: 1,
      accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
    };
    // Repair missing structures from older/partial files and assign stable
    // public UIDs to legacy accounts. UIDs are persisted immediately so they
    // stay the same across restarts and upgrades.
    let changed = false;
    const usedUids = new Set();
    for (const account of this.data.accounts) {
      if (!Array.isArray(account.friends)) { account.friends = []; changed = true; }
      if (!Array.isArray(account.incoming)) { account.incoming = []; changed = true; }
      if (!Array.isArray(account.outgoing)) { account.outgoing = []; changed = true; }
      if (!Array.isArray(account.remoteFriends)) { account.remoteFriends = []; changed = true; }
      if (!Array.isArray(account.remoteIncoming)) { account.remoteIncoming = []; changed = true; }
      if (!Array.isArray(account.remoteOutgoing)) { account.remoteOutgoing = []; changed = true; }
      if (account.loadout !== undefined && (account.loadout === null || typeof account.loadout !== 'object' || Array.isArray(account.loadout))) {
        account.loadout = null;
        changed = true;
      }
      if (typeof account.phone !== 'string') account.phone = null;
      let uid = normalizeUid(account.uid);
      if (!UID_RE.test(uid) || usedUids.has(uid)) {
        uid = this.generateUid(usedUids);
        changed = true;
      }
      if (account.uid !== uid) {
        account.uid = uid;
        changed = true;
      }
      usedUids.add(uid);
    }
    if (changed) this.persist();
    this._fileSignature = this.readFileSignature();
  }

  readFileSignature() {
    try {
      const stat = fs.statSync(this.file, { bigint: true });
      return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  /**
   * Pick up changes written by another RIFT process using the same account
   * file (for example two game windows on one PC). All mutating operations
   * persist immediately, so reloading before a lookup/change is safe.
   */
  refreshFromDisk() {
    if (!this.file || this.file === ':memory:') return false;
    const signature = this.readFileSignature();
    if (!signature || signature === this._fileSignature) return false;
    this.load();
    return true;
  }

  persist() {
    if (!this.file || this.file === ':memory:') return;
    this.pruneSessions(false);
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    const body = `${JSON.stringify(this.data, null, 2)}\n`;
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this._fileSignature = this.readFileSignature();
    this._lastPersistAt = nowMs(this.now);
  }

  pruneSessions(persist = true) {
    const now = nowMs(this.now);
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s && s.expiresAt > now);
    if (persist && before !== this.data.sessions.length) this.persist();
  }

  // -----------------------------------------------------------------------
  // Accounts and authentication
  // -----------------------------------------------------------------------

  getAccount(id) {
    this.refreshFromDisk();
    return this.data.accounts.find((a) => a.id === id) || null;
  }

  findByUsername(username) {
    this.refreshFromDisk();
    const key = String(username ?? '').trim().toLowerCase();
    return this.data.accounts.find((a) => a.usernameKey === key) || null;
  }

  findByUid(rawUid) {
    this.refreshFromDisk();
    const uid = normalizeUid(rawUid);
    if (!UID_RE.test(uid)) return null;
    return this.data.accounts.find((a) => String(a.uid) === uid) || null;
  }

  generateUid(used = null) {
    const taken = used || new Set(this.data.accounts.map((a) => String(a.uid ?? '')));
    for (let attempt = 0; attempt < 64; attempt++) {
      const candidate = String(crypto.randomInt(UID_MIN, UID_MAX + 1));
      if (!taken.has(candidate)) return candidate;
    }
    for (let n = UID_MIN; n <= UID_MAX; n++) {
      const candidate = String(n);
      if (!taken.has(candidate)) return candidate;
    }
    throw new AccountError('UID_EXHAUSTED', '账号 UID 空间已用尽，无法创建新账号');
  }

  /**
   * Search accounts by username or callsign (case-insensitive substring).
   * Exact username matches rank first, followed by username prefixes, username
   * substrings, and then callsign matches. Used by the friends search panel.
   */
  searchAccounts(query, limit = 20) {
    this.refreshFromDisk();
    const q = String(query ?? '').trim().toLowerCase().replace(/^@+/, '');
    if (!q) return [];
    const uidQuery = isValidUid(q) ? normalizeUid(q) : '';
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    const scored = [];
    for (const account of this.data.accounts) {
      const username = String(account.usernameKey || account.username || '').toLowerCase();
      const name = String(account.name || '').toLowerCase();
      let score = -1;
      if (uidQuery && String(account.uid) === uidQuery) score = 0;
      else if (username === q) score = 0;
      else if (username.startsWith(q)) score = 1;
      else if (username.includes(q)) score = 2;
      else if (name === q) score = 3;
      else if (name.startsWith(q)) score = 4;
      else if (name.includes(q)) score = 5;
      if (score >= 0) scored.push({ account, score });
    }
    scored.sort((a, b) => a.score - b.score || String(a.account.username).localeCompare(String(b.account.username)));
    return scored.slice(0, max).map((entry) => entry.account);
  }

  publicAccount(account) {
    if (!account) return null;
    return {
      id: account.id,
      uid: account.uid,
      username: account.username,
      name: account.name,
      phoneBound: !!account.phone,
      phoneMasked: account.phone ? maskPhone(account.phone) : '',
      createdAt: account.createdAt,
    };
  }

  requireAccount(id) {
    const account = this.getAccount(id);
    if (!account) throw new AccountError('NOT_AUTHENTICATED', '登录状态已失效，请重新登录');
    return account;
  }

  createAccount({ username, password, name } = {}) {
    const rawUsername = String(username ?? '').trim();
    if (!USERNAME_RE.test(rawUsername)) {
      throw new AccountError('BAD_USERNAME', '用户名需为 3-20 位字母、数字、下划线或中文');
    }
    if (this.findByUsername(rawUsername)) {
      throw new AccountError('USERNAME_TAKEN', '该用户名已被注册');
    }
    const pass = String(password ?? '');
    const passLen = [...pass].length;
    if (passLen < 6 || passLen > 72) {
      throw new AccountError('BAD_PASSWORD', '密码长度需为 6-72 位');
    }
    const displayName = cleanDisplayName(name, rawUsername);
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(pass, salt, 32);
    const account = {
      id: `u_${crypto.randomBytes(8).toString('hex')}`,
      uid: this.generateUid(),
      username: rawUsername,
      usernameKey: rawUsername.toLowerCase(),
      name: displayName,
      salt: salt.toString('hex'),
      passwordHash: hash.toString('hex'),
      phone: null,
      phoneBoundAt: null,
      friends: [],
      incoming: [],
      outgoing: [],
      remoteFriends: [],
      remoteIncoming: [],
      remoteOutgoing: [],
      loadout: null,
      createdAt: nowMs(this.now),
    };
    this.data.accounts.push(account);
    this.persist();
    return account;
  }

  authenticate({ username, password } = {}) {
    const now = nowMs(this.now);
    const key = String(username ?? '').trim().toLowerCase() || '∅';
    const record = this.loginFailures.get(key);
    if (record && record.lockedUntil > now) {
      throw new AccountError('TOO_MANY_ATTEMPTS', '登录尝试次数过多，请 60 秒后再试');
    }
    const account = this.findByUsername(username);
    // Always run a scrypt derivation so unknown usernames are not trivially
    // distinguishable by response timing.
    const salt = account ? Buffer.from(account.salt, 'hex') : Buffer.alloc(16, 7);
    const expected = account ? Buffer.from(account.passwordHash, 'hex') : Buffer.alloc(32, 0);
    let actual;
    try {
      actual = crypto.scryptSync(String(password ?? ''), salt, 32);
    } catch {
      actual = Buffer.alloc(32, 0);
    }
    const ok = !!account && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    if (!ok) {
      const next = record && now - record.firstAt < 5 * 60 * 1000 ? record : { count: 0, firstAt: now, lockedUntil: 0 };
      next.count++;
      if (next.count >= 8) next.lockedUntil = now + 60 * 1000;
      this.loginFailures.set(key, next);
      if (this.loginFailures.size > 5000) this.loginFailures.clear();
      throw new AccountError('INVALID_CREDENTIALS', '用户名或密码不正确');
    }
    this.loginFailures.delete(key);
    return account;
  }

  /** Persist a validated gunsmith loadout for an account. */
  setLoadout(accountId, loadout) {
    const account = this.requireAccount(accountId);
    account.loadout = loadout && typeof loadout === 'object' && !Array.isArray(loadout) ? loadout : null;
    this.persist();
    return account.loadout;
  }

  createSession(accountId) {
    this.requireAccount(accountId);
    this.pruneSessions(false);
    const token = crypto.randomBytes(32).toString('hex');
    const now = nowMs(this.now);
    this.data.sessions.push({
      tokenHash: hashToken(token),
      accountId,
      createdAt: now,
      expiresAt: now + SESSION_TTL,
    });
    // Keep the newest sessions per account capped.
    const mine = this.data.sessions.filter((s) => s.accountId === accountId).sort((a, b) => a.createdAt - b.createdAt);
    for (let i = 0; i < mine.length - MAX_ACTIVE_SESSIONS; i++) {
      const idx = this.data.sessions.indexOf(mine[i]);
      if (idx >= 0) this.data.sessions.splice(idx, 1);
    }
    this.persist();
    return { token, expiresAt: now + SESSION_TTL };
  }

  resolveSession(token) {
    if (!token || typeof token !== 'string') return null;
    this.refreshFromDisk();
    const digest = hashToken(token);
    const now = nowMs(this.now);
    const session = this.data.sessions.find((s) => s.tokenHash === digest);
    if (!session) return null;
    if (session.expiresAt <= now) {
      this.data.sessions = this.data.sessions.filter((s) => s !== session);
      this.persist();
      return null;
    }
    return this.getAccount(session.accountId);
  }

  revokeSession(token) {
    if (!token || typeof token !== 'string') return;
    this.refreshFromDisk();
    const digest = hashToken(token);
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== digest);
    if (before !== this.data.sessions.length) this.persist();
  }

  // -----------------------------------------------------------------------
  // Friends
  // -----------------------------------------------------------------------

  areFriends(a, b) {
    const account = this.getAccount(a);
    return !!account && account.friends.includes(b);
  }

  friendRequestsFor(accountId) {
    const account = this.requireAccount(accountId);
    return { incoming: account.incoming, outgoing: account.outgoing };
  }

  sendFriendRequest(fromId, username) {
    const from = this.requireAccount(fromId);
    const target = this.findByUsername(username);
    if (!target) throw new AccountError('USER_NOT_FOUND', '没有找到这个用户名的玩家');
    return this.sendFriendRequestToAccount(from, target);
  }

  sendFriendRequestByUid(fromId, rawUid) {
    const from = this.requireAccount(fromId);
    const uid = normalizeUid(rawUid);
    if (!UID_RE.test(uid)) throw new AccountError('BAD_UID', 'UID 应为 8 位数字');
    const target = this.findByUid(uid);
    if (!target) {
      throw new AccountError('USER_NOT_FOUND', `在当前服务器没有找到 UID ${uid} 的玩家，请确认对方已连接到同一个 RIFT 服务器`);
    }
    return this.sendFriendRequestToAccount(from, target);
  }

  sendFriendRequestToAccount(from, target) {
    if (target.id === from.id) throw new AccountError('SELF_REQUEST', '不能添加自己为好友');
    if (from.friends.includes(target.id)) throw new AccountError('ALREADY_FRIENDS', '你们已经是好友了');
    if (from.outgoing.some((r) => r.to === target.id)) {
      throw new AccountError('ALREADY_REQUESTED', '已发送过好友申请，等待对方通过');
    }
    // If the target already sent us a request, accept it immediately instead of
    // creating two crossing requests.
    const reverse = from.incoming.find((r) => r.from === target.id);
    if (reverse) return { ...this.acceptFriendRequest(from.id, reverse.id), autoAccepted: true };

    const request = { id: `r_${crypto.randomBytes(6).toString('hex')}`, from: from.id, to: target.id, at: nowMs(this.now) };
    from.outgoing.push({ id: request.id, to: target.id, at: request.at });
    target.incoming.push({ id: request.id, from: from.id, at: request.at });
    this.persist();
    return { request, target: this.publicAccount(target), autoAccepted: false };
  }

  acceptFriendRequest(accountId, requestId) {
    const account = this.requireAccount(accountId);
    const entry = account.incoming.find((r) => r.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    const requester = this.getAccount(entry.from);
    if (!requester) {
      account.incoming = account.incoming.filter((r) => r !== entry);
      this.persist();
      throw new AccountError('REQUEST_NOT_FOUND', '该玩家已不存在');
    }
    account.incoming = account.incoming.filter((r) => r !== entry);
    requester.outgoing = requester.outgoing.filter((r) => r.id !== requestId);
    if (!account.friends.includes(requester.id)) account.friends.push(requester.id);
    if (!requester.friends.includes(account.id)) requester.friends.push(account.id);
    this.persist();
    return { friend: this.publicAccount(requester), requester: this.publicAccount(account) };
  }

  declineFriendRequest(accountId, requestId) {
    const account = this.requireAccount(accountId);
    const entry = account.incoming.find((r) => r.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    account.incoming = account.incoming.filter((r) => r !== entry);
    const requester = this.getAccount(entry.from);
    if (requester) requester.outgoing = requester.outgoing.filter((r) => r.id !== requestId);
    this.persist();
    return { requesterId: entry.from };
  }

  removeFriend(accountId, friendId) {
    const account = this.requireAccount(accountId);
    if (!account.friends.includes(friendId)) throw new AccountError('NOT_FRIENDS', '对方不是你的好友');
    account.friends = account.friends.filter((id) => id !== friendId);
    const friend = this.getAccount(friendId);
    if (friend) friend.friends = friend.friends.filter((id) => id !== accountId);
    this.persist();
    return { friendId };
  }

  // -----------------------------------------------------------------------
  // Friends on another RIFT server (LAN federation). Remote friends are kept
  // separate from local account-id friends because they have no local account
  // row. Requests are keyed by UID + the peer server's base URL.
  // -----------------------------------------------------------------------

  createRemoteFriendRequest(accountId, requestId, toRef) {
    const account = this.requireAccount(accountId);
    const to = cleanRemoteRef(toRef);
    if (account.remoteFriends.some((friend) => friend.uid === to.uid)) {
      throw new AccountError('ALREADY_FRIENDS', '你们已经是好友了');
    }
    if (account.remoteOutgoing.some((request) => request.to.uid === to.uid)) {
      throw new AccountError('ALREADY_REQUESTED', '已发送过好友申请，等待对方通过');
    }
    if (account.remoteIncoming.some((request) => request.from.uid === to.uid)) {
      throw new AccountError('INCOMING_REQUEST', '对方已向你发送好友申请，请在「收到的好友申请」中通过');
    }
    const request = { id: requestId, to, at: nowMs(this.now) };
    account.remoteOutgoing.push(request);
    this.persist();
    return { request, target: to };
  }

  receiveRemoteFriendRequest(toUid, requestId, fromRef) {
    const target = this.findByUid(toUid);
    if (!target) throw new AccountError('USER_NOT_FOUND', '该 UID 的玩家已不存在');
    const from = cleanRemoteRef(fromRef);
    if (target.remoteFriends.some((friend) => friend.uid === from.uid)) {
      throw new AccountError('ALREADY_FRIENDS', '你们已经是好友了');
    }
    if (target.remoteOutgoing.some((request) => request.to.uid === from.uid)) {
      throw new AccountError('INCOMING_REQUEST', '对方此前已向你发送好友申请，请在「收到的好友申请」中通过');
    }
    if (target.remoteIncoming.some((request) => request.from.uid === from.uid)) {
      throw new AccountError('ALREADY_REQUESTED', '已发送过好友申请，等待对方通过');
    }
    const request = { id: requestId, from, at: nowMs(this.now) };
    target.remoteIncoming.push(request);
    this.persist();
    return { request, target: this.publicAccount(target) };
  }

  acceptRemoteIncoming(accountId, requestId) {
    const account = this.requireAccount(accountId);
    const entry = account.remoteIncoming.find((request) => request.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    account.remoteIncoming = account.remoteIncoming.filter((request) => request.id !== requestId);
    if (!account.remoteFriends.some((friend) => friend.uid === entry.from.uid)) {
      account.remoteFriends.push(entry.from);
    }
    this.persist();
    return { friend: entry.from, requester: this.publicAccount(account) };
  }

  acceptRemoteOutgoingByRequest(requestId, friendRef) {
    this.refreshFromDisk();
    for (const owner of this.data.accounts) {
      const entry = (owner.remoteOutgoing || []).find((request) => request.id === requestId);
      if (!entry) continue;
      const friend = cleanRemoteRef(friendRef, entry.to);
      if (friend.uid !== entry.to.uid) throw new AccountError('BAD_REQUEST', '好友申请与目标 UID 不匹配');
      owner.remoteOutgoing = owner.remoteOutgoing.filter((request) => request.id !== requestId);
      if (!owner.remoteFriends.some((existing) => existing.uid === friend.uid)) owner.remoteFriends.push(friend);
      this.persist();
      return { friend, owner: this.publicAccount(owner), accountId: owner.id };
    }
    throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
  }

  declineRemoteIncoming(accountId, requestId) {
    const account = this.requireAccount(accountId);
    const entry = account.remoteIncoming.find((request) => request.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    account.remoteIncoming = account.remoteIncoming.filter((request) => request.id !== requestId);
    this.persist();
    return { requester: entry.from };
  }

  declineRemoteOutgoingByRequest(requestId, targetUid) {
    this.refreshFromDisk();
    for (const owner of this.data.accounts) {
      const entry = (owner.remoteOutgoing || []).find((request) => request.id === requestId);
      if (!entry) continue;
      if (targetUid && entry.to.uid !== normalizeUid(targetUid)) {
        throw new AccountError('BAD_REQUEST', '好友申请与目标 UID 不匹配');
      }
      owner.remoteOutgoing = owner.remoteOutgoing.filter((request) => request.id !== requestId);
      this.persist();
      return { owner: this.publicAccount(owner), accountId: owner.id };
    }
    throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
  }

  removeRemoteFriend(accountId, rawUid) {
    const account = this.requireAccount(accountId);
    const uid = normalizeUid(rawUid);
    if (!account.remoteFriends.some((friend) => friend.uid === uid)) {
      throw new AccountError('NOT_FRIENDS', '对方不是你的好友');
    }
    account.remoteFriends = account.remoteFriends.filter((friend) => friend.uid !== uid);
    this.persist();
    return { uid };
  }

  removeRemoteFriendByUid(ownerUid, peerUid) {
    const account = this.findByUid(ownerUid);
    if (!account) return null;
    const uid = normalizeUid(peerUid);
    const before = account.remoteFriends.length;
    account.remoteFriends = account.remoteFriends.filter((friend) => friend.uid !== uid);
    if (before !== account.remoteFriends.length) this.persist();
    return { removed: before !== account.remoteFriends.length, uid };
  }

  // -----------------------------------------------------------------------
  // Phone binding. A number may be bound to at most two accounts.
  // -----------------------------------------------------------------------

  accountsWithPhone(phone) {
    this.refreshFromDisk();
    const normalized = normalizePhone(phone);
    return this.data.accounts.filter((a) => a.phone === normalized);
  }

  requestPhoneCode(accountId, rawPhone) {
    const account = this.requireAccount(accountId);
    const phone = normalizePhone(rawPhone);
    if (!PHONE_RE.test(phone)) throw new AccountError('BAD_PHONE', '请输入正确的 11 位手机号');
    if (account.phone === phone) throw new AccountError('ALREADY_BOUND', '该手机号已绑定到当前账号');
    const others = this.accountsWithPhone(phone).filter((a) => a.id !== account.id);
    if (others.length >= 2) throw new AccountError('PHONE_LIMIT', '该手机号已绑定 2 个账号，无法继续绑定');
    const now = nowMs(this.now);
    const existing = this.phoneCodes.get(accountId);
    if (existing && existing.phone === phone && now - existing.sentAt < PHONE_CODE_COOLDOWN) {
      const wait = Math.ceil((PHONE_CODE_COOLDOWN - (now - existing.sentAt)) / 1000);
      throw new AccountError('CODE_COOLDOWN', `验证码发送过于频繁，请 ${wait} 秒后重试`);
    }
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    this.phoneCodes.set(accountId, { phone, code, sentAt: now, expiresAt: now + PHONE_CODE_TTL, attempts: 0 });
    return {
      phone,
      phoneMasked: maskPhone(phone),
      code,
      expiresIn: Math.floor(PHONE_CODE_TTL / 1000),
      resendIn: Math.floor(PHONE_CODE_COOLDOWN / 1000),
    };
  }

  cancelPhoneCode(accountId) {
    this.phoneCodes.delete(accountId);
  }

  bindPhone(accountId, rawPhone, rawCode) {
    const account = this.requireAccount(accountId);
    const phone = normalizePhone(rawPhone);
    if (!PHONE_RE.test(phone)) throw new AccountError('BAD_PHONE', '请输入正确的 11 位手机号');
    if (account.phone === phone) throw new AccountError('ALREADY_BOUND', '该手机号已绑定到当前账号');
    const entry = this.phoneCodes.get(accountId);
    if (!entry || entry.phone !== phone) throw new AccountError('CODE_NOT_REQUESTED', '请先获取该手机号的验证码');
    const now = nowMs(this.now);
    if (now > entry.expiresAt) {
      this.phoneCodes.delete(accountId);
      throw new AccountError('CODE_EXPIRED', '验证码已过期，请重新获取');
    }
    if (entry.attempts >= PHONE_CODE_MAX_ATTEMPTS) {
      this.phoneCodes.delete(accountId);
      throw new AccountError('CODE_ATTEMPTS', '验证码错误次数过多，请重新获取');
    }
    if (String(rawCode ?? '').trim() !== entry.code) {
      entry.attempts++;
      if (entry.attempts >= PHONE_CODE_MAX_ATTEMPTS) this.phoneCodes.delete(accountId);
      throw new AccountError('INVALID_CODE', '验证码不正确');
    }
    // Re-check the limit at bind time. Existing accounts bound to this number do
    // not include the current account (which is moving from another number).
    const others = this.accountsWithPhone(phone).filter((a) => a.id !== account.id);
    if (others.length >= 2) {
      this.phoneCodes.delete(accountId);
      throw new AccountError('PHONE_LIMIT', '该手机号已绑定 2 个账号，无法继续绑定');
    }
    account.phone = phone;
    account.phoneBoundAt = now;
    this.phoneCodes.delete(accountId);
    this.persist();
    return account;
  }
}
