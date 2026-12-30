import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager, findPath, sanitizeName, AI_GOALS, humanShotSpread } from '../server/game.js';
import {
  ARENA,
  PLAYER,
  WEAPON,
  WEAPONS,
  SHIELD,
  BOT,
  MATCH,
  MODES,
  TEAM_QUEUE,
  TICK_DT,
  WORLD,
  MAPS,
  getMap,
  randomMapId,
  DEFAULT_LOADOUT,
  buildLoadoutWeapons,
  normalizeLoadout,
  clamp,
  wrapAngle,
} from '../shared/defs.js';
import {
  stepPlayer,
  forwardVector,
  raycastPlayer,
  raycastWorld,
  hasLineOfSight,
  clearWalkPath,
  isBlockedAt,
} from '../shared/sim.js';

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

function makeManager(seed = 42) {
  // Most legacy geometry tests use the original arena's coordinates. Map
  // randomisation itself is covered by the dedicated multi-map tests below.
  return new RoomManager({ random: seeded(seed), mapPicker: () => 'arena' });
}

function makeSession(id, name = 'TESTER') {
  const messages = [];
  return {
    id,
    name,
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
    count(type) {
      return messages.filter((m) => m.t === type).length;
    },
  };
}

function tickRoom(manager, room, seconds) {
  const ticks = Math.ceil(seconds / TICK_DT);
  for (let i = 0; i < ticks; i++) room.tick();
}

function play(manager, mode, id, name = id.toUpperCase()) {
  const session = makeSession(id, name);
  manager.handle(session, { t: 'play', mode, name });
  return session;
}

/** Queue a guest session for 5V5 matchmaking without waiting for the timer. */
function queueTeam(manager, id, name = id.toUpperCase()) {
  const session = makeSession(id, name);
  manager.handle(session, { t: 'play', mode: 'team', name });
  return session;
}

/** Two real players in the 1v1 mode: a private, bot-free, active match. */
function enterDuel(manager, idA = 'a', nameA = 'ACE', idB = 'b', nameB = 'BEE') {
  const a = play(manager, 'duel', idA, nameA);
  const b = play(manager, 'duel', idB, nameB);
  return { a, b, room: a.room };
}

function freshPlayer() {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, onGround: true };
}

/** Place a combatant in the clear north lane, with histories consistent. */
function placePlayer(room, p, x, z, yaw = 0, pitch = 0) {
  p.x = x;
  p.y = 0;
  p.z = z;
  p.yaw = yaw;
  p.pitch = pitch;
  p.vx = p.vy = p.vz = 0;
  p.onGround = true;
  p.crouch = false;
  p.sliding = false;
  p.slideTimer = 0;
  p.ads = false;
  p.alive = true;
  p.hp = 100;
  p.shield = SHIELD.max;
  p.spawnProtect = 0;
  p.fireCooldown = 0;
  p.reloadTimer = 0;
  p.history = [{ time: room.elapsed, x, y: 0, z, c: 0, sl: 0 }];
}

// ---------------------------------------------------------------------------
// Movement, physics and hitboxes
// ---------------------------------------------------------------------------

test('arena: every spawn is clear, inside the bounds and faces the centre', () => {
  assert.equal(ARENA.spawns.length, 12);
  for (const sp of ARENA.spawns) {
    assert.equal(isBlockedAt(sp.x, sp.z, PLAYER.radius + 0.1), false, `spawn ${sp.x},${sp.z} blocked`);
    assert.ok(Math.abs(sp.x) < WORLD.playableHalf && Math.abs(sp.z) < WORLD.playableHalf);
    const f = forwardVector(sp.yaw);
    const dot = (f.x * -sp.x + f.z * -sp.z) / Math.hypot(sp.x, sp.z);
    assert.ok(dot > 0.99, `spawn facing wrong way: ${dot}`);
  }
});

test('maps: all layouts have clear spawns, valid boxes, and connected AI navigation', () => {
  assert.ok(MAPS.length >= 5, 'the game should ship with a varied map pool');
  assert.equal(new Set(MAPS.map((m) => m.id)).size, MAPS.length, 'map ids must be unique');
  assert.equal(getMap('missing-map').id, ARENA.id, 'unknown map ids fall back to the classic arena');
  for (const map of MAPS) {
    assert.ok(map.name && map.description, `${map.id} needs a display name and description`);
    assert.ok(map.spawns.length >= 12, `${map.id} needs enough spawn points`);
    for (const sp of map.spawns) {
      assert.equal(isBlockedAt(sp.x, sp.z, PLAYER.radius + 0.1, map), false, `${map.id} spawn ${sp.x},${sp.z} is blocked`);
      assert.ok(Math.abs(sp.x) < WORLD.playableHalf && Math.abs(sp.z) < WORLD.playableHalf, `${map.id} spawn out of bounds`);
    }
    for (const b of map.boxes) {
      assert.ok(b.sx > 0 && b.sz > 0 && b.h > 0, `${map.id} box ${b.tag} must have positive size`);
      assert.ok(b.minX >= -WORLD.half && b.maxX <= WORLD.half && b.minZ >= -WORLD.half && b.maxZ <= WORLD.half, `${map.id} box ${b.tag} out of bounds`);
      assert.ok(Math.abs(b.minX - (b.cx - b.sx / 2)) < 0.002 && Math.abs(b.maxZ - (b.cz + b.sz / 2)) < 0.002, `${map.id} box ${b.tag} has inconsistent bounds`);
    }
    if (map.id !== ARENA.id) {
      const start = map.spawns[0];
      for (let i = 1; i < map.spawns.length; i++) {
        const goal = map.spawns[i];
        const path = findPath(start.x, start.z, goal.x, goal.z, map);
        assert.ok(path.length > 0, `${map.id}: A* must connect spawn 0 to spawn ${i}`);
        let px = start.x;
        let pz = start.z;
        for (const wp of path) {
          assert.ok(clearWalkPath(px, pz, wp.x, wp.z, PLAYER.radius + 0.15, map), `${map.id}: path crosses geometry`);
          px = wp.x;
          pz = wp.z;
        }
      }
    }
  }
});

test('maps: collision and hitscan follow the selected layout rather than the classic arena', () => {
  const crossfire = getMap('crossfire');
  const crate = crossfire.boxes.find((b) => b.tag === 'midCrate' && b.cx === 20 && b.cz === 4.5);
  assert.ok(crate, 'crossfire crate definition missing');
  assert.equal(isBlockedAt(20, 4.5, PLAYER.radius, crossfire), true);
  assert.equal(isBlockedAt(20, 4.5, PLAYER.radius, ARENA), false, 'the same spot is open on the classic arena');
  const hit = raycastWorld(20, 1.5, 0, 0, 0, 1, 50, crossfire);
  assert.ok(hit && hit.box, 'the crossfire crate should stop a ray');
  assert.equal(hit.box.tag, 'midCrate');
  const arenaHit = raycastWorld(20, 1.5, 0, 0, 0, 1, 50, ARENA);
  assert.equal(arenaHit?.box ?? null, null, 'the classic arena has no crate on this line (only the outer wall)');
  assert.equal(isBlockedAt(20, 4.5, PLAYER.radius, getMap('arena')), false);

  // Walking into the crate stops at its collision face on the selected map.
  const p = { ...freshPlayer(), x: 20, z: 2.5, onGround: true };
  const cmd = { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: false };
  for (let i = 0; i < 50; i++) stepPlayer(p, cmd, TICK_DT, crossfire);
  assert.ok(p.z <= crate.minZ - PLAYER.radius + 0.02, `expected the crate to block movement at z=${p.z}`);
  assert.ok(p.z > crate.minZ - PLAYER.radius - 0.35, 'movement should stop at the crate rather than short of it');
});

