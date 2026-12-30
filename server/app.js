// HTTP + WebSocket transport for RIFT. Static files are served from public/,
// with /shared and /vendor mapped to the repository-level directories.

import http from 'node:http';
import fs from 'node:fs';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { RoomManager } from './game.js';
import { AccountStore, AccountError } from './accounts.js';
import { attachRoomDiscovery, DEFAULT_DISCOVERY_PORT } from './discovery.js';
import { attachFederation } from './federation.js';
import { TICK_RATE, SNAPSHOT_EVERY, MATCH, normalizeLoadout } from '../shared/defs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_DIR = path.join(ROOT, 'shared');
const VENDOR_DIR = path.join(ROOT, 'vendor');

/** Non-loopback IPv4 addresses, ordered with typical home-LAN ranges first. */
function lanIPv4Addresses() {
  const out = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      out.add(net.address);
    }
  }
  // Android WebViews often cannot rely on libuv enumerating Wi-Fi interfaces
  // inside an app sandbox. The native shell passes its ConnectivityManager
  // addresses through this variable so invite links advertise a reachable IP.
  for (const value of String(process.env.RIFT_LAN_HOSTS || '').split(',')) {
    const ip = value.trim();
    if (isIPv4(ip) && !ip.startsWith('127.') && ip !== '0.0.0.0') out.add(ip);
  }
  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    const m = /^172\.(\d+)\./.exec(ip);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return 2;
    if (ip.startsWith('169.254.')) return 9;
    return 5;
  };
  return [...out].sort((a, b) => rank(a) - rank(b));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// The browser bundle is ~1 MB of mostly text (Three.js, game code and CSS).
