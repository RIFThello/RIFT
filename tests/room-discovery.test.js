import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRiftServer } from '../server/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeSession(id, name) {
  return {
    id,
    name,
    room: null,
    player: null,
    messages: [],
    send(message) { this.messages.push(message); },
  };
}

test('room discovery: a bare room code is found on another RIFT server on the LAN', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rift-discovery-'));
  const discoveryPort = 42871;
  let host;
  let guest;
  try {
    host = await createRiftServer({ port: 0, host: '0.0.0.0', quiet: true, accountFile: path.join(dir, 'host.json'), discoveryPort });
    guest = await createRiftServer({ port: 0, host: '0.0.0.0', quiet: true, accountFile: path.join(dir, 'guest.json'), discoveryPort });
    await sleep(350);
    const session = makeSession('h', 'HOST');
    host.manager.createPrivateRoom(session, 'team', 'HOST');
    const room = host.manager.rooms.values().next().value;
    assert.ok(room && room.code);
    assert.equal(host.manager.rooms.get(room.code), room);

    const found = await guest.discovery.findRoom(room.code, 2000);
    assert.ok(found, 'the guest server discovers the host room on the LAN');
    assert.equal(found.port, host.port);
    assert.equal(found.code, room.code);
    assert.equal(typeof found.ip, 'string');
    assert.ok(found.ip.length > 0);

    const missing = await guest.discovery.findRoom('ZZZZZ', 500);
    assert.equal(missing, null, 'an unknown code must not resolve');
  } finally {
    if (guest) await guest.close();
    if (host) await host.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