test('maps: random selection is bounded, avoids immediate repeats, and reaches every map', () => {
  const rng = seeded(90210);
  const seen = new Set();
  let previous = null;
  for (let i = 0; i < 120; i++) {
    const id = randomMapId(rng, previous);
    assert.ok(MAPS.some((m) => m.id === id), `unexpected map id ${id}`);
    if (previous) assert.notEqual(id, previous, 'consecutive maps must differ');
    seen.add(id);
    previous = id;
  }
  assert.equal(seen.size, MAPS.length, 'every map should be reachable by random selection');
});

test('maps: the server picks a random map at match start, broadcasts it to everyone, and rerolls on restart', () => {
  // No mapPicker override here: this exercises the production random path.
  const manager = new RoomManager({ random: seeded(4242) });
  const host = makeSession('map-host', 'HOST');
  const guest = makeSession('map-guest', 'GUEST');
  manager.handle(host, { t: 'room_create', mode: 'rumble', name: 'HOST' });
  const joinedHost = host.last('joined');
  assert.ok(MAPS.some((m) => m.id === joinedHost.room.map), 'waiting rooms advertise a valid map id');
  manager.handle(guest, { t: 'room_join', code: joinedHost.room.code, name: 'GUEST' });
  const room = manager.rooms.get(joinedHost.room.code);
  assert.equal(guest.last('joined').room.map, room.mapId);

  manager.handle(host, { t: 'room_start' });
  assert.equal(room.phase, 'playing');
  assert.ok(MAPS.some((m) => m.id === room.mapId), 'the selected map must come from the shared map pool');
  const startHost = host.last('start');
  const startGuest = guest.last('start');
  assert.equal(startHost.map, room.mapId, 'host start message carries the server map');
  assert.equal(startGuest.map, room.mapId, 'guest start message carries the same map');
  assert.equal(startHost.mapName, room.map.name);
  assert.equal(guest.last('roster').room.map, room.mapId, 'roster updates keep the map in sync');
  assert.equal(guest.last('s').map, room.mapId, 'snapshots carry the map for late joiners and resync');
  for (const p of room.allPlayers()) {
    assert.equal(isBlockedAt(p.x, p.z, PLAYER.radius - 0.03, room.map), false, `${p.name} spawned inside geometry on ${room.mapId}`);
  }

  const firstMap = room.mapId;
  room.startMatch();
  assert.notEqual(room.mapId, firstMap, 'a rematch must not immediately repeat the previous map');
  assert.equal(host.last('start').map, room.mapId);
  assert.equal(guest.last('start').map, room.mapId);
  assert.equal(room.lastMapId, room.mapId);
});

test('movement: walks forward, applies view angles, stops at walls and jumps', () => {
  const p = freshPlayer();
  const cmd = { forward: 1, strafe: 0, yaw: 0, pitch: 0, jump: false, sprint: false };
  for (let i = 0; i < 40; i++) stepPlayer(p, cmd, TICK_DT);
  assert.ok(p.z < -4, `expected to move toward -Z, got z=${p.z}`);
  assert.ok(Math.abs(p.x) < 1e-6);
  const speed = Math.hypot(p.vx, p.vz);
  assert.ok(speed > PLAYER.speed * 0.85 && speed <= PLAYER.speed + 0.01, `speed ${speed}`);

  stepPlayer(p, { forward: 0, strafe: 0, yaw: 1.25, pitch: 0.3, jump: false, sprint: false }, TICK_DT);
  assert.equal(p.yaw, 1.25);
  assert.equal(p.pitch, 0.3);

  const q = freshPlayer();
  q.z = -6.2;
  const towardTower = { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: true };
  for (let i = 0; i < 120; i++) stepPlayer(q, towardTower, TICK_DT);
  assert.ok(q.z >= -5.5, `walked through tower: z=${q.z}`);
  assert.ok(q.z <= -2.1 - PLAYER.radius + 0.01, `did not reach tower cover: z=${q.z}`);

  const r = freshPlayer();
  stepPlayer(r, { forward: 0, strafe: 0, yaw: 0, jump: true, sprint: false }, TICK_DT);
  let apex = 0;
  for (let i = 0; i < 80; i++) {
    stepPlayer(r, { forward: 0, strafe: 0, yaw: 0, jump: false, sprint: false }, TICK_DT);
    apex = Math.max(apex, r.y);
  }
  assert.ok(apex > 0.85 && apex < 1.3, `unexpected jump apex ${apex}`);
  assert.equal(r.y, 0);
  assert.equal(r.onGround, true);
});

test('movement: diagonal input is normalised and sprint is faster', () => {
  const p = freshPlayer();
  for (let i = 0; i < 50; i++) {
    stepPlayer(p, { forward: 1, strafe: 1, yaw: 0, jump: false, sprint: false }, TICK_DT);
  }
  const diagSpeed = Math.hypot(p.vx, p.vz);
  assert.ok(diagSpeed <= PLAYER.speed + 0.02, `diagonal speed too high ${diagSpeed}`);

  const sprinter = freshPlayer();
  sprinter.x = 29.5;
  sprinter.z = 8;
  for (let i = 0; i < 80; i++) {
    stepPlayer(sprinter, { forward: 1, strafe: 0, yaw: Math.PI, jump: false, sprint: true }, TICK_DT);
  }
  assert.ok(Math.hypot(sprinter.vx, sprinter.vz) > PLAYER.speed + 0.7, 'sprint should be faster');
});

test('movement tech: crouch slows, slide boosts, slide-jump keeps momentum, wall-jump pushes away', () => {
  const croucher = freshPlayer();
  for (let i = 0; i < 40; i++) {
    stepPlayer(croucher, { forward: 1, strafe: 0, yaw: 0, pitch: 0, jump: false, sprint: false, crouch: true }, TICK_DT);
  }
  assert.ok(Math.hypot(croucher.vx, croucher.vz) <= PLAYER.crouchSpeed + 0.02, 'crouch should cap speed');
  assert.equal(croucher.crouch, true);

  const p = freshPlayer();
  p.x = 29.5; p.z = -28;
  const run = { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: true, crouch: false };
  for (let i = 0; i < 45; i++) stepPlayer(p, run, TICK_DT);
  assert.ok(Math.hypot(p.vx, p.vz) > 7.4, 'sprinter should reach sprint speed');
  const slide = { ...run, sprint: true, crouch: true };
  stepPlayer(p, slide, TICK_DT);
  assert.equal(p.sliding, true, 'crouch while sprinting should start a slide');
  assert.ok(Math.hypot(p.vx, p.vz) > 9.2, 'slide entry should boost speed to ~9.9 m/s');
  for (let i = 0; i < 5; i++) stepPlayer(p, slide, TICK_DT);
  assert.equal(p.crouch, true);
  assert.ok(p.slideTimer > 0);
  const beforeJump = Math.hypot(p.vx, p.vz);
  assert.ok(beforeJump > 8.5 && beforeJump < 9.9, `slide should decay gradually, got ${beforeJump}`);
  stepPlayer(p, { ...slide, jump: true }, TICK_DT);
  assert.equal(p.onGround, false);
  assert.equal(p.sliding, false);
  assert.equal(p.crouch, false);
  assert.ok(p.vy > 5.5, 'slide-jump should launch upward');
  for (let i = 0; i < 10; i++) {
    stepPlayer(p, { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: false, crouch: false }, TICK_DT);
  }
  assert.equal(p.onGround, false);
  const airSpeed = Math.hypot(p.vx, p.vz);
  assert.ok(airSpeed > 8.1, `slide-jump should preserve speed above sprint, got ${airSpeed}`);

  const q = freshPlayer();
  q.x = 0;
  q.z = -2.535;
  q.y = 1.5;
  q.vy = 0;
  q.vz = 1.5;
  q.onGround = false;
  const neutral = { forward: 0, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: false, crouch: false };
  stepPlayer(q, neutral, TICK_DT);
  assert.equal(q.wallTouch, true, 'moving into the tower while airborne should register wall contact');
  assert.ok(q.wallNz < -0.9, 'wall normal should point away from the tower (-Z)');
  stepPlayer(q, { ...neutral, jump: true }, TICK_DT);
  assert.ok(q.vz < -5.0, `wall jump should push away from the wall, vz=${q.vz}`);
  assert.ok(q.vy > 4.0, `wall jump should add upward velocity, vy=${q.vy}`);
  assert.ok(q.wallJumpCooldown > 0);
});