// Compressing it cuts the first load over slow links/tunnels by roughly 70%.
const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.txt', '.svg', '.webmanifest']);
const gzipCache = new Map();
function gzipBody(target) {
  const stat = fs.statSync(target);
  const key = `${target}|${stat.mtimeMs}|${stat.size}`;
  let body = gzipCache.get(key);
  if (!body) {
    body = zlib.gzipSync(fs.readFileSync(target), { level: 6 });
    if (gzipCache.size >= 200) gzipCache.clear();
    gzipCache.set(key, body);
  }
  return body;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self' data:; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

function resolveStatic(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  let base;
  let relative;
  if (decoded.startsWith('/shared/')) {
    base = SHARED_DIR;
    relative = decoded.slice('/shared/'.length);
  } else if (decoded.startsWith('/vendor/')) {
    base = VENDOR_DIR;
    relative = decoded.slice('/vendor/'.length);
  } else {
    base = PUBLIC_DIR;
    relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  }
  const target = path.resolve(base, relative);
  const baseWithSep = base.endsWith(path.sep) ? base : base + path.sep;
  if (target !== base && !target.startsWith(baseWithSep)) return null;
  return target;
}

function serveStatic(req, res, pathname) {
  const target = resolveStatic(pathname);
  if (!target) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      res.end('Not found');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : target.includes(`${path.sep}vendor${path.sep}`) ? 'public, max-age=86400' : 'no-cache',
      ...SECURITY_HEADERS,
    };
    const compressible = COMPRESSIBLE_EXT.has(ext);
    const wantsGzip = compressible && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    if (compressible) headers.Vary = 'Accept-Encoding';
    if (wantsGzip) {
      let body;
      try {
        body = gzipBody(target);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
        return;
      }
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(body);
      return;
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(target);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

/**
 * Creates the HTTP + WebSocket server. Returns a handle with the actual port
 * (useful when port 0 is requested in tests) and a close() helper.
 */
export async function createRiftServer(options = {}) {
  const host = options.host ?? '0.0.0.0';
  const requestedPort = options.port ?? 3000;
  const fallback = options.fallback ?? true;
  const quiet = options.quiet ?? false;
  const sessions = new Map();
  let idCursor = 0;
  let connectionLog = 0;
  let roomDiscovery = null;
  let federation = null;

  const accountFile = options.accountFile ?? process.env.RIFT_ACCOUNT_FILE ?? path.join(ROOT, 'server', 'data', 'accounts.json');
  const accounts = options.accounts || new AccountStore({ file: accountFile, now: options.now });
  const manager = new RoomManager({
    accounts,
    now: options.now,
    queueSlowMs: options.queueSlowMs,
    queueFastMs: options.queueFastMs,
    friendInviteTtlMs: options.friendInviteTtlMs,
  });
  manager.sessions = sessions;
  const smsSender = options.smsSender || null;
  const smsWebhookUrl = options.smsWebhookUrl ?? process.env.RIFT_SMS_WEBHOOK_URL ?? '';
  const publicUrl = String(options.publicUrl ?? process.env.RIFT_PUBLIC_URL ?? '').replace(/\/+$/, '');

  const authReply = (session, ok, extra = {}) => safeSend(session, { t: 'auth', ok, ...extra });

  async function deliverSms(phone, code) {
    if (smsSender) {
      await smsSender({ phone, code, app: 'RIFT', purpose: 'bind_phone' });
      return true;
    }
    if (smsWebhookUrl) {
      const res = await fetch(smsWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone, code, app: 'RIFT', purpose: 'bind_phone' }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`短信网关返回 ${res.status}`);
      return true;
    }
    // Development / LAN mode: no SMS gateway is configured, so the code is
    // returned to the page and displayed as a demo verification code.
    return false;
  }

  function attachAccount(session, account, token) {
    const old = session.account;
    if (old && old.id !== account.id) {
      manager.leave(session, { silent: true });
      if (session.authToken) accounts.revokeSession(session.authToken);
      session.account = null;
      session.authToken = null;
      manager.onAccountOffline(old.id);
    } else if (old && session.authToken && session.authToken !== token) {
      accounts.revokeSession(session.authToken);
    }
    session.account = account;
    session.authToken = token;
    session.name = account.name;
    // Do not replace the loadout of a player already seated in a room: the
    // room entry carries the client's current selection, and a late auth-resume
    // reply must not create a server/client weapon mismatch mid-match.
    if (!session.room && !session.player) session.loadout = normalizeLoadout(account.loadout || null);
    // If the account signs in while sitting in the 5V5 queue, show its saved
    // callsign in the queue roster as well.
    const queued = manager.teamQueue.get(session.id);
    if (queued) {
      queued.name = account.name;
      manager.broadcastQueue();
    }
    if (session.player) {
      session.player.name = account.name;
      session.room?.broadcastRoster();
    }
    manager.onAccountOnline(session);
    broadcastPresence();
  }

  function logoutSession(session) {
    const old = session.account;
    if (!old) {
      authReply(session, false, { loggedOut: true });
      return;
    }
    const wasActive = !!(session.room || manager.teamQueue.has(session.id));
    manager.leave(session, { silent: false });
    if (session.authToken) accounts.revokeSession(session.authToken);
    session.account = null;
    session.authToken = null;
    session.loadout = normalizeLoadout(null);
    manager.onAccountOffline(old.id);
    authReply(session, false, { loggedOut: true });
    if (wasActive) safeSend(session, { t: 'left' });
    broadcastPresence();
  }

  async function routeMessage(session, msg) {
    switch (msg.t) {
      case 'auth': {
        const account = accounts.resolveSession(msg.token);
        if (!account) {
          authReply(session, false, { code: 'INVALID_TOKEN', message: '登录已过期，请重新登录' });
          return;
        }
        attachAccount(session, account, String(msg.token));
        authReply(session, true, { token: String(msg.token), account: accounts.publicAccount(account), loadout: session.loadout });
        return;
      }
      case 'register': {
        try {
          const account = accounts.createAccount({ username: msg.username, password: msg.password, name: msg.name });
          const { token } = accounts.createSession(account.id);
          attachAccount(session, account, token);
          authReply(session, true, { token, account: accounts.publicAccount(account), loadout: session.loadout });
        } catch (err) {
          authReply(session, false, { code: err.code || 'REGISTER_FAILED', message: err.message || '注册失败，请重试' });
        }
        return;
      }
      case 'login': {
        try {
          const account = accounts.authenticate({ username: msg.username, password: msg.password });
          const { token } = accounts.createSession(account.id);
          attachAccount(session, account, token);
          authReply(session, true, { token, account: accounts.publicAccount(account), loadout: session.loadout });
        } catch (err) {
          authReply(session, false, { code: err.code || 'LOGIN_FAILED', message: err.message || '登录失败，请重试' });
        }
        return;
      }
      case 'logout':
        logoutSession(session);
        return;
      case 'loadout_set': {
        const normalized = normalizeLoadout(msg.loadout);
        session.loadout = normalized;
        if (session.account) {
          try {
            accounts.setLoadout(session.account.id, normalized);
          } catch {
            safeSend(session, { t: 'loadout', ok: false, code: 'LOADOUT_SAVE_FAILED', message: '改枪方案保存失败，请重试' });
            return;
          }
        }
        safeSend(session, { t: 'loadout', ok: true, loadout: normalized });
        return;
      }
      case 'phone_code': {
        if (!session.account) {
          safeSend(session, { t: 'phone_code', ok: false, code: 'NOT_AUTHENTICATED', message: '请先登录账号' });
          return;
        }
        try {
          const result = accounts.requestPhoneCode(session.account.id, msg.phone);
          let delivered;
          try {
            delivered = await deliverSms(result.phone, result.code);
          } catch (err) {
            accounts.cancelPhoneCode(session.account.id);
            safeSend(session, { t: 'phone_code', ok: false, code: 'SMS_FAILED', message: '验证码发送失败，请稍后重试' });
            return;
          }
          safeSend(session, {
            t: 'phone_code',
            ok: true,
            phoneMasked: result.phoneMasked,
            expiresIn: result.expiresIn,
            resendIn: result.resendIn,
            ...(delivered ? {} : { devCode: result.code }),
          });
        } catch (err) {
          safeSend(session, {
            t: 'phone_code',
            ok: false,
            code: err instanceof AccountError ? err.code : 'PHONE_ERROR',
            message: err.message || '获取验证码失败',
          });
        }
        return;
      }
      case 'phone_bind': {
        if (!session.account) {
          safeSend(session, { t: 'phone_bind', ok: false, code: 'NOT_AUTHENTICATED', message: '请先登录账号' });
          return;
        }
        try {
          const account = accounts.bindPhone(session.account.id, msg.phone, msg.code);
          session.account = account;
          safeSend(session, { t: 'phone_bind', ok: true, account: accounts.publicAccount(account) });
          manager.broadcastSocial();
        } catch (err) {
          safeSend(session, {
            t: 'phone_bind',
            ok: false,
            code: err instanceof AccountError ? err.code : 'PHONE_ERROR',
            message: err.message || '绑定手机号失败',
          });
        }
        return;
      }
      case 'room_find': {
        // LAN lookup for a bare 5-char room code (see server/discovery.js).
        const code = manager.normalizeRoomCode(msg.code);
        let result = null;
        if (code && roomDiscovery) {
          const local = manager.rooms.get(code);
          if (local && local.privateRoom && !local.inviteOnly) {
            result = { ip: '127.0.0.1', port: actualPort, code };
          } else {
            result = await roomDiscovery.findRoom(code, 1600);
          }
        }
        safeSend(session, {
          t: 'room_found',
          code: code || '',
          ok: !!result,
          ip: result ? result.ip : null,
          port: result ? result.port : null,
        });
        return;
      }
      default:
        break;
    }
    // Account names are server-owned: a logged-in player cannot impersonate
    // another callsign by editing the request.
    if ((msg.t === 'play' || msg.t === 'room_create' || msg.t === 'room_join') && session.account) {
      msg.name = session.account.name;
    }
    if ((msg.t === 'play' || msg.t === 'room_create' || msg.t === 'room_join') && msg.loadout !== undefined) {
      session.loadout = normalizeLoadout(msg.loadout);
    }
    await manager.handle(session, msg);
  }

  const wsOptions = { noServer: true, maxPayload: 8 * 1024, perMessageDeflate: false };
  const wss = new WebSocketServer(wsOptions);

  const safeSend = (session, payload) => {
    if (!session || !session.ws || session.ws.readyState !== WebSocket.OPEN) return;
    try {
      session.ws.send(JSON.stringify(payload));
    } catch {
      // Ignore sockets that closed between the readyState check and send().
    }
  };

  let presenceQueued = false;
  const broadcastPresence = (withSocial = true) => {
    if (presenceQueued) return;
    presenceQueued = true;
    queueMicrotask(() => {
      presenceQueued = false;
      const payload = {
        t: 'online',
        online: sessions.size,
        rooms: manager.publicRooms(),
        modes: manager.modeCounts(),
        queues: manager.queueSummary(),
      };
      for (const s of sessions.values()) safeSend(s, payload);
      // Room/queue changes also change friends' busy/online state.
      if (withSocial) manager.broadcastSocial();
    });
  };
  manager.setPresenceBroadcaster(broadcastPresence);

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    if (pathname.startsWith('/_rift/friends/')) {
      if (!federation) {
        sendJson(res, 404, { ok: false, code: 'FEDERATION_DISABLED', message: '未启用局域网好友发现' });
        return;
      }
      federation.handleHttp(req, res, pathname).catch((err) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, code: 'FEDERATION_ERROR', message: err?.message || '局域网好友操作失败' });
        else {
          try { res.end(); } catch { /* noop */ }
        }
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }
    if (pathname === '/healthz') {
      sendJson(res, 200, {
        name: 'RIFT',
        ok: true,
        online: sessions.size,
        rooms: manager.rooms.size,
        publicRooms: manager.publicRooms(),
        queues: manager.queueSummary(),
        uptime: Math.round(process.uptime()),
      });
      return;
    }
    serveStatic(req, res, pathname);
  });

  wss.on('connection', (ws, req) => {
    const id = `p${(++idCursor).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const session = {
      id,
      name: '',
      loadout: normalizeLoadout(null),
      room: null,
      player: null,
      ws,
      msgWindowStart: Date.now(),
      msgCount: 0,
      send: (msg) => safeSend(session, msg),
    };
    sessions.set(id, session);
    connectionLog++;

    ws.on('message', (data) => {
      const now = Date.now();
      if (now - session.msgWindowStart >= 1000) {
        session.msgWindowStart = now;
        session.msgCount = 0;
      }
      session.msgCount++;
      if (session.msgCount > 180) {
        // Way above the legitimate 40 Hz input rate: drop this socket.
        try {
          ws.close(1008, 'rate limit');
        } catch {
          /* noop */
        }
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      routeMessage(session, msg).catch((err) => {
        console.error('[ws] message handler failed', err);
        safeSend(session, { t: 'error', code: 'INTERNAL', message: '服务器处理请求失败，请重试' });
      });
    });

    ws.on('close', () => {
      const accountId = session.account?.id || null;
      try {
        manager.leave(session, { silent: true });
      } catch (err) {
        console.error('[ws] cleanup failed', err);
      }
      sessions.delete(id);
      if (accountId) {
        manager.onAccountOffline(accountId);
      }
      broadcastPresence();
    });
    ws.on('error', () => {});

    // The page uses this to build LAN invitation links for room-code play.
    // Only a server bound to all interfaces is reachable from other devices.
    const lan = host === '0.0.0.0' || host === '::' || host === '';
    let inviteHosts = [];
    if (lan) inviteHosts = lanIPv4Addresses();
    else if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') inviteHosts = [host];

    safeSend(session, {
      t: 'welcome',
      id,
      tickRate: TICK_RATE,
      snapshotRate: TICK_RATE / SNAPSHOT_EVERY,
      maxPlayers: MATCH.maxHumans,
      targetKills: MATCH.targetKills,
      duration: MATCH.duration,
      server: {
        port: actualPort,
        lan,
        hosts: inviteHosts,
        publicUrl: publicUrl || null,
      },
    });
    broadcastPresence();
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const tickMs = 1000 / TICK_RATE;
  const timer = setInterval(() => manager.tick(), tickMs);
  // Safety net: refresh the online count / queue summary periodically so a
  // browser that missed an event still converges to the true session count.
  const presenceTimer = setInterval(() => broadcastPresence(false), 3000);
  if (presenceTimer.unref) presenceTimer.unref();

  const listen = async (port) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  let actualPort = requestedPort;
  const maxAttempts = fallback && requestedPort !== 0 ? 10 : 1;
  let lastErr;
  for (let i = 0; i < maxAttempts; i++) {
    actualPort = requestedPort === 0 ? 0 : requestedPort + i;
    try {
      await listen(actualPort);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (err.code !== 'EADDRINUSE' || i === maxAttempts - 1) break;
    }
  }
  if (lastErr) {
    clearInterval(timer);
    throw lastErr;
  }
  const address = server.address();
  if (address && typeof address === 'object') actualPort = address.port;

  // Shared LAN room-code discovery (best effort; never blocks game traffic).
  const discoveryPort = Number.isInteger(Number(options.discoveryPort))
    ? Number(options.discoveryPort)
    : (Number(process.env.RIFT_DISCOVERY_PORT) || DEFAULT_DISCOVERY_PORT);
  roomDiscovery = attachRoomDiscovery({
    port: actualPort,
    host,
    discoveryPort,
    enabled: options.discovery !== false,
    getRoom: (code) => {
      const room = manager.rooms.get(code);
      return room && room.privateRoom && !room.inviteOnly ? room : null;
    },
    getUidOwner: (uid) => !!accounts.findByUid(uid),
  });

  if (options.federation !== false && options.discovery !== false && roomDiscovery) {
    federation = attachFederation({
      accounts,
      manager,
      discovery: roomDiscovery,
      port: actualPort,
      refreshMs: options.federationRefreshMs,
      fetchImpl: options.fetch,
    });
    manager.federation = federation;
    federation.refreshPresence().catch(() => {});
  }

  if (!quiet) {
    console.log(`\n  RIFT / 裂境 已启动`);
    console.log(`  ➜ 本机游玩   http://localhost:${actualPort}`);
    console.log(`  ➜ 同一局域网 http://<本机局域网IP>:${actualPort}`);
    console.log('  按 Ctrl+C 停止服务器\n');
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(presenceTimer);
    if (roomDiscovery) {
      try { await roomDiscovery.close(); } catch { /* noop */ }
    }
    if (federation) {
      try { await federation.close(); } catch { /* noop */ }
    }
    for (const s of sessions.values()) {
      try {
        s.ws.terminate();
      } catch {
        /* noop */
      }
    }
    sessions.clear();
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  };

  return {
    server,
    wss,
    manager,
    sessions,
    accounts,
    port: actualPort,
    host,
    discovery: roomDiscovery,
    federation,
    close,
    stats: () => ({ connections: connectionLog }),
  };
}
