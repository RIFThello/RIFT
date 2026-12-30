// LAN room-code discovery.
//
// Each RIFT server listens on one shared UDP port for short "do you have room
// CODE?" queries. A client that enters a bare 5-char room code on a different
// RIFT instance asks its own server to broadcast that query; the host server
// answers with its TCP port, so the client can open the host's page with
// ?room=CODE and auto-join. Only same-LAN discovery is supported (no internet
// rendezvous service); the manual invitation link remains the fallback.

import crypto from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';

export const DEFAULT_DISCOVERY_PORT = 42858;
const QUERY_MAGIC = 'RIFT-ROOM-FIND/1';
const REPLY_MAGIC = 'RIFT-ROOM-REPLY/1';
const UID_QUERY_MAGIC = 'RIFT-UID-FIND/1';
const UID_REPLY_MAGIC = 'RIFT-UID-REPLY/1';
const CODE_RE = /^[A-Z0-9]{5}$/;
const UID_RE = /^\d{8}$/;

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1';
}

/** Broadcast addresses for every non-internal IPv4 interface, plus loopback. */
function discoveryTargets() {
  const targets = new Set(['255.255.255.255', '127.0.0.1']);
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const net of list || []) {
        if (net.family !== 'IPv4' || net.internal || !net.address || !net.netmask) continue;
        const ip = String(net.address).split('.').map(Number);
        const mask = String(net.netmask).split('.').map(Number);
        if (ip.length !== 4 || mask.length !== 4) continue;
        if (ip.some((n) => !Number.isFinite(n)) || mask.some((n) => !Number.isFinite(n))) continue;
        targets.add(ip.map((n, i) => ((n & mask[i]) | (~mask[i] & 255)) >>> 0).join('.'));
      }
    }
  } catch {
    /* ignore interfaces that vanish while enumerating */
  }
  return [...targets];
}

/**
 * @param {object} opts
 * @param {number} opts.port            this server's TCP port
 * @param {string} [opts.host]          this server's bind address
 * @param {number} [opts.discoveryPort] shared UDP discovery port
 * @param {boolean} [opts.enabled]
 * @param {(code: string) => any} opts.getRoom  returns the room if joinable by code
 * @param {(uid: string) => boolean} [opts.getUidOwner]  true when this server owns the UID
 */
