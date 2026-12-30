// LAN friend federation.
//
// RIFT normally keeps accounts in one server's data file. When two players run
// their own RIFT instance on the same LAN, their UIDs live in different files.
// This module lets a server ask the local network "who owns this UID?", forward
// a friend request to that server over HTTP, and keep remote friends/presence in
// sync. Only same-LAN discovery is used; no public rendezvous service exists.

import crypto from 'node:crypto';
import { AccountError, normalizeUid, isValidUid } from './accounts.js';

const REQUEST_ID_RE = /^rr_[a-f0-9]{8,32}$/;
const MAX_BODY_BYTES = 16 * 1024;
const STATUS_VALUES = new Set(['online', 'busy', 'offline']);

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(Object.assign(new Error('请求内容过大'), { code: 'PAYLOAD_TOO_LARGE' }));
        try { req.destroy(); } catch { /* noop */ }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('请求内容不是有效的 JSON'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', fail);
  });
}

function normalizeRemoteIp(raw) {
  const value = String(raw || '');
  if (value.startsWith('::ffff:')) return value.slice(7);
  return value;
}

function validPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

function baseUrlFor(ip, port) {
  if (!ip || !port) return '';
  return ip.includes(':') ? `http://[${ip}]:${port}` : `http://${ip}:${port}`;
}

function trimBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function presenceKey(baseUrl, uid) {
  return `${trimBaseUrl(baseUrl)}|${String(uid || '')}`;
}