test('ADS: slows grounded movement, lowers spread, and is cancelled by a slide', () => {
  const p = freshPlayer();
  p.x = 29.5;
  const adsCmd = { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: true, ads: true, adsSlow: WEAPONS[0].adsMoveFactor };
  for (let i = 0; i < 60; i++) stepPlayer(p, adsCmd, TICK_DT);
  assert.equal(p.ads, true);
  const adsSpeed = Math.hypot(p.vx, p.vz);
  assert.ok(adsSpeed <= PLAYER.speed * WEAPONS[0].adsMoveFactor + 0.05, `ADS should slow walking, got ${adsSpeed}`);
  assert.ok(adsSpeed > PLAYER.speed * WEAPONS[0].adsMoveFactor - 0.3, 'expected a stable ADS walk speed');

  const hip = { onGround: true, sliding: false, ads: false };
  const ads = { onGround: true, sliding: false, ads: true };
  for (const w of WEAPONS) {
    assert.ok(humanShotSpread(ads, w) < humanShotSpread(hip, w), `${w.name} should be more accurate while aiming`);
    assert.ok(Math.abs(humanShotSpread(ads, w) - w.spread * w.adsSpreadMul) < 1e-9);
  }
  // LR-8 has the strongest zoom and the biggest spread reduction.
  assert.equal(WEAPONS[2].adsFov, 13, 'LR-8 uses a 6x scope (78 / 13 = 6)');
  assert.ok(WEAPONS[2].label.includes('狙击'), 'LR-8 is labelled as a sniper rifle');
  assert.ok(WEAPONS[2].adsFov < WEAPONS[0].adsFov);
  assert.ok(WEAPONS[2].adsFov < WEAPONS[1].adsFov);
  assert.ok(WEAPONS[2].adsSpreadMul < WEAPONS[0].adsSpreadMul);

  // A slide forces ADS off until the slide ends.
  const q = freshPlayer();
  q.x = 29.5; q.z = -28;
  const run = { forward: 1, strafe: 0, yaw: Math.PI, pitch: 0, jump: false, sprint: true, ads: true, adsSlow: 0.72 };
  // Turning ADS on cancels sprint, so build speed without ADS first.
  for (let i = 0; i < 45; i++) stepPlayer(q, { ...run, ads: false, crouch: false }, TICK_DT);
  stepPlayer(q, { ...run, crouch: true }, TICK_DT);
  assert.equal(q.sliding, true);
  assert.equal(q.ads, false, 'ADS must be lowered while sliding');
});

test('hitscan: head and body shots register and world geometry blocks shots', () => {
  const target = { x: 0, y: 0, z: -10, alive: true };
  const origin = { x: 0, y: 1.62, z: 0 };
  let dir = forwardVector(0, 0);
  let hit = raycastPlayer(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, target, 50);
  assert.ok(hit);
  assert.equal(hit.head, true, 'a level shot at eye height should hit the head sphere');
  assert.ok(Math.abs(hit.z - (-10 + 0.25)) < 0.02);

  target.z = -8;
  dir = forwardVector(0, -0.06);
  hit = raycastPlayer(0, 1.62, 0, dir.x, dir.y, dir.z, target, 50);
  assert.ok(hit);
  assert.equal(hit.head, false);
  assert.ok(Math.abs(hit.z - (-8 + 0.38)) < 0.04);

  dir = forwardVector(0, -0.4);
  hit = raycastPlayer(0, 1.62, 0, dir.x, dir.y, dir.z, target, 50);
  assert.equal(hit, null);

  const wall = ARENA.boxes.find((b) => b.tag === 'tower');
  const r = raycastWorld(-6, 1.5, 0, 1, 0, 0, 50);
  assert.ok(r);
  assert.equal(r.box.id, wall.id);
  assert.ok(Math.abs(r.dist - (6 + wall.minX)) < 0.01);
  assert.equal(hasLineOfSight(-6, 1.6, 0, 6, 1.2, 0), false);
  assert.equal(hasLineOfSight(29.5, 1.6, 2, 29.5, 1.2, 12), true);
});

test('hitboxes: crouching or sliding lowers the silhouette so head-height shots pass over', () => {
  const dir = forwardVector(0, 0);
  const standing = { x: 0, y: 0, z: -8, alive: true };
  const crouched = { x: 0, y: 0, z: -8, alive: true, crouch: true };
  const sliding = { x: 0, y: 0, z: -8, alive: true, sliding: true };
  assert.ok(raycastPlayer(0, 1.62, 0, dir.x, 0, dir.z, standing, 50));
  assert.equal(raycastPlayer(0, 1.62, 0, dir.x, 0, dir.z, crouched, 50), null);
  assert.equal(raycastPlayer(0, 1.62, 0, dir.x, 0, dir.z, sliding, 50), null);
  const low = forwardVector(0, -0.18);
  assert.ok(raycastPlayer(0, 1.62, 0, low.x, low.y, low.z, crouched, 50), 'low shot should hit crouched body');
});