export function attachRoomDiscovery({
  port,
  host = '0.0.0.0',
  discoveryPort = DEFAULT_DISCOVERY_PORT,
  enabled = true,
  getRoom = () => null,
  getUidOwner = () => false,
}) {
  const udpPort = Number.isInteger(Number(discoveryPort)) && Number(discoveryPort) > 0 && Number(discoveryPort) < 65536
    ? Number(discoveryPort)
    : DEFAULT_DISCOVERY_PORT;
  if (!enabled || !Number.isInteger(Number(port)) || Number(port) <= 0) {
    return { port: udpPort, findRoom: async () => null, findUidOwner: async () => null, close: async () => {} };
  }
  const tcpPort = Number(port);
  const lanReachable = host === '0.0.0.0' || host === '::' || host === '' || host === undefined;
  let closed = false;
  const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  listener.on('error', () => {
    // Discovery is best-effort: a port/permission error never breaks the game.
  });
  listener.on('message', (buf, rinfo) => {
    try {
      if (closed) return;
      const parts = buf.toString('utf8').split('|');
      if (parts[0] === UID_QUERY_MAGIC && parts.length >= 3) {
        const uid = String(parts[1] || '');
        const nonce = String(parts[2] || '');
        if (!UID_RE.test(uid) || !nonce) return;
        // Servers bound to loopback only (--local) must not invite LAN hosts to
        // an unreachable address; same-machine loopback queries still work.
        if (!lanReachable && !isLoopback(rinfo.address)) return;
        if (!getUidOwner(uid)) return;
        listener.send(`${UID_REPLY_MAGIC}|${uid}|${nonce}|${tcpPort}`, rinfo.port, rinfo.address, () => {});
        return;
      }
      if (parts[0] !== QUERY_MAGIC || parts.length < 3) return;
      const code = String(parts[1] || '').toUpperCase();
      const nonce = String(parts[2] || '');
      if (!CODE_RE.test(code) || !nonce) return;
      // Servers bound to loopback only (--local) must not invite LAN hosts to
      // an unreachable address; same-machine loopback queries still work.
      if (!lanReachable && !isLoopback(rinfo.address)) return;
      const room = getRoom(code);
      if (!room || room.inviteOnly) return;
      listener.send(`${REPLY_MAGIC}|${code}|${nonce}|${tcpPort}`, rinfo.port, rinfo.address, () => {});
    } catch {
      /* ignore malformed packets */
    }
  });
  try {
    listener.bind(udpPort, '0.0.0.0');
    listener.unref();
  } catch {
    /* keep the server working without discovery */
  }

  /**
   * Ask the LAN whether any RIFT server owns `code`.
   * Resolves `{ ip, port, code }` for the first matching reply, or null.
   */
  function findRoom(code, timeoutMs = 1600) {
    const wanted = String(code || '').toUpperCase();
    if (closed || !CODE_RE.test(wanted)) return Promise.resolve(null);
    const waitMs = Math.max(250, Math.min(4000, Number(timeoutMs) || 1600));
    return new Promise((resolve) => {
      let requester;
      try {
        requester = dgram.createSocket('udp4');
      } catch {
        resolve(null);
        return;
      }
      const nonce = crypto.randomBytes(6).toString('hex');
      const message = Buffer.from(`${QUERY_MAGIC}|${wanted}|${nonce}`, 'utf8');
      const targets = discoveryTargets();
      let done = false;
      let sender = null;
      let timer = null;
      const finish = (result) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (sender) clearInterval(sender);
        try { requester.close(); } catch { /* already closed */ }
        resolve(result);
      };
      requester.on('error', () => finish(null));
      requester.on('message', (buf, rinfo) => {
        try {
          const parts = buf.toString('utf8').split('|');
          if (parts[0] !== REPLY_MAGIC || parts.length < 4) return;
          if (parts[1] !== wanted || parts[2] !== nonce) return;
          const replyPort = Number(parts[3]);
          if (!Number.isInteger(replyPort) || replyPort <= 0 || replyPort >= 65536) return;
          if (replyPort === tcpPort) return; // never route back to ourselves
          finish({ ip: rinfo.address, port: replyPort, code: wanted });
        } catch {
          /* ignore malformed reply */
        }
      });
      requester.bind(0, '0.0.0.0', () => {
        try { requester.setBroadcast(true); } catch { /* directed broadcasts may still work */ }
        const send = () => {
          if (done) return;
          for (const target of targets) {
            try { requester.send(message, udpPort, target, () => {}); } catch { /* ignore */ }
          }
        };
        send();
        sender = setInterval(send, 320);
      });
      timer = setTimeout(() => finish(null), waitMs);
    });
  }

  /**
   * Ask the LAN which RIFT server owns `uid`. Resolves
   * `{ ip, port, uid }` for the first matching reply, or null.
   */
  function findUidOwner(rawUid, timeoutMs = 1600) {
    const wanted = String(rawUid || '');
    if (closed || !UID_RE.test(wanted)) return Promise.resolve(null);
    const waitMs = Math.max(250, Math.min(4000, Number(timeoutMs) || 1600));
    return new Promise((resolve) => {
      let requester;
      try {
        requester = dgram.createSocket('udp4');
      } catch {
        resolve(null);
        return;
      }
      const nonce = crypto.randomBytes(6).toString('hex');
      const message = Buffer.from(`${UID_QUERY_MAGIC}|${wanted}|${nonce}`, 'utf8');
      const targets = discoveryTargets();
      let done = false;
      let sender = null;
      let timer = null;
      const finish = (result) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (sender) clearInterval(sender);
        try { requester.close(); } catch { /* already closed */ }
        resolve(result);
      };
      requester.on('error', () => finish(null));
      requester.on('message', (buf, rinfo) => {
        try {
          const parts = buf.toString('utf8').split('|');
          if (parts[0] !== UID_REPLY_MAGIC || parts.length < 4) return;
          if (parts[1] !== wanted || parts[2] !== nonce) return;
          const replyPort = Number(parts[3]);
          if (!Number.isInteger(replyPort) || replyPort <= 0 || replyPort >= 65536) return;
          if (replyPort === tcpPort) return; // never route back to ourselves
          finish({ ip: rinfo.address, port: replyPort, uid: wanted });
        } catch {
          /* ignore malformed reply */
        }
      });
      requester.bind(0, '0.0.0.0', () => {
        try { requester.setBroadcast(true); } catch { /* directed broadcasts may still work */ }
        const send = () => {
          if (done) return;
          for (const target of targets) {
            try { requester.send(message, udpPort, target, () => {}); } catch { /* ignore */ }
          }
        };
        send();
        sender = setInterval(send, 320);
      });
      timer = setTimeout(() => finish(null), waitMs);
    });
  }

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise((resolve) => {
      try {
        listener.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  return { port: udpPort, findRoom, findUidOwner, close };
}