export function attachFederation({
  accounts,
  manager,
  discovery,
  port,
  enabled = true,
  refreshMs = 2500,
  fetchImpl = null,
} = {}) {
  const disabled = {
    enabled: false,
    handleHttp: async (req, res) => {
      sendJson(res, 404, { ok: false, code: 'FEDERATION_DISABLED', message: '未启用局域网好友发现' });
    },
    requestFriendByUid: async () => {
      throw new AccountError('FEDERATION_DISABLED', '当前未启用局域网好友发现');
    },
    acceptIncoming: async () => {
      throw new AccountError('FEDERATION_DISABLED', '当前未启用局域网好友发现');
    },
    declineIncoming: async () => {
      throw new AccountError('FEDERATION_DISABLED', '当前未启用局域网好友发现');
    },
    removeRemoteFriend: async () => {
      throw new AccountError('FEDERATION_DISABLED', '当前未启用局域网好友发现');
    },
    refreshPresence: async () => {},
    getRemoteStatus: () => 'offline',
    close: async () => {},
  };
  if (!enabled || !accounts || !manager || !discovery || typeof discovery.findUidOwner !== 'function') return disabled;

  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const presence = new Map();
  let closed = false;
  let timer = null;
  let inFlight = null;

  async function postPeer(baseUrl, pathname, payload, timeoutMs = 3000) {
    const base = trimBaseUrl(baseUrl);
    if (!doFetch || !/^https?:\/\//i.test(base)) {
      throw new AccountError('PEER_UNREACHABLE', '对方服务器地址无效');
    }
    let response;
    try {
      response = await doFetch(`${base}${pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: AbortSignal.timeout(Math.max(200, Number(timeoutMs) || 3000)),
      });
    } catch {
      throw new AccountError('PEER_UNREACHABLE', '无法连接对方所在的 RIFT 服务器，请确认对方在线、双方在同一局域网，并允许防火墙通行');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* handled below */
    }
    if (!data || typeof data !== 'object') {
      throw new AccountError('PEER_ERROR', `对方服务器返回了无效响应（${response.status}）`);
    }
    return data;
  }

  function getRemoteStatus(baseUrl, uid) {
    if (!uid) return 'offline';
    const value = presence.get(presenceKey(baseUrl, uid));
    return STATUS_VALUES.has(value) ? value : 'offline';
  }

  function markOnline(ref) {
    if (ref?.baseUrl && ref?.uid) presence.set(presenceKey(ref.baseUrl, ref.uid), 'online');
  }

  function peerError(response, fallback) {
    if (response && response.ok === false) {
      return new AccountError(response.code || 'PEER_REJECTED', response.message || fallback);
    }
    return null;
  }

  async function requestFriendByUid(accountId, rawUid) {
    const uid = normalizeUid(rawUid);
    if (!isValidUid(uid)) throw new AccountError('BAD_UID', 'UID 应为 8 位数字');
    const me = accounts.requireAccount(accountId);
    if (me.remoteFriends.some((friend) => friend.uid === uid)) {
      throw new AccountError('ALREADY_FRIENDS', '你们已经是好友了');
    }
    if (me.remoteOutgoing.some((request) => request.to.uid === uid)) {
      throw new AccountError('ALREADY_REQUESTED', '已发送过好友申请，等待对方通过');
    }
    if (me.remoteIncoming.some((request) => request.from.uid === uid)) {
      throw new AccountError('INCOMING_REQUEST', '对方已向你发送好友申请，请在「收到的好友申请」中通过');
    }

    const owner = await discovery.findUidOwner(uid, 1600);
    if (!owner) {
      throw new AccountError(
        'USER_NOT_FOUND',
        `在当前局域网没有找到 UID ${uid} 的玩家。请确认对方已启动 RIFT 并登录该账号，双方在同一 Wi-Fi / 局域网，且允许 UDP 42858 和对方端口通过防火墙`,
      );
    }
    const baseUrl = baseUrlFor(owner.ip, owner.port);
    if (!baseUrl) throw new AccountError('USER_NOT_FOUND', `在当前局域网没有找到 UID ${uid} 的玩家`);
    const requestId = `rr_${crypto.randomBytes(8).toString('hex')}`;
    const from = { uid: me.uid, name: me.name, username: me.username, port: Number(port) };
    const response = await postPeer(baseUrl, '/_rift/friends/request', { requestId, toUid: uid, from }, 3200);
    const rejected = peerError(response, '对方服务器拒绝了这条好友申请');
    if (rejected) throw rejected;
    const target = response.target || {};
    const toRef = {
      uid,
      name: target.name || '玩家',
      username: target.username || '',
      baseUrl,
    };
    const result = accounts.createRemoteFriendRequest(accountId, requestId, toRef);
    refreshPresence().catch(() => {});
    return { request: result.request, target: { ...toRef, id: `remote:${uid}` }, autoAccepted: false, remote: true };
  }

  async function acceptIncoming(accountId, requestId) {
    const me = accounts.requireAccount(accountId);
    const entry = (me.remoteIncoming || []).find((request) => request.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    if (!entry.from?.baseUrl) throw new AccountError('PEER_UNREACHABLE', '无法确定对方服务器地址，请让对方重新发送好友申请');
    const response = await postPeer(entry.from.baseUrl, '/_rift/friends/accept', {
      requestId,
      by: { uid: me.uid, name: me.name, username: me.username, port: Number(port) },
    }, 3200);
    const rejected = peerError(response, '对方服务器没有确认这次申请');
    if (rejected) throw rejected;
    const result = accounts.acceptRemoteIncoming(accountId, requestId);
    markOnline(entry.from);
    refreshPresence().catch(() => {});
    return result;
  }

  async function declineIncoming(accountId, requestId) {
    const me = accounts.requireAccount(accountId);
    const entry = (me.remoteIncoming || []).find((request) => request.id === requestId);
    if (!entry) throw new AccountError('REQUEST_NOT_FOUND', '好友申请不存在或已处理');
    // Declining is local and final for the recipient; tell the requester's
    // server on a best-effort basis so an offline peer cannot block the button.
    if (entry.from?.baseUrl) {
      try {
        await postPeer(entry.from.baseUrl, '/_rift/friends/decline', { requestId, byUid: me.uid }, 1800);
      } catch {
        /* best effort */
      }
    }
    return accounts.declineRemoteIncoming(accountId, requestId);
  }

  async function removeRemoteFriend(accountId, rawUid) {
    const me = accounts.requireAccount(accountId);
    const uid = normalizeUid(rawUid);
    const friend = (me.remoteFriends || []).find((item) => item.uid === uid);
    if (!friend) throw new AccountError('NOT_FRIENDS', '对方不是你的好友');
    const result = accounts.removeRemoteFriend(accountId, uid);
    if (friend.baseUrl) {
      try {
        await postPeer(friend.baseUrl, '/_rift/friends/remove', { ownerUid: friend.uid, peerUid: me.uid }, 1800);
      } catch {
        /* the local removal still succeeds when the peer is offline */
      }
    }
    return result;
  }

  async function doRefreshPresence() {
    if (closed) return;
    accounts.refreshFromDisk();
    const groups = new Map();
    const currentKeys = new Set();
    for (const account of accounts.data.accounts) {
      for (const friend of account.remoteFriends || []) {
        if (!friend.uid || !friend.baseUrl) continue;
        const base = trimBaseUrl(friend.baseUrl);
        let uids = groups.get(base);
        if (!uids) {
          uids = new Set();
          groups.set(base, uids);
        }
        uids.add(friend.uid);
        currentKeys.add(presenceKey(base, friend.uid));
      }
    }
    let changed = false;
    for (const [base, uidSet] of groups) {
      const uids = [...uidSet];
      let statuses = {};
      try {
        const data = await postPeer(base, '/_rift/friends/presence', { uids }, 1400);
        if (data.ok !== false && data.statuses && typeof data.statuses === 'object') statuses = data.statuses;
      } catch {
        /* unreachable peer counts as offline */
      }
      for (const uid of uids) {
        const status = STATUS_VALUES.has(statuses[uid]) ? statuses[uid] : 'offline';
        const key = presenceKey(base, uid);
        if ((presence.get(key) || 'offline') !== status) {
          presence.set(key, status);
          changed = true;
        }
      }
    }
    for (const key of [...presence.keys()]) {
      if (!currentKeys.has(key)) {
        presence.delete(key);
        changed = true;
      }
    }
    if (changed && !closed) manager.broadcastSocial();
  }

  function refreshPresence() {
    if (closed) return Promise.resolve();
    if (inFlight) return inFlight;
    inFlight = doRefreshPresence().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function handleHttp(req, res, pathname) {
    if (closed) {
      sendJson(res, 503, { ok: false, code: 'FEDERATION_CLOSED', message: '服务正在关闭' });
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' });
      res.end(JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' }));
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, code: err.code || 'BAD_REQUEST', message: err.message || '请求无效' });
      return;
    }
    const ip = normalizeRemoteIp(req.socket.remoteAddress);
    try {
      if (pathname === '/_rift/friends/request') {
        const requestId = String(body.requestId || '');
        const toUid = normalizeUid(body.toUid);
        const from = body.from && typeof body.from === 'object' ? body.from : {};
        const fromUid = normalizeUid(from.uid);
        const fromPort = validPort(from.port);
        if (!REQUEST_ID_RE.test(requestId) || !isValidUid(toUid) || !isValidUid(fromUid)) {
          sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: '好友申请内容无效' });
          return;
        }
        if (!fromPort) {
          sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: '好友申请缺少来源端口' });
          return;
        }
        const fromRef = {
          uid: fromUid,
          name: from.name,
          username: from.username,
          baseUrl: baseUrlFor(ip, fromPort),
        };
        const result = accounts.receiveRemoteFriendRequest(toUid, requestId, fromRef);
        manager.broadcastSocial();
        sendJson(res, 200, {
          ok: true,
          request: { id: requestId },
          target: { uid: result.target.uid, name: result.target.name, username: result.target.username },
        });
        return;
      }

      if (pathname === '/_rift/friends/accept') {
        const requestId = String(body.requestId || '');
        const by = body.by && typeof body.by === 'object' ? body.by : {};
        const byUid = normalizeUid(by.uid);
        const byPort = validPort(by.port);
        if (!REQUEST_ID_RE.test(requestId) || !isValidUid(byUid) || !byPort) {
          sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: '确认申请内容无效' });
          return;
        }
        const friendRef = { uid: byUid, name: by.name, username: by.username, baseUrl: baseUrlFor(ip, byPort) };
        const result = accounts.acceptRemoteOutgoingByRequest(requestId, friendRef);
        markOnline({ ...friendRef, baseUrl: baseUrlFor(ip, byPort) });
        manager.notifyRemoteFriendAccepted(result.accountId, result.friend);
        refreshPresence().catch(() => {});
        sendJson(res, 200, { ok: true, friend: { uid: result.friend.uid, name: result.friend.name } });
        return;
      }

      if (pathname === '/_rift/friends/decline') {
        const requestId = String(body.requestId || '');
        const byUid = normalizeUid(body.byUid);
        if (!REQUEST_ID_RE.test(requestId) || !isValidUid(byUid)) {
          sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: '拒绝申请内容无效' });
          return;
        }
        const result = accounts.declineRemoteOutgoingByRequest(requestId, byUid);
        manager.notifyRemoteFriendDeclined(result.accountId, '对方');
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/_rift/friends/remove') {
        const ownerUid = normalizeUid(body.ownerUid);
        const peerUid = normalizeUid(body.peerUid);
        if (!isValidUid(ownerUid) || !isValidUid(peerUid)) {
          sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: '删除好友内容无效' });
          return;
        }
        accounts.removeRemoteFriendByUid(ownerUid, peerUid);
        manager.broadcastSocial();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/_rift/friends/presence') {
        const rawUids = Array.isArray(body.uids) ? body.uids.slice(0, 100) : [];
        const statuses = {};
        for (const raw of new Set(rawUids.map((value) => normalizeUid(value)))) {
          if (!isValidUid(raw)) continue;
          const account = accounts.findByUid(raw);
          statuses[raw] = account ? manager.accountStatus(account.id) : 'offline';
        }
        sendJson(res, 200, { ok: true, statuses });
        return;
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: '未知的局域网好友接口' });
    } catch (err) {
      sendJson(res, 200, {
        ok: false,
        code: err instanceof AccountError ? err.code : 'FEDERATION_ERROR',
        message: err?.message || '局域网好友操作失败',
      });
    }
  }

  const intervalMs = Math.max(500, Number(refreshMs) || 2500);
  timer = setInterval(() => {
    refreshPresence().catch(() => {});
  }, intervalMs);
  if (timer.unref) timer.unref();

  return {
    enabled: true,
    handleHttp,
    requestFriendByUid,
    acceptIncoming,
    declineIncoming,
    removeRemoteFriend,
    refreshPresence,
    getRemoteStatus,
    close: async () => {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (inFlight) {
        try { await inFlight; } catch { /* noop */ }
      }
    },
  };
}