test('navigation: A* finds valid paths between all roam goals', () => {
  for (let i = 0; i < ARENA.spawns.length; i += 2) {
    const start = ARENA.spawns[i];
    for (let j = 0; j < AI_GOALS.length; j += 14) {
      const goal = AI_GOALS[j];
      const path = findPath(start.x, start.z, goal.x, goal.z);
      assert.ok(path.length > 0, `no path from ${i} to goal ${j}`);
      let prevX = start.x;
      let prevZ = start.z;
      for (const wp of path) {
        assert.ok(clearWalkPath(prevX, prevZ, wp.x, wp.z, PLAYER.radius + 0.15));
        prevX = wp.x;
        prevZ = wp.z;
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Modes, matchmaking and team/duel rules
// ---------------------------------------------------------------------------

test('modes: rumble fills with bots, shares one online room, and old modes are gone', () => {
  const manager = makeManager(7);
  const a = play(manager, 'rumble', 'p1', 'ALPHA');
  const joined = a.last('joined');
  assert.ok(joined);
  assert.equal(joined.room.mode, 'rumble');
  assert.equal(joined.room.targetKills, 20);
  const room = a.room;
  assert.equal(room.humans.size, 1);
  assert.equal(room.bots.size, 5);
  assert.equal(room.roster().length, 6);
  const botWeapons = new Set([...room.bots.values()].map((b) => b.active));
  assert.ok(botWeapons.size >= 3, 'bots should cycle through a variety of weapons');

  // A second human joins the same rumble room and a bot leaves to keep 6.
  const b = play(manager, 'rumble', 'p2', 'BRAVO');
  assert.equal(b.room, room);
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 4);
  assert.equal(room.roster().length, 6);

  // The old message types are gone and do nothing.
  const legacy = makeSession('old', 'LEGACY');
  for (const t of ['quick', 'create', 'join']) manager.handle(legacy, { t, name: 'LEGACY', code: 'ABCDE' });
  assert.equal(legacy.room, null);
  assert.equal(legacy.messages.length, 0);
  const bad = play(manager, 'battle-royale-2000', 'x1', 'X');
  assert.equal(bad.room, null);
  assert.equal(bad.last('error').code, 'NO_MODE');

  // Movement and bots still work in the mode.
  const p = a.player;
  p.spawnProtect = 0;
  const startX = p.x;
  const startZ = p.z;
  for (let i = 1; i <= 30; i++) {
    manager.handle(a, { t: 'input', seq: i, forward: 1, strafe: 0, yaw: p.yaw, pitch: 0, jump: false, sprint: false, fire: false });
    room.tick();
  }
  assert.ok(Math.hypot(p.x - startX, p.z - startZ) > 1.5, 'server should simulate human input');
  assert.equal(p.lastAck, 30);
  const snap = a.last('s');
  assert.equal(snap.ack, 30);
  assert.equal(snap.players.length, 6);
  assert.equal(a.player.queue.length <= 1, true);
  tickRoom(manager, room, 8);
  let shots = 0;
  for (const bot of room.bots.values()) shots += bot.shots;
  assert.ok(shots > 0, 'bots should fire in rumble');
  for (const other of room.allPlayers()) assert.equal(isBlockedAt(other.x, other.z, PLAYER.radius - 0.03), false, `${other.name} inside geometry`);
});

test('modes: 5V5 matchmaking fills two teams, blocks friendly fire and returns players to the queue after the result', () => {
  const manager = makeManager(11);
  const a = queueTeam(manager, 'h1', 'HOST');
  const b = queueTeam(manager, 'h2', 'GUEST');
  assert.equal(a.room, null, 'queueing must not put the player into a match yet');
  assert.equal(manager.teamQueue.size, 2);
  assert.equal(a.last('queue').count, 2);
  assert.equal(a.last('queue').stage, 'slow');

  const room = manager.startTeamMatchFromQueue();
  assert.ok(room);
  assert.equal(room.mode, 'team');
  assert.equal(a.room, room);
  assert.equal(b.room, room);
  assert.equal(a.last('joined').room.mode, 'team');
  assert.equal(a.last('joined').room.targetKills, 30);
  assert.equal(room.phase, 'playing');
  assert.equal(room.roster().length, 10);
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 8);
  assert.equal([...room.allPlayers()].filter((p) => p.team === 0).length, 5);
  assert.equal([...room.allPlayers()].filter((p) => p.team === 1).length, 5);
  assert.equal(a.player.team, 0);
  assert.equal(b.player.team, 1, 'the second queued human joins the other team');
  assert.equal(a.player.palette, 0, 'team ALPHA uses the coral palette');

  // Friendly fire: aim at a same-team bot in the open lane; it must take no damage.
  const pa = a.player;
  const ally = [...room.bots.values()].find((bot) => bot.team === 0);
  const enemy = [...room.bots.values()].find((bot) => bot.team === 1);
  pa.spawnProtect = 0;
  placePlayer(room, pa, 0, 27.4, 0, -0.06);
  placePlayer(room, ally, 0, 20);
  placePlayer(room, enemy, 24, -28);
  for (const other of room.allPlayers()) other.spawnProtect = 0;
  room.processFire(pa, true, 1, 0);
  const ffShot = a.last('shot');
  assert.notEqual(ffShot.hit, ally.id, 'friendly fire must not register on teammates');
  assert.equal(ally.shield, SHIELD.max);
  assert.equal(ally.hp, 100);

  // Last point of team score: an elimination by ALPHA ends the match for the team.
  placePlayer(room, enemy, 0, 20.5);
  placePlayer(room, pa, 0, 27.4, 0, -0.06);
  room.teamKills[0] = MODES.team.targetKills - 1;
  room.applyDamage(enemy, 9999, pa, false);
  assert.equal(room.phase, 'ended');
  const over = a.last('over');
  assert.equal(over.mode, 'team');
  assert.equal(over.reason, 'score');
  assert.equal(over.winnerTeam, 0);
  assert.equal(over.winnerId, null);
  assert.equal(over.teamScores[0], MODES.team.targetKills);
  assert.ok(over.standings.every((s) => s.team === 0 || s.team === 1));
  assert.equal(over.standings.find((s) => s.id === 'h1').kills, 1);

  // After the result countdown, 5V5 players are re-queued for matchmaking
  // instead of the old room silently restarting with bots.
  const ticks = Math.ceil((MATCH.restartDelay + 0.1) / TICK_DT);
  for (let i = 0; i < ticks; i++) manager.tick();
  assert.equal(manager.rooms.has(room.code), false, 'the finished match room is closed');
  assert.equal(a.room, null);
  assert.equal(b.room, null);
  assert.equal(manager.teamQueue.size, 2);
  assert.equal(manager.queueStage, 'slow');
  // This manager uses the real clock, so allow a few ms of test-runner drift.
  assert.ok(Math.abs(manager.queueInfo().remainingMs - manager.queueSlowMs) <= 5);
  assert.equal(a.last('queue').stage, 'slow');
  assert.equal(b.last('queue').stage, 'slow');
});

test('matchmaking: 2 players start a 5-minute countdown and 4+ shorten it to 1 minute', () => {
  let t = 1_000_000;
  const manager = new RoomManager({ now: () => t, random: seeded(3) });
  const s1 = queueTeam(manager, 'q1', 'ONE');
  assert.equal(manager.teamQueue.size, 1);
  assert.equal(manager.queueStage, 'none', 'one player must not start a countdown');
  assert.equal(manager.queueDeadline, null);
  assert.equal(manager.queueInfo().remainingMs, 0);

  const s2 = queueTeam(manager, 'q2', 'TWO');
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueDeadline, t + TEAM_QUEUE.slowMs);
  assert.equal(manager.queueInfo().remainingMs, 300000);
  assert.equal(s1.last('queue').count, 2);
  assert.equal(s1.last('queue').remainingMs, 300000);
  assert.equal(s1.last('queue').stage, 'slow');

  t += 100000;
  manager.tick();
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueDeadline, 1_000_000 + TEAM_QUEUE.slowMs, '2-3 players keep the original 5-minute deadline');
  assert.equal(manager.queueInfo().remainingMs, 200000);
  assert.equal(manager.rooms.size, 0);

  const s3 = queueTeam(manager, 'q3', 'THREE');
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueInfo().remainingMs, 200000, 'a third player must not reset the 5-minute timer');

  const s4 = queueTeam(manager, 'q4', 'FOUR');
  assert.equal(manager.queueStage, 'fast');
  assert.equal(manager.queueDeadline, t + TEAM_QUEUE.fastMs, 'the 4th player replaces the timer with a 1-minute one');
  assert.equal(manager.queueInfo().remainingMs, 60000);
  assert.equal(s1.last('queue').stage, 'fast');

  t += 20000;
  manager.tick();
  assert.equal(manager.rooms.size, 0);
  const s5 = queueTeam(manager, 'q5', 'FIVE');
  assert.equal(manager.queueStage, 'fast');
  assert.equal(manager.queueInfo().remainingMs, 40000, 'a fifth player must not reset the 1-minute timer');

  t += 39999;
  manager.tick();
  assert.equal(manager.rooms.size, 0);
  t += 1;
  manager.tick();
  assert.equal(manager.rooms.size, 1, 'the match starts when the countdown expires');
  const room = [...manager.rooms.values()][0];
  assert.equal(room.mode, 'team');
  assert.equal(room.humans.size, 5);
  assert.equal(room.bots.size, 5);
  assert.equal([...room.allPlayers()].filter((p) => p.team === 0).length, 5);
  assert.equal([...room.allPlayers()].filter((p) => p.team === 1).length, 5);
  assert.equal([...room.humans.values()].filter((p) => p.team === 0).length, 3);
  assert.equal([...room.humans.values()].filter((p) => p.team === 1).length, 2);
  assert.equal(manager.teamQueue.size, 0);
  assert.equal(manager.queueStage, 'none');
  for (const s of [s1, s2, s3, s4, s5]) {
    assert.equal(s.room, room);
    assert.ok(s.last('joined'), 'every queued player receives their match');
  }
});

test('matchmaking: dropping below 4 restores the 5-minute timer and dropping below 2 cancels it', () => {
  let t = 5_000_000;
  const manager = new RoomManager({ now: () => t, random: seeded(5) });
  const sessions = ['a', 'b', 'c', 'd'].map((id) => queueTeam(manager, id, id.toUpperCase()));
  assert.equal(manager.queueStage, 'fast');
  assert.equal(manager.queueInfo().remainingMs, manager.queueFastMs);

  t += 10000;
  manager.handle(sessions[3], { t: 'leave' });
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueInfo().remainingMs, manager.queueSlowMs, '3 players are back on the 5-minute timer');
  assert.equal(sessions[3].last('left').t, 'left');

  manager.handle(sessions[2], { t: 'leave' });
  assert.equal(manager.teamQueue.size, 2);
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueDeadline, t + manager.queueSlowMs, 'going from 3 to 2 players keeps the timer');

  manager.handle(sessions[1], { t: 'leave' });
  assert.equal(manager.teamQueue.size, 1);
  assert.equal(manager.queueStage, 'none');
  assert.equal(manager.queueDeadline, null);
  assert.equal(manager.queueInfo().remainingMs, 0);

  t += manager.queueSlowMs * 2;
  manager.tick();
  assert.equal(manager.rooms.size, 0, 'a lone queued player never starts a match');
});

test('matchmaking: a match seats at most 10 humans while extra queued players keep waiting', () => {
  let t = 9_000_000;
  const manager = new RoomManager({ now: () => t, random: seeded(7) });
  const sessions = [];
  for (let i = 0; i < 12; i++) sessions.push(queueTeam(manager, `p${i}`, `PLAYER${i}`));
  assert.equal(manager.teamQueue.size, 12);
  assert.equal(manager.queueStage, 'fast');

  const room = manager.startTeamMatchFromQueue();
  assert.ok(room);
  assert.equal(room.humans.size, 10);
  assert.equal(room.bots.size, 0);
  assert.equal(room.roster().length, 10);
  assert.equal([...room.humans.values()].filter((p) => p.team === 0).length, 5);
  assert.equal([...room.humans.values()].filter((p) => p.team === 1).length, 5);
  assert.equal(manager.teamQueue.size, 2, 'the remaining two players stay queued');
  assert.equal(manager.queueStage, 'slow');
  assert.equal(manager.queueInfo().remainingMs, manager.queueSlowMs);
  for (let i = 0; i < 10; i++) assert.equal(sessions[i].room, room);
  for (let i = 10; i < 12; i++) {
    assert.equal(sessions[i].room, null);
    assert.equal(sessions[i].last('queue').count, 2);
  }

  // Leaving a live match frees a side and a bot takes the slot; queued players
  // are not silently injected into an already-running match.
  manager.handle(sessions[0], { t: 'leave' });
  assert.equal(room.humans.size, 9);
  assert.equal(room.bots.size, 1);
  assert.equal(manager.teamQueue.size, 2);

  const late = queueTeam(manager, 'late', 'LATE');
  assert.equal(late.room, null);
  assert.equal(manager.teamQueue.size, 3);
  assert.equal(late.last('queue').count, 3);
});

test('modes: online duel waits for a second human, starts on 1v1 rules and returns to waiting if someone leaves', () => {
  const manager = makeManager(17);
  const a = play(manager, 'duel', 'd1', 'SOLO');
  const room = a.room;
  assert.equal(room.mode, 'duel');
  const joinedA = a.last('joined');
  assert.equal(joinedA.room.phase, 'waiting');
  assert.equal(joinedA.roster.length, 1);
  assert.equal(room.phase, 'waiting');
  assert.equal(room.bots.size, 0);
  tickRoom(manager, room, 3);
  assert.equal(room.phase, 'waiting', 'clock must not run while waiting for an opponent');
  assert.equal(room.elapsed, 0);
  assert.equal(room.timeLeft, MODES.duel.duration);
  assert.equal(room.humans.size, 1);

  const b = play(manager, 'duel', 'd2', 'RIVAL');
  assert.equal(b.room, room);
  assert.equal(room.phase, 'playing');
  assert.equal(room.humans.size, 2);
  assert.equal(room.bots.size, 0);
  assert.ok(a.last('start'), 'the waiting player should receive the match start event');
  assert.ok(b.last('start'), 'the joining player should also receive start');
  assert.equal(b.last('joined').room.phase, 'waiting', 'joined info is sent before the delayed match start');
  assert.equal(room.rules.targetKills, 10);
  assert.equal(room.rules.duration, 240);

  // A third human cannot enter a full duel room.
  const c = play(manager, 'duel', 'd3', 'THIRD');
  assert.equal(c.room, null);
  assert.equal(c.last('error').code, 'ROOM_FULL');

  // A real 1v1 kill ends the match for the top player, not a team.
  const pa = a.player;
  const pb = b.player;
  pa.spawnProtect = 0;
  pb.spawnProtect = 0;
  pa.kills = MODES.duel.targetKills - 1;
  room.applyDamage(pb, 9999, pa, false);
  assert.equal(room.phase, 'ended');
  const over = a.last('over');
  assert.equal(over.mode, 'duel');
  assert.equal(over.reason, 'score');
  assert.equal(over.winnerId, 'd1');
  assert.equal(over.winnerTeam, null);
  assert.equal(over.standings.length, 2);
  assert.equal(over.standings[0].id, 'd1');

  // If the opponent leaves during the intermission, the survivor goes back to waiting.
  manager.handle(b, { t: 'leave' });
  assert.equal(room.phase, 'waiting');
  assert.equal(room.humans.size, 1);
  assert.ok(a.last('wait'));
  assert.equal(pa.kills, 0, 'waiting state resets the old duel');
  assert.equal(pa.alive, true);
  assert.equal(pa.shield, SHIELD.max);
  // A new opponent starts a fresh duel.
  const d = play(manager, 'duel', 'd4', 'NEWCOMER');
  assert.equal(d.room, room);
  assert.equal(room.phase, 'playing');
  assert.equal(room.humans.size, 2);
  assert.ok(a.last('start'));
  assert.equal(room.elapsed < 0.05, true);
});

// ---------------------------------------------------------------------------
// Combat, shield, weapons
// ---------------------------------------------------------------------------

test('weapon: firing damages through shield, respects spawn protection, kills and ends the match', () => {
  const manager = makeManager(5);
  const { a, b, room } = enterDuel(manager);
  const pa = a.player;
  const pb = b.player;
  placePlayer(room, pa, 0, 27.4, 0, -0.06);
  placePlayer(room, pb, 0, 20);
  pa.spawnProtect = 0;
  pb.spawnProtect = 1.0;

  const firedProtected = room.processFire(pa, true, 1, 0);
  assert.equal(firedProtected, true);
  assert.equal(pb.hp, 100, 'protected target should not take damage');
  assert.equal(pb.shield, SHIELD.max);
  assert.equal(a.last('shot').hit, null);

  pb.spawnProtect = 0;
  pb.hp = 100;
  pb.shield = SHIELD.max;
  let shots = 0;
  while (pb.alive && shots < 24) {
    pa.fireCooldown = 0;
    pa.reloadTimer = 0;
    pa.ammo = WEAPON.magSize;
    room.processFire(pa, true, 1, 0);
    shots++;
  }
  assert.equal(pb.alive, false);
  assert.equal(pb.deaths, 1);
  assert.equal(pa.kills, 1);
  // 75 shield + 100 health vs 14-damage rifle body shots: 13 body hits to kill.
  assert.equal(shots, 13);
  const kill = a.last('kill');
  assert.equal(kill.killer, 'a');
  assert.equal(kill.victim, 'b');
  assert.equal(kill.w, 0);
  const hurt = b.last('hurt');
  assert.ok(hurt && hurt.shield === 0);
  assert.equal(room.phase, 'playing');

  // Match point: the next elimination ends the duel.
  room.respawnPlayer(pb);
  placePlayer(room, pb, 0, 20);
  pa.kills = MODES.duel.targetKills - 1;
  pa.fireCooldown = 0;
  pa.reloadTimer = 0;
  pa.ammo = 10;
  pb.hp = 10;
  pb.shield = 0;
  pb.spawnProtect = 0;
  room.processFire(pa, true, 1, 0);
  assert.equal(room.phase, 'ended');
  const over = a.last('over');
  assert.equal(over.reason, 'score');
  assert.equal(over.winnerId, 'a');
  assert.equal(over.standings[0].kills, MODES.duel.targetKills);
  assert.equal(over.standings[0].accuracy > 0, true);

  // Inputs are ignored during intermission.
  const posBefore = pa.x;
  manager.handle(a, { t: 'input', seq: 99, forward: 1, strafe: 0, yaw: 0, pitch: 0 });
  room.tick();
  assert.equal(pa.x, posBefore);

  // After the restart delay both players are reset, including shield and arsenal.
  room.broadcast = () => {};
  tickRoom(manager, room, MATCH.restartDelay + 0.1);
  assert.equal(room.phase, 'playing');
  assert.equal(pa.kills, 0);
  assert.equal(pb.kills, 0);
  assert.equal(pa.alive, true);
  assert.equal(pa.hp, 100);
  assert.equal(pa.shield, SHIELD.max);
  assert.equal(pa.weaponSaves.length, WEAPONS.length);
  assert.ok(a.last('start'));
});

test('weapon: reloading blocks fire, finishes after the reload time, and empty mags auto-reload', () => {
  const manager = makeManager(9);
  const a = play(manager, 'rumble', 'r1', 'RELOAD');
  const room = a.room;
  const p = a.player;
  p.spawnProtect = 0;
  p.ammo = 2;
  let fires = 0;
  for (let i = 0; i < 80; i++) {
    room.advanceWeapon(p, TICK_DT);
    if (room.processFire(p, true, 1, 0)) fires++;
    if (fires === 2 && p.reloadTimer > 0) break;
  }
  assert.equal(fires, 2);
  assert.equal(p.ammo, 0);
  assert.ok(p.reloadTimer > 0, 'empty mag should trigger automatic reload');
  assert.equal(room.processFire(p, true, 1, 0), false, 'cannot fire while reloading');
  assert.equal(room.processFire(p, true, 1, 0), false);
  for (let i = 0; i < Math.ceil(WEAPON.reloadTime / TICK_DT) + 2; i++) room.advanceWeapon(p, TICK_DT);
  assert.equal(p.reloadTimer, 0);
  assert.equal(p.ammo, WEAPON.magSize);
  // Inactive weapons remain full and untouched.
  assert.equal(p.weaponSaves[1].ammo, WEAPONS[1].magSize);
  assert.equal(p.weaponSaves[2].ammo, WEAPONS[2].magSize);
  assert.equal(p.weaponSaves[3].ammo, WEAPONS[3].magSize);
});

test('shield: absorbs damage first, recharges after 4.5s, health does not regenerate', () => {
  const manager = makeManager(31);
  const { a, b, room } = enterDuel(manager, 'sh-a', 'SHOOTER', 'sh-b', 'TARGET');
  const pa = a.player;
  const pb = b.player;
  placePlayer(room, pa, 0, 27.4, 0, -0.06);
  placePlayer(room, pb, 0, 20);
  pa.fireCooldown = 0;
  room.processFire(pa, true, 1, 0);
  assert.equal(pb.shield, SHIELD.max - WEAPONS[0].damage, 'shield should absorb the rifle hit before health');
  assert.equal(pb.hp, 100);

  pb.shield = 10;
  pb.hp = 70;
  room.applyDamage(pb, 25, pa, false);
  assert.equal(pb.shield, 0);
  assert.equal(pb.hp, 55);
  room.broadcast = () => {};
  tickRoom(manager, room, 4.0);
  assert.equal(pb.shield, 0, 'shield must not recharge during the 4.5s delay');
  tickRoom(manager, room, 1.0);
  assert.ok(pb.shield > 10 && pb.shield < 15, `shield should recharge at 24/s, got ${pb.shield}`);
  tickRoom(manager, room, 3.0);
  assert.equal(pb.shield, SHIELD.max);
  assert.equal(pb.hp, 55, 'health should not regenerate on its own');
  assert.ok(pb.lastDamageAt < room.elapsed);
});

test('weapons: four distinct guns, independent magazines, equip lock, shotgun pellets', () => {
  assert.equal(WEAPONS.length, 4);
  assert.equal(new Set(WEAPONS.map((w) => w.id)).size, 4);
  assert.ok(WEAPONS[1].fireInterval < WEAPONS[0].fireInterval, 'SMG should fire faster than the rifle');
  assert.ok(WEAPONS[2].damage > WEAPONS[0].damage, 'marksman rifle should hit harder per bullet');
  assert.equal(WEAPONS[2].damage, 100, 'LR-8 body damage should be 100');
  assert.equal(WEAPONS[2].fireInterval, 1.2, 'LR-8 should use a long 1.2s bolt-action interval between shots');
  assert.equal(WEAPONS[2].minDamageScale, 1, 'LR-8 body damage should stay 100 at long range');
  assert.ok(WEAPONS[3].pellets > 1, 'shotgun should fire multiple pellets');
  assert.ok(
    WEAPONS[0].damage * 12 < 100 + SHIELD.max && WEAPONS[0].damage * 13 >= 100 + SHIELD.max,
    'the TTK should require 13 rifle body hits',
  );

  const manager = makeManager(41);
  const { a, b, room } = enterDuel(manager, 'w-a', 'ACE', 'w-b', 'BEE');
  const pa = a.player;
  const pb = b.player;
  placePlayer(room, pa, 0, 27.4, 0, -0.06);
  placePlayer(room, pb, 0, 20);

  pa.fireCooldown = 0;
  room.processFire(pa, true, 1, 0);
  pa.fireCooldown = 0;
  room.processFire(pa, true, 1, 0);
  assert.equal(pa.ammo, WEAPONS[0].magSize - 2);
  assert.equal(a.last('shot').w, 0);

  assert.equal(room.switchWeapon(pa, 1), true);
  assert.equal(pa.active, 1);
  assert.equal(pa.ammo, WEAPONS[1].magSize);
  assert.equal(pa.fireCooldown, 0.22);
  assert.equal(room.processFire(pa, true, 1, 0), false, 'cannot fire during equip lock');
  pa.fireCooldown = 0;
  room.processFire(pa, true, 1, 0);
  assert.equal(pa.ammo, WEAPONS[1].magSize - 1);
  assert.equal(a.last('shot').w, 1);
  // A snapshot reports active + saved slots for the HUD.
  room.broadcastSnapshot();
  const snapMe = a.last('s').me;
  assert.equal(snapMe.weapon, 1);
  assert.equal(snapMe.weapons[0].ammo, WEAPONS[0].magSize - 2);
  assert.equal(snapMe.weapons[1].ammo, WEAPONS[1].magSize - 1);

  assert.equal(room.switchWeapon(pa, 0), true);
  assert.equal(pa.ammo, WEAPONS[0].magSize - 2);

  // Reloading is tied to the active weapon; switching cancels its reload timer.
  pa.fireCooldown = 0;
  pa.ammo = 5;
  room.startReload(pa);
  assert.ok(pa.reloadTimer > 0);
  room.switchWeapon(pa, 2);
  assert.equal(pa.reloadTimer, 0, 'switching cancels reload');
  assert.equal(pa.weaponSaves[0].ammo, 5, 'old ammo is preserved');

  // Shotgun at 4 m with zero spread: all 8 pellets should land on the body.
  pb.z = 23.4;
  pb.shield = SHIELD.max;
  pb.hp = 100;
  pb.vx = pb.vz = 0;
  pb.history = [{ time: room.elapsed, x: 0, y: 0, z: 23.4, c: 0, sl: 0 }];
  assert.equal(room.switchWeapon(pa, 3), true);
  pa.fireCooldown = 0;
  pa.yaw = 0;
  pa.pitch = Math.atan2(1.12 - (pa.y + PLAYER.eyeHeight), 4.0);
  room.processFire(pa, true, 1, 0);
  const sg = a.last('shot');
  assert.equal(sg.w, 3);
  assert.equal(sg.paths.length, WEAPONS[3].pellets);
  assert.equal(sg.hit, 'w-b');
  assert.equal(pb.hp, 100, 'first shotgun blast at 4m should be fully absorbed by shield');
  assert.ok(pb.shield <= 5, `8x9 close-range pellets should shred the 75 shield, left ${pb.shield}`);
});

test('sniper: LR-8 body hit deals 100 damage, breaks a full shield, and kills only once the target is unshielded', () => {
  const manager = makeManager(47);
  const { a, b, room } = enterDuel(manager, 'lr-a', 'ACE', 'lr-b', 'BEE');
  const pa = a.player;
  const pb = b.player;
  placePlayer(room, pa, 0, 27.4);
  placePlayer(room, pb, 0, 20);
  pa.yaw = 0;
  pa.pitch = Math.atan2(1.12 - (pa.y + PLAYER.eyeHeight), 7.4);
  assert.equal(room.switchWeapon(pa, 2), true);
  pa.fireCooldown = 0;
  pa.reloadTimer = 0;
  pa.ammo = WEAPONS[2].magSize;

  assert.equal(room.processFire(pa, true, 1, 0), true);
  assert.equal(pb.alive, true, '100 damage should not kill through a full 75-point shield');
  assert.equal(pb.shield, 0);
  assert.equal(pb.hp, 75, 'the full shield absorbs 75 of the 100 damage, leaving 25 health damage');
  const firstShot = a.last('shot');
  assert.equal(firstShot.w, 2);
  assert.equal(firstShot.hs, 0, 'the hit must be a body shot, not a headshot');
  assert.equal(pa.fireCooldown, WEAPONS[2].fireInterval, 'LR-8 must enforce its full firing interval after a shot');
  assert.equal(pa.boltTimer, WEAPONS[2].fireInterval, 'LR-8 must start a full bolt-action cycle after a shot');
  assert.equal(room.processFire(pa, true, 1, 0), false, 'LR-8 must not fire again during the longer interval');

  // Switching away and back must not bypass the bolt cycle.
  assert.equal(room.switchWeapon(pa, 0), true);
  assert.equal(room.switchWeapon(pa, 2), true);
  assert.equal(room.processFire(pa, true, 1, 0), false, 'the bolt cycle persists across weapon switches');
  room.advanceWeapon(pa, WEAPONS[2].fireInterval + 0.01);
  assert.equal(pa.boltTimer, 0);
  assert.equal(pa.fireCooldown, 0);

  // Once the bolt is cycled, the next body hit lands on 75 health with no
  // shield left and is lethal.
  pa.reloadTimer = 0;
  assert.equal(room.processFire(pa, true, 1, 0), true);
  assert.equal(pb.alive, false, 'an unshielded 75-health target should die to the next 100-damage body hit');
  assert.equal(pb.deaths, 1);
  const kill = a.last('kill');
  assert.equal(kill.w, 2);
  assert.equal(kill.hs, 0);
});

test('gunsmith: weapon attachments change handling stats and invalid selections fall back to defaults', () => {
  const defaultWeapons = buildLoadoutWeapons(null);
  assert.equal(defaultWeapons[2].damage, 100);
  assert.equal(defaultWeapons[2].magSize, 10);
  assert.equal(defaultWeapons[2].boltAction, true);
  assert.deepEqual(DEFAULT_LOADOUT.lr8, { muzzle: 'none', optic: 'none', grip: 'none', mag: 'none' });

  const custom = buildLoadoutWeapons({
    lr8: { muzzle: 'muzzleBrake', optic: 'precise', grip: 'vertical', mag: 'extended' },
    vk7: { muzzle: 'not-a-real-option', optic: 'precise', grip: 'vertical', mag: 'extended' },
  });
  const lr8 = custom[2];
  assert.equal(lr8.magSize, 14, 'extended magazine should add 35% capacity (10 -> 14)');
  assert.equal(lr8.damage, 100, 'attachments must not change the LR-8 base damage');
  assert.ok(lr8.reloadTime > WEAPONS[2].reloadTime, 'extended magazine should slow reloads');
  assert.ok(lr8.recoilPitch < WEAPONS[2].recoilPitch, 'muzzle brake should reduce recoil');
  assert.ok(lr8.adsFov < WEAPONS[2].adsFov, 'precision optic should increase zoom');
  assert.ok(lr8.adsSpreadMul < WEAPONS[2].adsSpreadMul, 'precision optic + vertical grip should tighten ADS spread');
  assert.ok(lr8.spread < WEAPONS[2].spread, 'vertical grip should reduce hip spread');
  assert.ok(lr8.adsSpeedMul < 1, 'precision optic should slow the ADS transition');
  assert.equal(lr8.attachmentSelection.optic, 'precise');

  const vk7 = custom[0];
  assert.equal(vk7.attachmentSelection.muzzle, 'none', 'an unavailable attachment id falls back to none');
  assert.equal(vk7.attachmentSelection.optic, 'precise');
  assert.equal(vk7.magSize, Math.round(WEAPONS[0].magSize * 1.35));

  const normalized = normalizeLoadout({ lr8: { optic: 'precise', grip: 'hack', irrelevant: 'x' } });
  assert.equal(normalized.lr8.optic, 'precise');
  assert.equal(normalized.lr8.grip, 'none');
  assert.equal('irrelevant' in normalized.lr8, false);
});

test('gunsmith: the server creates players with their loadout weapons and restores those magazines on respawn', () => {
  const manager = makeManager(51);
  const a = makeSession('load-a', 'ACE');
  a.loadout = { vk7: { mag: 'fast' }, lr8: { mag: 'extended' } };
  const b = makeSession('load-b', 'BEE');
  manager.handle(a, { t: 'play', mode: 'duel', name: 'ACE' });
  manager.handle(b, { t: 'play', mode: 'duel', name: 'BEE' });
  const room = a.room;
  const pa = a.player;
  assert.ok(room);
  assert.equal(pa.weapons[0].magSize, Math.round(WEAPONS[0].magSize * 0.85));
  assert.equal(pa.weapons[2].magSize, 14);
  assert.equal(pa.ammo, pa.weapons[0].magSize);
  assert.equal(room.switchWeapon(pa, 2), true);
  assert.equal(pa.ammo, 14);
  pa.ammo = 2;
  room.respawnPlayer(pa);
  assert.equal(pa.active, 0);
  assert.equal(pa.ammo, pa.weapons[0].magSize, 'respawn refills the loadout-modified VK-7 magazine');
  assert.equal(room.switchWeapon(pa, 2), true);
  assert.equal(pa.ammo, 14, 'respawn refills the extended LR-8 magazine');
});

test('lean: Q/E offset moves hitboxes and is carried through input and snapshots', () => {
  const p = freshPlayer();
  for (let i = 0; i < 20; i++) {
    stepPlayer(p, { forward: 0, strafe: 0, yaw: 0, pitch: 0, jump: false, sprint: false, lean: 1 }, TICK_DT);
  }
  assert.ok(p.lean > 0.95 && p.lean <= 1, `expected full right lean, got ${p.lean}`);

  const target = { x: 0, y: 0, z: 10, yaw: 0, lean: 1, alive: true, crouch: false, sliding: false };
  assert.ok(raycastPlayer(0.6, 1.1, 0, 0, 0, 1, target, 50), 'leaning target hitbox should shift sideways with yaw');
  assert.equal(
    raycastPlayer(0.6, 1.1, 0, 0, 0, 1, { ...target, lean: 0 }, 50),
    null,
    'the non-leaning target should not be hit at that x',
  );

  const manager = makeManager(53);
  const { a, room } = enterDuel(manager, 'lean-a', 'ACE', 'lean-b', 'BEE');
  a.player.spawnProtect = 0;
  manager.handle(a, {
    t: 'input', seq: 1, forward: 0, strafe: 0, yaw: 0, pitch: 0, jump: false, sprint: false, crouch: false, ads: false, lean: 1, fire: false, rtt: 0,
  });
  room.tick();
  assert.ok(a.player.lean > 0, 'server should apply a lean from an input command');
  room.broadcastSnapshot();
  const snap = a.last('s').players.find((entry) => entry.id === 'lean-a');
  assert.ok(snap.ln > 0, 'snapshots should include lean for remote rendering');
});

test('bolt ack: only accepted human shots advance shotSeq, so the client can gate the next prediction', () => {
  const manager = makeManager(61);
  const { a, room } = enterDuel(manager, 'ack-a', 'ACE', 'ack-b', 'BEE');
  const pa = a.player;
  placePlayer(room, pa, 0, 27.4, 0, 1.4); // aim at the sky so no target is hit
  assert.equal(room.switchWeapon(pa, 2), true);
  pa.fireCooldown = 0;
  pa.reloadTimer = 0;
  pa.boltTimer = 0;
  pa.ammo = 10;
  for (const c of room.allPlayers()) if (c !== pa) placePlayer(room, c, 0, -27.4, Math.PI, 0);

  const fire = (seq) => {
    manager.handleInput(a, { seq, yaw: pa.yaw, pitch: pa.pitch, fire: true, rtt: 0 });
    room.tick();
  };

  fire(7);
  assert.equal(pa.shots, 1);
  assert.equal(pa.lastShotSeq, 7, 'accepted shot acknowledges the input that carried it');
  assert.equal(room.makeSnapshot(pa).me.shotSeq, 7, 'snapshot exposes the acknowledgement to the owner');

  fire(8);
  assert.equal(pa.shots, 1, 'a rejected bolt shot during the cycle must not change shots');
  assert.equal(pa.lastShotSeq, 7, 'a rejected input must not acknowledge itself as a shot');
  assert.ok(pa.boltTimer > 0);

  tickRoom(manager, room, 1.25);
  fire(9);
  assert.equal(pa.shots, 2);
  assert.equal(pa.lastShotSeq, 9);
  assert.equal(room.makeSnapshot(pa).me.shotSeq, 9);
});

test('lag compensation: a human shot hits where a strafing target was 130 ms ago', () => {
  const manager = makeManager(23);
  const { a, b, room } = enterDuel(manager, 'lag-a', 'SHOOTER', 'lag-b', 'RUNNER');
  const pa = a.player;
  const pb = b.player;
  assert.equal(pa.rtt, 0);
  placePlayer(room, pa, 0, 27.4);
  placePlayer(room, pb, 0, 20);
  pb.ammo = 5;
  for (let i = 0; i < 22; i++) {
    room.elapsed += TICK_DT;
    pb.x += 6 * TICK_DT;
    room.recordHistory();
  }
  const rewindAt = room.elapsed - 0.13;
  const past = room.sampleHistory(pb, rewindAt);
  const current = pb.x;
  assert.ok(current - past.x > 0.7, 'runner should move more than a body width in 130 ms');
  const dx = past.x - pa.x;
  const dz = past.z - pa.z;
  pa.yaw = Math.atan2(-dx, -dz);
  const eye = pa.y + PLAYER.eyeHeight;
  const dist = Math.hypot(dx, dz);
  pa.pitch = Math.atan2(1.12 - eye, dist);
  pa.fireCooldown = 0;
  pa.reloadTimer = 0;
  pa.ammo = WEAPON.magSize;
  room.processFire(pa, true, 1, 0);
  assert.ok(pb.shield < SHIELD.max, `lag-compensated shot should deplete shield; shield is ${pb.shield}`);
  assert.equal(a.last('shot').hit, 'lag-b');
  assert.equal(pb.deaths, 0);
});

test('match: time expiry ends the round, picks a leader and auto-restarts', () => {
  const manager = makeManager(17);
  const { a, b, room } = enterDuel(manager, 'time-a', 'WAITER', 'time-b', 'OTHER');
  room.elapsed = MODES.duel.duration - TICK_DT * 0.2;
  room.tick();
  assert.equal(room.phase, 'ended');
  const over = a.last('over');
  assert.ok(over);
  assert.equal(over.reason, 'time');
  assert.equal(over.standings.length, 2);
  assert.equal(over.winnerId, 'time-a', 'tie falls back to stable standings order');
  assert.equal(room.timeLeft, 0);
  room.broadcast = () => {};
  tickRoom(manager, room, MATCH.restartDelay + 0.05);
  assert.equal(room.phase, 'playing');
  assert.ok(room.elapsed < 0.1);
  assert.ok(room.timeLeft > MODES.duel.duration - 0.1);
  assert.ok(a.last('start'));
  assert.equal(b.room, room);
});

test('utilities: angles wrap and names are sanitised', () => {
  assert.ok(Math.abs(wrapAngle(Math.PI * 3) - Math.PI) < 1e-9 || Math.abs(wrapAngle(Math.PI * 3) + Math.PI) < 1e-9);
  assert.ok(wrapAngle(-Math.PI * 2 - 0.1) < 0);
  assert.equal(clamp(5, -1, 1), 1);
  assert.equal(sanitizeName('  <b>  狙击手  </b>  '), 'b 狙击手 /b');
  assert.ok([...sanitizeName('ABCDEFGHIJKLMNOPQRST')].length === 12);
  assert.ok([...sanitizeName('   ')].length > 0);
  assert.ok(BOT.damageScale < 1);
});
