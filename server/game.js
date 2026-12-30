// Authoritative room and match simulation. This module is transport-agnostic:
// sessions only need `{ id, name, send(message), room, player }`. The WebSocket
// layer lives in server/app.js, and tests can drive the manager directly.

import {
  TICK_DT,
  SNAPSHOT_EVERY,
  PLAYER,
  WEAPONS,
  SHIELD,
  BOT,
  MATCH,
  MODES,
  TEAM_QUEUE,
  PALETTES,
  ARENA,
  getMap,
  randomMapId,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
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
import crypto from 'node:crypto';

const TAU = Math.PI * 2;
const r3 = (n) => Math.round(n * 1000) / 1000;
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function weaponFalloff(w, dist) {
  if (dist <= w.falloffStart) return 1;
  if (dist >= w.falloffEnd) return w.minDamageScale;
  return 1 + (w.minDamageScale - 1) * ((dist - w.falloffStart) / (w.falloffEnd - w.falloffStart));
}

/** Deterministic human spread before the per-pellet random cone is applied. */
export function humanShotSpread(p, w) {
  let spread = w.spread + (p.onGround ? 0 : 0.0035) + (p.sliding ? 0.004 : 0);
  if (p.ads) spread *= w.adsSpreadMul;
  return spread;
}

// ---------------------------------------------------------------------------
// Navigation grid used by bots.
// ---------------------------------------------------------------------------

function buildNav(map) {
  const cell = 1;
  const min = -31;
  const n = 62;
  const open = new Uint8Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const x = min + (ix + 0.5) * cell;
      const z = min + (iz + 0.5) * cell;
      open[iz * n + ix] = !isBlockedAt(x, z, PLAYER.radius + 0.16, map) ? 1 : 0;
    }
  }
  return { cell, min, n, open };
}

// Navigation grids are cached per map; the legacy default-map exports below
// keep older callers and tests working while rooms use their own grid.
const NAV_CACHE = new Map();
function getNav(map) {
  let nav = NAV_CACHE.get(map.id);
  if (!nav) {
    nav = buildNav(map);
    NAV_CACHE.set(map.id, nav);
  }
  return nav;
}

export const NAV = getNav(ARENA);

function cellCenter(nav, ix, iz) {
  return {
    x: nav.min + (ix + 0.5) * nav.cell,
    z: nav.min + (iz + 0.5) * nav.cell,
  };
}

function cellToWorldIndex(nav, x, z) {
  return clamp(Math.floor((x - nav.min) / nav.cell), 0, nav.n - 1);
}

function nearestOpenCell(nav, ix, iz) {
  if (nav.open[iz * nav.n + ix]) return { ix, iz };
  for (let r = 1; r <= 6; r++) {
    let best = null;
    let bestD = Infinity;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = ix + dx;
        const nz = iz + dz;
        if (nx < 0 || nz < 0 || nx >= nav.n || nz >= nav.n) continue;
        if (!nav.open[nz * nav.n + nx]) continue;
        const d = dx * dx + dz * dz;
        if (d < bestD) {
          bestD = d;
          best = { ix: nx, iz: nz };
        }
      }
    }
    if (best) return best;
  }
  return { ix, iz };
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  push(node) {
    const a = this.items;
    a.push(node);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    if (a.length === 0) return null;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

/**
 * A* over the 62x62 navigation grid. The returned path has world-space
 * waypoints and is string-pulled so bots move in natural straight lines.
 */
export function findPath(startX, startZ, goalX, goalZ, map = ARENA) {
  const nav = getNav(map);
  let s = nearestOpenCell(nav, cellToWorldIndex(nav, startX, startZ), cellToWorldIndex(nav, startZ, startZ));
  let g = nearestOpenCell(nav, cellToWorldIndex(nav, goalX, goalZ), cellToWorldIndex(nav, goalZ, goalZ));
  const n = nav.n;
  const si = s.iz * n + s.ix;
  const gi = g.iz * n + g.ix;
  if (si === gi) return [{ x: goalX, z: goalZ }];

  const gScore = new Float32Array(n * n).fill(Infinity);
  const came = new Int32Array(n * n).fill(-1);
  const closed = new Uint8Array(n * n);
  const heap = new MinHeap();
  const h = (idx) => {
    const x = idx % n;
    const z = (idx / n) | 0;
    const dx = Math.abs(x - g.ix);
    const dz = Math.abs(z - g.iz);
    return Math.max(dx, dz) + 0.4142 * Math.min(dx, dz);
  };
  gScore[si] = 0;
  heap.push({ idx: si, f: h(si) });

  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, 1.4142],
    [1, -1, 1.4142],
    [-1, 1, 1.4142],
    [-1, -1, 1.4142],
  ];
  let found = false;
  while (heap.size) {
    const cur = heap.pop();
    if (closed[cur.idx]) continue;
    if (cur.idx === gi) {
      found = true;
      break;
    }
    closed[cur.idx] = 1;
    const cx = cur.idx % n;
    const cz = (cur.idx / n) | 0;
    for (const [dx, dz, cost] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const ni = nz * n + nx;
      if (closed[ni] || !nav.open[ni]) continue;
      // No cutting diagonally through corners of blocked cells.
      if (dx !== 0 && dz !== 0) {
        if (!nav.open[cz * n + nx] || !nav.open[nz * n + cx]) continue;
      }
      const ng = gScore[cur.idx] + cost;
      if (ng < gScore[ni]) {
        gScore[ni] = ng;
        came[ni] = cur.idx;
        heap.push({ idx: ni, f: ng + h(ni) });
      }
    }
  }
  if (!found) return [];

  const cells = [];
  for (let idx = gi; idx !== -1; idx = came[idx]) {
    cells.push(idx);
    if (idx === si) break;
  }
  cells.reverse();
  const raw = cells.map((idx) => cellCenter(nav, idx % n, (idx / n) | 0));

  // String pulling.
  const out = [];
  let anchor = { x: startX, z: startZ };
  let i = 1;
  while (i < raw.length) {
    let furthest = i;
    for (let j = raw.length - 1; j > i; j--) {
      if (clearWalkPath(anchor.x, anchor.z, raw[j].x, raw[j].z, PLAYER.radius + 0.16, map)) {
        furthest = j;
        break;
      }
    }
    out.push(raw[furthest]);
    anchor = raw[furthest];
    i = furthest + 1;
  }
  return out;
}

function buildAiGoals(map) {
  const goals = [];
  const push = (x, z) => {
    if (!isBlockedAt(x, z, PLAYER.radius + 0.2, map) && Math.abs(x) < 30.4 && Math.abs(z) < 30.4) {
      goals.push({ x, z });
    }
  };
  for (const s of map.spawns) push(s.x, s.z);
  for (const p of [
    [9.5, 9.5], [-9.5, 9.5], [-9.5, -9.5], [9.5, -9.5],
    [20.5, 2], [-2, 20.5], [-20.5, -2], [2, -20.5],
    [20.5, 19], [-19, 20.5], [-20.5, -19], [19, -20.5],
    [19, 4.5], [-4.5, 19], [-19, -4.5], [4.5, -19],
    [0, 23], [-23, 0], [0, -23], [23, 0],
  ]) {
    push(p[0], p[1]);
  }
  return goals;
}

const AI_GOALS_CACHE = new Map();
function getAiGoals(map) {
  let goals = AI_GOALS_CACHE.get(map.id);
  if (!goals) {
    goals = buildAiGoals(map);
    AI_GOALS_CACHE.set(map.id, goals);
  }
  return goals;
}

export const AI_GOALS = getAiGoals(ARENA);

// ---------------------------------------------------------------------------
// Player and room models.
// ---------------------------------------------------------------------------

class Combatant {
  constructor({ id, name, isBot = false, session = null, palette = 0, team = -1, loadout = null }) {
    this.id = id;
    this.name = name;
    this.isBot = isBot;
    this.session = session;
    this.palette = palette;
    this.team = team;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.onGround = true;
    this.yaw = 0;
    this.pitch = 0;
    this.hp = 100;
    this.shield = SHIELD.max;
    this.lastDamageAt = -99;
    this.alive = true;
    this.loadout = normalizeLoadout(loadout);
    this.weapons = buildLoadoutWeapons(this.loadout);
    this.kills = 0;
    this.deaths = 0;
    this.ammo = this.weapons[0].magSize;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.boltTimer = 0;
    this.active = 0;
    this.botWeapon = 0;
    this.triggerHeld = false;
    this.weaponSaves = this.weapons.map((w) => ({ ammo: w.magSize }));
    this.crouch = false;
    this.sliding = false;
    this.slideTimer = 0;
    this.slideCooldown = 0;
    this.slideDirX = 0;
    this.slideDirZ = 0;
    this.wallTouch = false;
    this.wallNx = 0;
    this.wallNz = 0;
    this.wallJumpCooldown = 0;
    this.ads = false;
    this.lean = 0;
    this.spawnProtect = 0;
    this.respawnTimer = 0;
    this.queue = [];
    this.lastSeq = 0;
    this.lastAck = 0;
    this.wantReload = false;
    this.shots = 0;
    // Sequence number of the last human input whose shot the server accepted.
    // The client uses this acknowledgement to avoid predicting a second
    // bolt-action shot while the first input is still unconfirmed.
    this.lastShotSeq = 0;
    this.hits = 0;
    this.rtt = 0;
    this.history = [];
    this.ai = null;
    this.joinedAt = 0;
  }

  resetMatch() {
    this.kills = 0;
    this.deaths = 0;
    this.shots = 0;
    this.lastShotSeq = 0;
    this.hits = 0;
    this.hp = 100;
    this.shield = SHIELD.max;
    this.lastDamageAt = -99;
    this.alive = true;
    this.respawnTimer = 0;
    this.queue.length = 0;
    this.wantReload = false;
  }

  spawnAt(spawn) {
    this.x = spawn.x;
    this.y = 0;
    this.z = spawn.z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.onGround = true;
    this.yaw = spawn.yaw;
    this.pitch = 0;
    this.hp = 100;
    this.shield = SHIELD.max;
    this.lastDamageAt = -99;
    this.alive = true;
    // Every spawn starts with a full arsenal; the active slot is reset so the
    // rifle (or a bot's assigned weapon) is equipped first.
    this.weaponSaves = this.weapons.map((w) => ({ ammo: w.magSize }));
    this.active = this.isBot ? (this.botWeapon | 0) : 0;
    this.ammo = this.weapons[this.active].magSize;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.boltTimer = 0;
    this.triggerHeld = false;
    this.spawnProtect = MATCH.spawnProtection;
    this.respawnTimer = 0;
    this.queue.length = 0;
    this.wantReload = false;
    this.crouch = false;
    this.ads = false;
    this.sliding = false;
    this.slideTimer = 0;
    this.slideCooldown = 0;
    this.slideDirX = 0;
    this.slideDirZ = 0;
    this.wallTouch = false;
    this.wallNx = 0;
    this.wallNz = 0;
    this.wallJumpCooldown = 0;
    this.lean = 0;
  }

  snapshot() {
    return {
      id: this.id,
      x: r3(this.x),
      y: r3(this.y),
      z: r3(this.z),
      yaw: r3(this.yaw),
      pitch: r3(this.pitch),
      hp: this.hp,
      sh: r3(this.shield),
      alive: this.alive ? 1 : 0,
      k: this.kills,
      d: this.deaths,
      prot: this.spawnProtect > 0 ? 1 : 0,
      w: this.active,
      c: this.crouch ? 1 : 0,
      sl: this.sliding ? 1 : 0,
      a: this.ads ? 1 : 0,
      ln: r3(this.lean),
      tm: this.team,
    };
  }
}

export class Room {
  constructor(manager, { code, mode, privateRoom = false }) {
    this.manager = manager;
    this.code = code;
    this.mode = mode;
    // Every map pick happens inside startMatch, so each round (including a
    // rematch) rolls a fresh map. The initial waiting-room preview uses ARENA.
    this.map = ARENA;
    this.mapId = ARENA.id;
    this.lastMapId = null;
    // Room-code rooms (team / rumble) and friend-duel rooms are private: they
    // never appear in public listings or the legacy matchmaking queue.
    this.privateRoom = !!privateRoom;
    // Friend-duel invitations stay invite-only; their room code is not usable
    // with the normal "join by room code" request.
    this.inviteOnly = false;
    // Player id (== session id) of the host; transferred when the host leaves.
    this.hostId = null;
    this.rules = MODES[mode] || MODES.rumble;
    this.humans = new Map();
    this.bots = new Map();
    // Private team/rumble rooms start in the waiting room until the host
    // presses "开始对战"; public duel waiting and friend duels work as before.
    this.phase = mode === 'duel' || this.privateRoom ? 'waiting' : 'playing';
    this.elapsed = 0;
    this.endedTimer = 0;
    this.tickCount = 0;
    this.endReason = null;
    this.winnerId = null;
    this.winnerTeam = null;
    this.teamKills = [0, 0];
    this.lastOver = null;
    this.rosterDirty = true;
    this.paletteCursor = 0;
    this.botCounter = 0;
    this.botWeaponCursor = 0;
    // Batch matchmaking (5V5) seats ten players at once; bot fill/trim notices
    // from that burst would otherwise flood the in-game feed.
    this.suppressNotices = false;
    this.createdAt = Date.now();
  }

  get timeLeft() {
    return Math.max(0, this.rules.duration - this.elapsed);
  }

  allPlayers() {
    // Generators keep iteration allocation-light on the hot path.
    function* gen(humans, bots) {
      for (const p of humans.values()) yield p;
      for (const p of bots.values()) yield p;
    }
    return gen(this.humans, this.bots);
  }

  getPlayer(id) {
    return this.humans.get(id) || this.bots.get(id) || null;
  }

  info() {
    return {
      code: this.code,
      mode: this.mode,
      private: this.privateRoom,
      friendDuel: this.inviteOnly && this.mode === 'duel',
      hostId: this.hostId,
      modeName: this.rules.name,
      short: this.rules.short,
      teamSize: this.rules.teamSize || 0,
      maxHumans: this.rules.maxHumans,
      phase: this.phase,
      map: this.mapId,
      mapName: this.map.name,
      targetKills: this.rules.targetKills,
      duration: this.rules.duration,
    };
  }

  roster() {
    const out = [];
    for (const p of this.allPlayers()) {
      out.push({ id: p.id, name: p.name, isBot: p.isBot, palette: p.palette, team: p.team });
    }
    return out;
  }

  broadcast(message, exceptId = null) {
    for (const p of this.humans.values()) {
      if (p.id === exceptId) continue;
      if (p.session) p.session.send(message);
    }
  }

  broadcastRoster() {
    this.broadcast({ t: 'roster', room: this.info(), roster: this.roster() });
    this.rosterDirty = false;
  }

  choosePalette() {
    const used = new Set();
    for (const p of this.allPlayers()) used.add(p.palette);
    for (let i = 0; i < PALETTES.length; i++) {
      const idx = (this.paletteCursor + i) % PALETTES.length;
      if (!used.has(idx)) {
        this.paletteCursor = (idx + 1) % PALETTES.length;
        return idx;
      }
    }
    const idx = this.paletteCursor % PALETTES.length;
    this.paletteCursor = (idx + 1) % PALETTES.length;
    return idx;
  }

  pickSpawn(player) {
    let best = null;
    let bestScore = -Infinity;
    const teamMode = this.mode === 'team';
    for (const sp of this.map.spawns) {
      let minAll = 999;
      let minEnemy = 999;
      for (const other of this.allPlayers()) {
        if (other === player || !other.alive) continue;
        const d = Math.hypot(other.x - sp.x, other.z - sp.z);
        if (d < minAll) minAll = d;
        if (other.team !== player.team && d < minEnemy) minEnemy = d;
      }
      // Prefer safe distance, with a little randomness so respawns vary.
      const score =
        (teamMode && minEnemy < 998 ? Math.min(minEnemy, 26) + Math.min(minAll, 18) * 0.15 : Math.min(minAll, 26)) +
        this.manager.random() * 5;
      if (score > bestScore) {
        bestScore = score;
        best = sp;
      }
    }
    return best || this.map.spawns[0];
  }

  respawnPlayer(player) {
    player.spawnAt(this.pickSpawn(player));
    player.history = [{ time: this.elapsed, x: player.x, y: player.y, z: player.z, yaw: player.yaw, lean: 0, c: 0, sl: 0 }];
    if (player.isBot) player.ai = this.newBotAi(player);
  }

  addHuman(session, name) {
    let team = -1;
    if (this.mode === 'team') {
      const counts = [0, 0];
      for (const p of this.humans.values()) counts[p.team]++;
      team = counts[0] <= counts[1] ? 0 : 1;
    }
    const player = new Combatant({
      id: session.id,
      name,
      session,
      palette: team >= 0 ? team : this.choosePalette(),
      team,
      loadout: session.loadout,
    });
    player.joinedAt = Date.now();
    this.humans.set(player.id, player);
    if (!this.hostId) this.hostId = player.id;
    session.room = this;
    session.player = player;
    this.respawnPlayer(player);
    this.rebalanceBots();
    this.rosterDirty = true;
    this.broadcastRoster();
    if (!this.suppressNotices) this.broadcast({ t: 'notice', text: `${player.name} 加入了战斗`, tone: 'join' }, player.id);

    // A player who joins a finished round should immediately see the result.
    if (this.phase === 'ended' && this.lastOver) {
      session.send({ ...this.lastOver, restartIn: Math.max(0.5, Math.ceil(this.endedTimer * 10) / 10) });
    }
    this.sendSnapshot(player);
    this.broadcastSnapshot();
    return player;
  }

  rebalanceBots() {
    if (this.mode === 'duel') return;
    const trimTeam = (filterFn, desired) => {
      const onTeam = [...this.bots.values()].filter(filterFn);
      let extra = onTeam.length - desired;
      if (extra <= 0) return;
      onTeam.sort((a, b) => a.kills - b.kills || a.deaths - b.deaths);
      while (extra-- > 0) {
        const bot = onTeam.shift();
        this.bots.delete(bot.id);
        if (!this.suppressNotices) this.broadcast({ t: 'notice', text: `${bot.name} 退出了战斗`, tone: 'leave' });
      }
    };
    if (this.mode === 'team') {
      for (const team of [0, 1]) {
        const humanCount = [...this.humans.values()].filter((p) => p.team === team).length;
        const desired = Math.max(0, (this.rules.teamSize || 5) - humanCount);
        trimTeam((b) => b.team === team, desired);
        while ([...this.bots.values()].filter((b) => b.team === team).length < desired) {
          if (!this.addBot(team)) break;
        }
      }
    } else if (this.mode === 'rumble') {
      const desired = Math.max(0, (this.rules.fillTotal || 6) - this.humans.size);
      trimTeam(() => true, desired);
      while (this.bots.size < desired) {
        if (!this.addBot(-1)) break;
      }
    }
    this.rosterDirty = true;
    this.broadcastRoster();
  }

  addBot(team = -1) {
    const usedNames = new Set();
    for (const p of this.allPlayers()) usedNames.add(p.name);
    const available = BOT.names.filter((n) => !usedNames.has(n));
    if (available.length === 0) return null;
    const name = available[Math.floor(this.manager.random() * available.length)];
    const id = `bot-${this.code}-${++this.botCounter}`;
    const bot = new Combatant({
      id,
      name,
      isBot: true,
      palette: this.mode === 'team' ? Math.max(0, team) : this.choosePalette(),
      team: this.mode === 'team' ? team : -1,
    });
    bot.botWeapon = this.botWeaponCursor++ % WEAPONS.length;
    bot.joinedAt = Date.now();
    this.bots.set(id, bot);
    this.respawnPlayer(bot);
    return bot;
  }

  removeHuman(player, { silent = false } = {}) {
    if (!this.humans.has(player.id)) return;
    this.humans.delete(player.id);
    if (this.hostId === player.id) {
      this.hostId = this.humans.size > 0 ? this.humans.keys().next().value : null;
    }
    if (player.session) {
      player.session.room = null;
      player.session.player = null;
    }
    if (this.humans.size === 0) {
      this.manager.destroyRoom(this);
      return;
    }
    // A friend-duel invitation room only exists for the two invited friends.
    // If one of them leaves, close the room and return the other to the lobby.
    // Room-code duel rooms stay open for the remaining player (who becomes host).
    if (this.inviteOnly && this.mode === 'duel' && this.humans.size < 2) {
      const remaining = [...this.humans.values()];
      this.humans.clear();
      for (const p of remaining) {
        if (p.session) {
          p.session.room = null;
          p.session.player = null;
          p.session.send({ t: 'closed', reason: 'friend_left', text: `${player.name} 离开了好友单挑房间` });
        }
      }
      this.manager.destroyRoom(this);
      return;
    }
    if (this.mode === 'duel' && this.humans.size < 2 && this.phase !== 'waiting') {
      if (!silent) this.broadcast({ t: 'notice', text: `${player.name} 离开了房间`, tone: 'leave' });
      this.enterWaiting();
      return;
    }
    this.rebalanceBots();
    this.rosterDirty = true;
    this.broadcastRoster();
    if (!silent) {
      this.broadcast({ t: 'notice', text: `${player.name} 离开了房间`, tone: 'leave' });
    }
  }

  // -------------------------------------------------------------------------
  // Weapon handling
  // -------------------------------------------------------------------------

  advanceWeapon(p, dt) {
    if (!p.alive) return;
    const w = p.weapons[p.active];
    if (p.boltTimer > 0) p.boltTimer = Math.max(0, p.boltTimer - dt);
    if (p.fireCooldown > 0) p.fireCooldown = Math.max(0, p.fireCooldown - dt);
    if (p.spawnProtect > 0) p.spawnProtect = Math.max(0, p.spawnProtect - dt);
    if (p.reloadTimer > 0) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) {
        p.reloadTimer = 0;
        p.ammo = w.magSize;
      }
    }
  }

  startReload(p) {
    const w = p.weapons[p.active];
    if (!p.alive || p.reloadTimer > 0 || p.ammo >= w.magSize) return;
    p.reloadTimer = w.reloadTime;
  }

  /** Swap to another carried weapon, keeping each slot's remaining ammo. */
  switchWeapon(p, slot) {
    slot = Number(slot);
    if (!p.alive || this.phase !== 'playing') return false;
    if (!Number.isInteger(slot) || slot < 0 || slot >= p.weapons.length || slot === p.active) return false;
    p.weaponSaves[p.active].ammo = p.ammo;
    p.active = slot;
    p.ammo = p.weaponSaves[slot].ammo;
    p.reloadTimer = 0;
    p.fireCooldown = 0.22; // short equip lock prevents instant burst-stacking
    p.triggerHeld = false;
    p.wantReload = false;
    return true;
  }

  /**
   * Returns a combatant's position at a past server time, linearly
   * interpolating between the 40 Hz history samples.
   */
  sampleHistory(p, time) {
    const h = p.history;
    if (!h || h.length === 0) return p;
    if (time <= h[0].time) return h[0];
    const last = h[h.length - 1];
    if (time >= last.time) return last;
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1];
      const b = h[i];
      if (a.time <= time) {
      const k = clamp((time - a.time) / (b.time - a.time || 1), 0, 1);
        return {
          x: a.x + (b.x - a.x) * k,
          y: a.y + (b.y - a.y) * k,
          z: a.z + (b.z - a.z) * k,
          yaw: wrapAngle((a.yaw ?? p.yaw) + wrapAngle((b.yaw ?? p.yaw) - (a.yaw ?? p.yaw)) * k),
          lean: (a.lean ?? 0) + ((b.lean ?? 0) - (a.lean ?? 0)) * k,
          c: k < 0.5 ? !!a.c : !!b.c,
          sl: k < 0.5 ? !!a.sl : !!b.sl,
        };
      }
    }
    return h[0];
  }

  recordHistory() {
    for (const p of this.allPlayers()) {
      if (!p.alive) continue;
      p.history.push({
        time: this.elapsed,
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: p.yaw,
        lean: p.lean || 0,
        c: p.crouch ? 1 : 0,
        sl: p.sliding ? 1 : 0,
      });
      if (p.history.length > 32) p.history.splice(0, p.history.length - 32);
    }
  }

  /**
   * Fires one round if the weapon is ready. Returns true when a shot left the
   * barrel. The same function serves humans and bots (with scaled damage and
   * a wider spread cone).
   */
  processFire(p, held, damageScale = 1, spreadOverride = null) {
    const w = p.weapons[p.active];
    if (!held || !p.alive || this.phase !== 'playing') return false;
    if (p.reloadTimer > 0 || p.fireCooldown > 0 || (w.boltAction && p.boltTimer > 0)) return false;
    if (p.ammo <= 0) {
      this.startReload(p);
      return false;
    }
    p.ammo--;
    p.fireCooldown = w.fireInterval * (p.isBot ? w.botFireMul || 1.15 : 1);
    if (w.boltAction) p.boltTimer = w.fireInterval * (p.isBot ? w.botFireMul || 1.15 : 1);
    p.spawnProtect = 0;
    p.shots++;

    const eyeH = p.crouch || p.sliding ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight;
    const lean = Number(p.lean) || 0;
    const ox = p.x + Math.cos(p.yaw) * lean * PLAYER.leanOffset;
    const oy = p.y + eyeH;
    const oz = p.z - Math.sin(p.yaw) * lean * PLAYER.leanOffset;
    const spread =
      spreadOverride !== null && spreadOverride !== undefined
        ? spreadOverride
        : p.isBot
          ? w.spread * w.botSpreadMul
          : humanShotSpread(p, w);

    // Favour-the-shooter lag compensation: humans see other combatants about
    // (interpolation + RTT + snapshot cadence) in the past. Rewind targets to
    // the moment the shooter was looking at, using the RTT they report. Bot
    // shots are resolved against current positions.
    let rewindTime = null;
    if (!p.isBot) {
      rewindTime = this.elapsed - (clamp((p.rtt || 0) / 1000, 0, 0.3) + 0.13);
    }

    const paths = [];
    const damageMap = new Map();
    for (let pellet = 0; pellet < w.pellets; pellet++) {
      const yaw = p.yaw + (this.manager.random() - 0.5) * 2 * spread;
      const pitch = clamp(p.pitch + (this.manager.random() - 0.5) * 2 * spread, -1.45, 1.45);
      const dir = forwardVector(yaw, pitch);
      const worldHit = raycastWorld(ox, oy, oz, dir.x, dir.y, dir.z, w.range, this.map);
      let maxDist = worldHit ? worldHit.dist : w.range;
      let target = null;
      let targetHit = null;
      for (const other of this.allPlayers()) {
        if (other === p || !other.alive || other.spawnProtect > 0) continue;
        if (this.mode === 'team' && other.team === p.team) continue;
        let targetPos = other;
        if (rewindTime !== null) {
          const past = this.sampleHistory(other, rewindTime);
          targetPos = {
            x: past.x,
            y: past.y,
            z: past.z,
            yaw: past.yaw ?? other.yaw,
            lean: past.lean ?? 0,
            alive: true,
            crouch: !!past.c,
            sliding: !!past.sl,
          };
        }
        const hit = raycastPlayer(ox, oy, oz, dir.x, dir.y, dir.z, targetPos, maxDist);
        if (hit && hit.dist < maxDist) {
          maxDist = hit.dist;
          target = other;
          targetHit = hit;
        }
      }
      const ex = target ? targetHit.x : ox + dir.x * maxDist;
      const ey = target ? targetHit.y : oy + dir.y * maxDist;
      const ez = target ? targetHit.z : oz + dir.z * maxDist;
      paths.push([r3(ex), r3(ey), r3(ez)]);
      if (target) {
        const falloff = weaponFalloff(w, targetHit.dist);
        let dmg = w.damage * falloff * (targetHit.head ? w.headMultiplier : 1) * damageScale;
        dmg = Math.max(1, Math.round(dmg));
        let rec = damageMap.get(target);
        if (!rec) {
          rec = { dmg: 0, head: false };
          damageMap.set(target, rec);
        }
        rec.dmg += dmg;
        rec.head = rec.head || !!targetHit.head;
      }
    }

    let bestTarget = null;
    let bestDmg = -1;
    let bestHead = false;
    for (const [t, rec] of damageMap) {
      if (rec.dmg > bestDmg) {
        bestTarget = t;
        bestDmg = rec.dmg;
        bestHead = rec.head;
      }
    }
    if (bestTarget) p.hits++;
    this.broadcast({
      t: 'shot',
      by: p.id,
      w: p.active,
      to: paths[0],
      paths,
      hit: bestTarget ? bestTarget.id : null,
      hs: bestHead ? 1 : 0,
    });

    for (const [target, rec] of damageMap) {
      if (!target.alive) continue;
      this.applyDamage(target, rec.dmg, p, rec.head);
      if (this.phase !== 'playing') break;
    }
    return true;
  }

  applyDamage(target, dmg, attacker, headshot) {
    if (!target.alive) return;
    let remaining = dmg;
    const absorbed = Math.min(target.shield, remaining);
    target.shield = Math.max(0, target.shield - remaining);
    remaining -= absorbed;
    if (remaining > 0) target.hp = Math.max(0, target.hp - remaining);
    target.lastDamageAt = this.elapsed;
    if (target.session) {
      target.session.send({ t: 'hurt', from: attacker.id, dmg, hp: Math.round(target.hp), shield: Math.round(target.shield) });
    }
    // Bots react to being hit by changing their strafe pattern.
    if (target.isBot && target.ai) target.ai.strafeTimer = 0;
    if (target.hp <= 0) this.killPlayer(target, attacker, headshot);
  }

  killPlayer(victim, killer, headshot) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.shield = 0;
    victim.deaths++;
    victim.respawnTimer = victim.isBot ? BOT.respawnDelay : MATCH.respawnDelay;
    victim.reloadTimer = 0;
    victim.fireCooldown = 0;
    victim.boltTimer = 0;
    victim.lean = 0;
    victim.spawnProtect = 0;
    victim.triggerHeld = false;
    victim.crouch = false;
    victim.sliding = false;
    victim.slideTimer = 0;
    victim.queue.length = 0;
    victim.wantReload = false;
    victim.vx = 0;
    victim.vz = 0;

    if (!killer || killer === victim) return;
    killer.kills++;
    const killEvent = {
      t: 'kill',
      killer: killer.id,
      victim: victim.id,
      hs: headshot ? 1 : 0,
      k: killer.kills,
      w: killer.active,
    };
    if (this.mode === 'team') {
      if (killer.team >= 0) this.teamKills[killer.team]++;
      killEvent.ts = [...this.teamKills];
      this.broadcast(killEvent);
      if (killer.team >= 0 && this.teamKills[killer.team] >= this.rules.targetKills) {
        this.endMatch('score');
      }
    } else {
      this.broadcast(killEvent);
      if (killer.kills >= this.rules.targetKills) {
        this.endMatch('score');
      }
    }
  }

  // -------------------------------------------------------------------------
  // Bot AI
  // -------------------------------------------------------------------------

  newBotAi(bot) {
    return {
      seed: this.manager.random() * TAU,
      thinkTimer: 0,
      targetId: null,
      reaction: 0,
      burstLeft: 0,
      burstPause: 0,
      strafeDir: this.manager.random() < 0.5 ? -1 : 1,
      strafeTimer: 0,
      forwardBias: 0,
      goal: null,
      path: [],
      pathIndex: 0,
      repathTimer: 0,
      sprint: this.manager.random() < 0.35,
      lastX: bot.x,
      lastZ: bot.z,
      stuckTimer: 0.9,
    };
  }

  findBotTarget(bot) {
    let best = null;
    let bestScore = Infinity;
    const ox = bot.x;
    const oy = bot.y + PLAYER.eyeHeight;
    const oz = bot.z;
    for (const other of this.allPlayers()) {
      if (other === bot || !other.alive || other.spawnProtect > 0) continue;
      if (this.mode === 'team' && other.team === bot.team) continue;
      const d = Math.hypot(other.x - ox, other.z - oz);
      if (d > BOT.viewRange) continue;
      const low = !!(other.crouch || other.sliding);
      if (!hasLineOfSight(ox, oy, oz, other.x, other.y + (low ? 0.68 : 1.15), other.z, this.map)) continue;
      // Slight preference for humans over bots so fights feel directed.
      const score = d * (other.isBot ? 1.12 : 0.92) + this.manager.random() * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }
    return best;
  }

  botPickGoal(bot) {
    const goals = getAiGoals(this.map);
    for (let attempt = 0; attempt < 10; attempt++) {
      const g = goals[Math.floor(this.manager.random() * goals.length)];
      const d = Math.hypot(g.x - bot.x, g.z - bot.z);
      if (d > 8) return g;
    }
    return goals[Math.floor(this.manager.random() * goals.length)];
  }

  botThink(bot, dt) {
    const ai = bot.ai;
    const cmd = { forward: 0, strafe: 0, jump: false, sprint: false, yaw: bot.yaw, fire: false };
    const now = this.elapsed;

    ai.thinkTimer -= dt;
    ai.strafeTimer -= dt;
    ai.repathTimer -= dt;
    ai.burstPause = Math.max(0, ai.burstPause - dt);

    // Validate the current target and acquire a new one periodically.
    let target = ai.targetId ? this.getPlayer(ai.targetId) : null;
    if (
      !target ||
      !target.alive ||
      target.spawnProtect > 0 ||
      dist2(bot, target) > BOT.viewRange ||
      !hasLineOfSight(bot.x, bot.y + PLAYER.eyeHeight, bot.z, target.x, target.y + (target.crouch || target.sliding ? 0.66 : 1.1), target.z, this.map)
    ) {
      target = null;
    }
    if (ai.thinkTimer <= 0) {
      ai.thinkTimer = 0.22 + this.manager.random() * 0.12;
      const picked = this.findBotTarget(bot);
      if (picked) {
        if (!target || picked.id !== target.id) {
          ai.reaction = BOT.reactionMin + this.manager.random() * (BOT.reactionMax - BOT.reactionMin);
          ai.burstLeft = 0;
          ai.burstPause = 0.12;
          ai.thinkTimer = 0.35 + this.manager.random() * 0.15;
        }
        target = picked;
      } else if (target) {
        target = null;
      }
      ai.targetId = target ? target.id : null;
    }
    if (!target) ai.targetId = null;

    if (target) {
      // ----- Combat: strafe around while tracking the target. -----
      const dx = target.x - bot.x;
      const dz = target.z - bot.z;
      const dist = Math.hypot(dx, dz);
      const aimY = target.y + (target.crouch || target.sliding ? 0.68 : 1.16) + Math.sin(now * 0.9 + ai.seed) * 0.06;
      const dy = aimY - (bot.y + PLAYER.eyeHeight);
      const baseYaw = Math.atan2(-dx, -dz);
      const basePitch = Math.atan2(dy, Math.max(0.1, dist));
      const wobble = 0.038 + 0.018 * Math.sin(now * 0.37 + ai.seed * 2.1);
      const aimBiasYaw = Math.sin(now * 1.55 + ai.seed) * wobble + Math.sin(now * 0.47 + ai.seed * 3.3) * 0.016;
      const aimBiasPitch = Math.sin(now * 1.9 + ai.seed * 1.7) * wobble * 0.62;
      const wantYaw = baseYaw + aimBiasYaw;
      const wantPitch = clamp(basePitch + aimBiasPitch, -1.2, 1.2);
      const turn = Math.min(1, 7.5 * dt);
      bot.yaw = wrapAngle(bot.yaw + wrapAngle(wantYaw - bot.yaw) * turn);
      bot.pitch = bot.pitch + (wantPitch - bot.pitch) * turn;
      ai.reaction = Math.max(0, ai.reaction - dt);

      if (ai.strafeTimer <= 0) {
        ai.strafeDir = this.manager.random() < 0.5 ? -1 : 1;
        ai.strafeTimer = 0.45 + this.manager.random() * 0.65;
        const r = this.manager.random();
        ai.forwardBias = r < 0.22 ? (dist > 13 ? 0.65 : 0.15) : r < 0.42 ? -0.55 : 0;
      }
      cmd.yaw = bot.yaw;
      cmd.strafe = ai.strafeDir;
      cmd.forward = ai.forwardBias;
      cmd.jump = ai.forwardBias < 0 && dist < 7 && this.manager.random() < 0.008;
      ai.path.length = 0;
      ai.goal = null;

      // Burst pacing.
      const botWeapon = bot.weapons[bot.active];
      if (ai.burstLeft <= 0 && ai.burstPause <= 0 && ai.reaction <= 0) {
        ai.burstLeft = botWeapon.botBurstMin + Math.floor(this.manager.random() * (botWeapon.botBurstMax - botWeapon.botBurstMin + 1));
      }
      if (ai.burstLeft > 0 && ai.reaction <= 0 && ai.burstPause <= 0) {
        const dir = forwardVector(bot.yaw, bot.pitch);
        const aimed = !!raycastPlayer(bot.x, bot.y + PLAYER.eyeHeight, bot.z, dir.x, dir.y, dir.z, target, botWeapon.range);
        if (aimed) {
          const fired = this.processFire(bot, true, BOT.damageScale);
          if (fired) {
            ai.burstLeft--;
            if (ai.burstLeft <= 0) {
              ai.burstPause = botWeapon.botPauseMin + this.manager.random() * (botWeapon.botPauseMax - botWeapon.botPauseMin);
            }
          }
        }
      }
    } else {
      // ----- Patrol: follow an A* path toward a roaming goal. -----
      ai.reaction = Math.max(0, ai.reaction - dt);
      if (ai.burstLeft > 0) {
        ai.burstLeft = 0;
        ai.burstPause = 0.3;
      }
      if (!ai.goal || ai.pathIndex >= ai.path.length || ai.repathTimer <= 0) {
        ai.goal = this.botPickGoal(bot);
        ai.path = findPath(bot.x, bot.z, ai.goal.x, ai.goal.z, this.map);
        ai.pathIndex = 0;
        ai.repathTimer = 2.8 + this.manager.random() * 1.8;
      }
      if (ai.pathIndex < ai.path.length) {
        const wp = ai.path[ai.pathIndex];
        const dx = wp.x - bot.x;
        const dz = wp.z - bot.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.5) {
          ai.pathIndex++;
        } else {
          const wantYaw = Math.atan2(-dx, -dz);
          const turn = Math.min(1, 9 * dt);
          bot.yaw = wrapAngle(bot.yaw + wrapAngle(wantYaw - bot.yaw) * turn);
          bot.pitch += (0 - bot.pitch) * Math.min(1, 4 * dt);
          cmd.forward = 1;
          cmd.sprint = ai.sprint;
          cmd.yaw = bot.yaw;
        }
      }
    }

    // Unstick: if a bot barely moved while trying to, turn or pick a new goal.
    ai.stuckTimer -= dt;
    if (ai.stuckTimer <= 0) {
      const moved = Math.hypot(bot.x - ai.lastX, bot.z - ai.lastZ);
      ai.lastX = bot.x;
      ai.lastZ = bot.z;
      ai.stuckTimer = 0.8;
      const trying = Math.abs(cmd.forward) + Math.abs(cmd.strafe) > 0.1;
      if (trying && moved < 0.22) {
        if (target) {
          ai.strafeDir *= -1;
          ai.forwardBias = -0.75;
          ai.strafeTimer = 0.7;
        } else {
          ai.sprint = false;
          ai.goal = null;
          ai.repathTimer = 0;
          ai.pathIndex = 0;
          ai.path = [];
          cmd.jump = true;
        }
      }
    }
    return cmd;
  }

  // -------------------------------------------------------------------------
  // Match flow
  // -------------------------------------------------------------------------

  endMatch(reason) {
    if (this.phase !== 'playing') return;
    this.phase = 'ended';
    this.endReason = reason;
    this.endedTimer = MATCH.restartDelay;
    const standings = [];
    for (const p of this.allPlayers()) {
      standings.push({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        palette: p.palette,
        team: p.team,
        kills: p.kills,
        deaths: p.deaths,
        accuracy: p.shots > 0 ? Math.round((p.hits / p.shots) * 100) : 0,
      });
    }
    standings.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || (a.isBot ? 1 : 0) - (b.isBot ? 1 : 0));
    this.winnerTeam = null;
    this.winnerId = null;
    if (this.mode === 'team') {
      const [a, b] = this.teamKills;
      if (a !== b) {
        this.winnerTeam = a > b ? 0 : 1;
      } else {
        // Team kills are tied: the squad that gave up fewer eliminations wins.
        let d0 = 0;
        let d1 = 0;
        for (const p of this.allPlayers()) {
          if (p.team === 0) d0 += p.deaths;
          else if (p.team === 1) d1 += p.deaths;
        }
        if (d0 !== d1) this.winnerTeam = d0 < d1 ? 0 : 1;
      }
    } else {
      this.winnerId = standings.length ? standings[0].id : null;
    }
    this.lastOver = {
      t: 'over',
      mode: this.mode,
      reason,
      winnerId: this.winnerId,
      winnerTeam: this.winnerTeam,
      teamScores: [...this.teamKills],
      standings,
      restartIn: MATCH.restartDelay,
    };
    for (const p of this.humans.values()) {
      p.queue.length = 0;
      p.lastAck = p.lastSeq;
    }
    this.broadcast(this.lastOver);
    this.broadcastSnapshot();
  }

  startMatch() {
    if (this.mode === 'duel' && this.humans.size < 2) {
      this.enterWaiting();
      return;
    }
    // Server-authoritative random map. Avoid the previous map on rematches so
    // two consecutive rounds do not repeat when another map is available.
    const nextMapId = typeof this.manager.mapPicker === 'function'
      ? this.manager.mapPicker(this)
      : randomMapId(this.manager.random, this.lastMapId);
    this.map = getMap(nextMapId);
    this.mapId = this.map.id;
    this.lastMapId = this.mapId;
    this.phase = 'playing';
    this.elapsed = 0;
    this.endedTimer = 0;
    this.endReason = null;
    this.winnerId = null;
    this.winnerTeam = null;
    this.teamKills = [0, 0];
    this.lastOver = null;
    // Reset everyone first, then spawn in order so spacing is respected.
    for (const p of this.allPlayers()) p.resetMatch();
    for (const p of this.allPlayers()) {
      this.respawnPlayer(p);
      if (!p.isBot) p.lastAck = p.lastSeq;
    }
    this.broadcast({ t: 'start', map: this.mapId, mapName: this.map.name });
    this.broadcastRoster();
    this.broadcastSnapshot();
  }

  /** Duel-only waiting room: freeze the match until a second human arrives. */
  enterWaiting() {
    this.phase = 'waiting';
    this.elapsed = 0;
    this.endedTimer = 0;
    this.endReason = null;
    this.winnerId = null;
    this.winnerTeam = null;
    this.lastOver = null;
    this.teamKills = [0, 0];
    for (const p of this.humans.values()) {
      p.resetMatch();
      this.respawnPlayer(p);
      p.queue.length = 0;
      p.lastAck = p.lastSeq;
    }
    this.broadcast({ t: 'wait', mode: this.mode });
    this.broadcastRoster();
    this.broadcastSnapshot();
  }

  afterHumanJoined() {
    if (this.mode !== 'duel') return;
    // Room-code duel rooms (host creates, friend joins by code) wait for the
    // host's "开始对战" click; public matchmaking and friend invites keep
    // starting automatically as soon as the second human is seated.
    if (this.privateRoom && !this.inviteOnly) return;
    if (this.phase === 'waiting' && this.humans.size >= 2) {
      this.startMatch();
    }
  }

  tick() {
    this.tickCount++;
    if (this.phase === 'waiting') {
      for (const p of this.humans.values()) {
        p.queue.length = 0;
        p.lastAck = p.lastSeq;
      }
      return;
    }
    if (this.phase === 'ended') {
      for (const p of this.humans.values()) {
        p.queue.length = 0;
        p.lastAck = p.lastSeq;
      }
      this.endedTimer -= TICK_DT;
      if (this.endedTimer <= 0) {
        // Legacy public 5V5 matches return to the matchmaking queue; private
        // room-code matches (team and rumble) restart in place with the room.
        if (this.mode === 'team' && !this.privateRoom) this.manager.requeueEndedTeamRoom(this);
        else this.startMatch();
      }
      return;
    }

    const dt = TICK_DT;
    this.elapsed += dt;
    if (this.elapsed >= this.rules.duration) {
      this.endMatch('time');
      return;
    }

    // Timers and respawns.
    for (const p of this.allPlayers()) {
      if (p.alive) {
        this.advanceWeapon(p, dt);
        if (p.shield < SHIELD.max && this.elapsed - p.lastDamageAt >= SHIELD.regenDelay) {
          p.shield = Math.min(SHIELD.max, p.shield + SHIELD.regenRate * dt);
        }
      } else {
        p.respawnTimer -= dt;
        if (p.respawnTimer <= 0) this.respawnPlayer(p);
      }
    }

    // Human inputs. Each command represents exactly one 1/40 s step.
    for (const p of [...this.humans.values()]) {
      if (!p.alive) {
        p.queue.length = 0;
        p.lastAck = p.lastSeq;
        continue;
      }
      let steps = 0;
      while (p.queue.length > 0 && steps < 3 && this.phase === 'playing') {
        const cmd = p.queue.shift();
        if (steps > 0) this.advanceWeapon(p, dt);
        if (p.wantReload) {
          this.startReload(p);
          p.wantReload = false;
        }
        stepPlayer(p, cmd, dt, this.map);
        if (!p.alive) break;
        if (this.processFire(p, !!cmd.fire, 1)) p.lastShotSeq = cmd.seq;
        p.lastAck = cmd.seq;
        steps++;
        if (this.phase !== 'playing') break;
      }
      if (this.phase !== 'playing') break;
    }
    if (this.phase !== 'playing') {
      this.recordHistory();
      this.broadcastSnapshot();
      return;
    }

    // Bots.
    for (const bot of [...this.bots.values()]) {
      if (this.phase !== 'playing') break;
      if (!bot.alive) continue;
      const cmd = this.botThink(bot, dt);
      if (!bot.alive) continue;
      stepPlayer(bot, cmd, dt, this.map);
    }

    if (this.phase !== 'playing') {
      this.recordHistory();
      this.broadcastSnapshot();
      return;
    }

    if (this.tickCount % SNAPSHOT_EVERY === 0) {
      this.recordHistory();
      this.broadcastSnapshot();
    } else {
      this.recordHistory();
    }
  }

  sendSnapshot(player) {
    if (!player.session) return;
    player.session.send(this.makeSnapshot(player));
  }

  /** Per-player state that only the owner needs (ammo, movement-tech timers). */
  personalState(p) {
    return {
      hp: p.hp,
      shield: r3(p.shield),
      ammo: p.ammo,
      reload: r3(p.reloadTimer),
      weapon: p.active,
      weapons: p.weapons.map((_, i) => ({
        ammo: i === p.active ? p.ammo : p.weaponSaves[i].ammo,
        reload: i === p.active ? r3(p.reloadTimer) : 0,
      })),
      bolt: r3(p.boltTimer),
      fire: r3(p.fireCooldown),
      respawn: p.alive ? 0 : Math.max(0, r3(p.respawnTimer)),
      prot: r3(p.spawnProtect),
      vx: r3(p.vx),
      vy: r3(p.vy),
      vz: r3(p.vz),
      g: p.onGround ? 1 : 0,
      cr: p.crouch ? 1 : 0,
      sl: r3(p.slideTimer),
      sc: r3(p.slideCooldown),
      sdx: r3(p.slideDirX),
      sdz: r3(p.slideDirZ),
      wj: r3(p.wallJumpCooldown),
      wt: p.wallTouch ? 1 : 0,
      wnx: r3(p.wallNx),
      wnz: r3(p.wallNz),
      shots: p.shots,
      shotSeq: p.lastShotSeq || 0,
      hits: p.hits,
    };
  }

  broadcastSnapshot() {
    const base = {
      t: 's',
      k: this.tickCount,
      phase: this.phase,
      mode: this.mode,
      map: this.mapId,
      timeLeft: r3(this.timeLeft),
      targetKills: this.rules.targetKills,
      teamScores: [...this.teamKills],
      players: [],
    };
    for (const p of this.allPlayers()) base.players.push(p.snapshot());
    for (const p of this.humans.values()) {
      if (!p.session) continue;
      p.session.send({
        ...base,
        ack: p.lastAck,
        me: this.personalState(p),
      });
    }
  }

  makeSnapshot(player) {
    const base = {
      t: 's',
      k: this.tickCount,
      phase: this.phase,
      mode: this.mode,
      map: this.mapId,
      timeLeft: r3(this.timeLeft),
      targetKills: this.rules.targetKills,
      teamScores: [...this.teamKills],
      players: [],
    };
    for (const p of this.allPlayers()) base.players.push(p.snapshot());
    return {
      ...base,
      ack: player.lastAck,
      me: this.personalState(player),
    };
  }
}

export class RoomManager {
  constructor({
    send,
    now = Date.now,
    random = Math.random,
    accounts = null,
    queueSlowMs = TEAM_QUEUE.slowMs,
    queueFastMs = TEAM_QUEUE.fastMs,
    friendInviteTtlMs = TEAM_QUEUE.friendInviteTtlMs,
    mapPicker = null,
  } = {}) {
    this.rooms = new Map();
    this.now = now;
    this.random = random;
    this._send = send || ((session, msg) => session.send?.(msg));
    this._onlineBroadcast = null;
    this.accounts = accounts;
    this.federation = null;
    // The lower bound only exists to keep (test-server) overrides sane.
    this.queueSlowMs = Math.max(50, Number(queueSlowMs) || TEAM_QUEUE.slowMs);
    this.queueFastMs = Math.max(50, Number(queueFastMs) || TEAM_QUEUE.fastMs);
    this.friendInviteTtlMs = Math.max(50, Number(friendInviteTtlMs) || TEAM_QUEUE.friendInviteTtlMs);
    // Optional deterministic map picker for tests and custom rules. Production
    // uses a fresh random map every round through this same hook.
    this.mapPicker = typeof mapPicker === 'function'
      ? mapPicker
      : (room) => randomMapId(this.random, room.lastMapId);
    /** @type {Map<string, {session: any, name: string, joinedAt: number}>} */
    this.teamQueue = new Map();
    this.queueStage = 'none';
    this.queueDeadline = null;
    /** Active friend-duel invitations. @type {Map<string, any>} */
    this.invites = new Map();
  }

  nowMs() {
    const value = typeof this.now === 'function' ? this.now() : this.now;
    return Number.isFinite(Number(value)) ? Number(value) : Date.now();
  }

  sessionSend(session, msg) {
    try {
      this._send(session, msg);
    } catch {
      // A dead socket should never break a room tick.
    }
  }

  generateCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(this.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Could not allocate a room code');
  }

  onlineCount() {
    return this.sessions ? this.sessions.size : 0;
  }

  publicRooms() {
    let n = 0;
    for (const room of this.rooms.values()) if (!room.privateRoom) n++;
    return n;
  }

  modeCounts() {
    const counts = { team: this.teamQueue.size, rumble: 0, duel: 0 };
    for (const room of this.rooms.values()) {
      if (room.privateRoom) continue;
      if (counts[room.mode] !== undefined) counts[room.mode] += room.humans.size;
    }
    return counts;
  }

  queueSummary() {
    if (this.teamQueue.size === 0) return { team: { count: 0, stage: 'none', remainingMs: 0 } };
    const info = this.queueInfo();
    return { team: { count: info.count, stage: info.stage, remainingMs: info.remainingMs } };
  }

  createRoomRecord(mode, { privateRoom = false } = {}) {
    const room = new Room(this, { code: this.generateCode(), mode, privateRoom });
    this.rooms.set(room.code, room);
    return room;
  }

  getOrCreateModeRoom(modeId) {
    for (const room of this.rooms.values()) {
      if (!room.privateRoom && room.mode === modeId) return room;
    }
    return this.createRoomRecord(modeId);
  }

  // -------------------------------------------------------------------------
  // 5V5 matchmaking queue
  // -------------------------------------------------------------------------

  queueInfo(now = this.nowMs()) {
    const remainingMs = this.queueDeadline === null ? 0 : Math.max(0, this.queueDeadline - now);
    return {
      mode: 'team',
      count: this.teamQueue.size,
      stage: this.queueStage,
      remainingMs: Math.round(remainingMs),
      slowMs: this.queueSlowMs,
      fastMs: this.queueFastMs,
      slowAt: TEAM_QUEUE.slowAt,
      fastAt: TEAM_QUEUE.fastAt,
      maxMatch: TEAM_QUEUE.maxMatchHumans,
      players: [...this.teamQueue.values()].map((entry) => entry.name),
    };
  }

  broadcastQueue() {
    if (this.teamQueue.size === 0) return;
    const info = this.queueInfo();
    for (const entry of this.teamQueue.values()) {
      this.sessionSend(entry.session, { t: 'queue', ...info });
    }
  }

  recomputeQueueStage(now = this.nowMs()) {
    const count = this.teamQueue.size;
    const stage = count >= TEAM_QUEUE.fastAt ? 'fast' : count >= TEAM_QUEUE.slowAt ? 'slow' : 'none';
    if (stage === this.queueStage) {
      if (stage === 'none') this.queueDeadline = null;
      return false;
    }
    this.queueStage = stage;
    this.queueDeadline = stage === 'none' ? null : now + (stage === 'fast' ? this.queueFastMs : this.queueSlowMs);
    return true;
  }

  joinTeamQueue(session, name) {
    if (this.teamQueue.has(session.id)) {
      this.sessionSend(session, { t: 'queue', ...this.queueInfo() });
      return null;
    }
    if (this.teamQueue.size >= TEAM_QUEUE.maxQueued) {
      this.sessionSend(session, { t: 'error', code: 'QUEUE_FULL', message: '5V5 匹配队列已满，请稍后再试' });
      return null;
    }
    // Changing modes leaves any previous room and cancels pending friend duels.
    this.leave(session, { silent: true });
    const clean = sanitizeName(session.account?.name || name);
    session.name = clean;
    const now = this.nowMs();
    this.teamQueue.set(session.id, { session, name: clean, joinedAt: now });
    this.recomputeQueueStage(now);
    this.broadcastQueue();
    this.broadcastPresence();
    return null;
  }

  removeFromQueue(session) {
    if (!this.teamQueue.delete(session.id)) return false;
    const now = this.nowMs();
    this.recomputeQueueStage(now);
    this.broadcastQueue();
    return true;
  }

  startTeamMatchFromQueue() {
    if (this.teamQueue.size < TEAM_QUEUE.slowAt) return null;
    const entries = [...this.teamQueue.values()].slice(0, TEAM_QUEUE.maxMatchHumans);
    const room = this.createRoomRecord('team');
    for (const entry of entries) this.teamQueue.delete(entry.session.id);
    room.suppressNotices = true;
    try {
      for (const entry of entries) {
        try {
          this._seatSession(entry.session, room, entry.name);
        } catch (err) {
          console.error('[matchmaking] failed to seat player', err);
        }
      }
    } finally {
      room.suppressNotices = false;
    }
    const now = this.nowMs();
    this.recomputeQueueStage(now);
    if (this.teamQueue.size > 0) this.broadcastQueue();
    this.broadcastPresence();
    return room;
  }

  /** A finished 5V5 player asked for another match: re-enter the queue. */
  requeueFromRoom(session) {
    const room = session.room;
    const player = session.player;
    if (!room || !player || room.mode !== 'team' || room.phase !== 'ended') return false;
    room.humans.delete(player.id);
    session.room = null;
    session.player = null;
    if (room.humans.size === 0) this.rooms.delete(room.code);
    if (this.teamQueue.size >= TEAM_QUEUE.maxQueued) {
      this.sessionSend(session, { t: 'left', reason: 'queue_full' });
      return false;
    }
    this.teamQueue.set(session.id, { session, name: sanitizeName(session.account?.name || player.name), joinedAt: this.nowMs() });
    this.recomputeQueueStage();
    this.broadcastQueue();
    this.broadcastPresence();
    return true;
  }

  /** Called from Room.tick when a 5V5 result screen times out. */
  requeueEndedTeamRoom(room) {
    const now = this.nowMs();
    for (const player of [...room.humans.values()]) {
      room.humans.delete(player.id);
      const session = player.session;
      if (!session) continue;
      session.room = null;
      session.player = null;
      if (this.teamQueue.size >= TEAM_QUEUE.maxQueued) {
        this.sessionSend(session, { t: 'left', reason: 'queue_full' });
        continue;
      }
      this.teamQueue.set(session.id, {
        session,
        name: sanitizeName(session.account?.name || player.name),
        joinedAt: now,
      });
    }
    this.destroyRoom(room);
    this.recomputeQueueStage(now);
    this.broadcastQueue();
    this.broadcastPresence();
  }

  // -------------------------------------------------------------------------
  // Rooms
  // -------------------------------------------------------------------------

  _seatSession(session, room, name) {
    const clean = sanitizeName(session.account?.name || name);
    session.name = clean;
    const player = room.addHuman(session, clean);
    session.send({
      t: 'joined',
      you: session.id,
      room: room.info(),
      roster: room.roster(),
      loadout: player.loadout,
    });
    if (room.phase === 'ended' && room.lastOver) {
      session.send({ ...room.lastOver, restartIn: Math.max(0.5, Math.ceil(room.endedTimer * 10) / 10) });
    }
    room.sendSnapshot(player);
    return player;
  }

  attach(session, room, name) {
    // Leave any previous room / queue first. Entering a match also withdraws
    // pending friend-duel invitations.
    this.leave(session, { silent: true });
    const player = this._seatSession(session, room, name);
    this.broadcastPresence();
    room.afterHumanJoined();
    return player;
  }

  play(session, modeId, name) {
    const rules = MODES[modeId];
    if (!rules) {
      this.sessionSend(session, { t: 'error', code: 'NO_MODE', message: '未知的游戏模式' });
      return null;
    }
    if (modeId === 'team') return this.joinTeamQueue(session, name);
    const room = this.getOrCreateModeRoom(modeId);
    if (room.humans.size >= rules.maxHumans) {
      this.sessionSend(session, { t: 'error', code: 'ROOM_FULL', message: `${rules.name} 已满，请稍后再试` });
      return null;
    }
    return this.attach(session, room, name);
  }

  // -------------------------------------------------------------------------
  // Room-code rooms (5V5 team / rumble). Creating a room returns its 5-char
  // code in the normal `joined` message; friends join with `room_join`.
  // -------------------------------------------------------------------------

  normalizeRoomCode(raw) {
    const code = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== ROOM_CODE_LENGTH) return null;
    for (const ch of code) {
      if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
    }
    return code;
  }

  createPrivateRoom(session, modeId, name) {
    const rules = MODES[modeId];
    if (!rules) {
      this.sessionSend(session, { t: 'error', code: 'NO_MODE', message: '未知的游戏模式' });
      return null;
    }
    // Creating a room leaves any previous room / queue and cancels pending
    // friend-duel invitations, just like entering any other match.
    this.leave(session, { silent: true });
    const room = this.createRoomRecord(modeId, { privateRoom: true });
    const player = this.attach(session, room, name);
    return player ? room : null;
  }

  joinPrivateRoom(session, rawCode, name) {
    const code = this.normalizeRoomCode(rawCode);
    const room = code ? this.rooms.get(code) : null;
    if (!room || room.inviteOnly) {
      this.sessionSend(session, { t: 'error', code: 'ROOM_NOT_FOUND', message: '房间不存在，请检查房间号或邀请链接' });
      return null;
    }
    if (session.room === room) {
      // Already seated in this room: refresh the client instead of leaving
      // and destroying the room when it is the last member.
      this.sessionSend(session, { t: 'joined', you: session.id, room: room.info(), roster: room.roster(), loadout: session.player?.loadout || null });
      return session.player;
    }
    if (room.humans.size >= room.rules.maxHumans) {
      this.sessionSend(session, {
        t: 'error',
        code: 'ROOM_FULL',
        message: `${room.rules.name} 房间已满（最多 ${room.rules.maxHumans} 人）`,
      });
      return null;
    }
    return this.attach(session, room, name);
  }

  startPrivateRoom(session) {
    const room = session.room;
    const player = session.player;
    if (!room || !player || !room.privateRoom) {
      this.sessionSend(session, { t: 'error', code: 'NOT_IN_ROOM', message: '你不在房间中' });
      return false;
    }
    if (room.phase !== 'waiting') {
      this.sessionSend(session, { t: 'error', code: 'ROOM_ALREADY_STARTED', message: '对局已经开始' });
      return false;
    }
    if (room.hostId !== player.id) {
      this.sessionSend(session, { t: 'error', code: 'NOT_HOST', message: '只有房主可以开始对战' });
      return false;
    }
    if (room.mode === 'duel' && room.humans.size < 2) {
      this.sessionSend(session, { t: 'error', code: 'NEED_OPPONENT', message: '单挑需要 2 名玩家' });
      return false;
    }
    room.startMatch();
    return true;
  }

  leave(session, { silent = false } = {}) {
    const room = session.room;
    const player = session.player;
    let changed = false;
    if (room && player) {
      room.removeHuman(player, { silent });
      changed = true;
    }
    session.room = null;
    session.player = null;
    if (this.removeFromQueue(session)) changed = true;
    if (session.account) {
      if (this.cancelInvitesForAccount(session.account.id, 'leave')) changed = true;
    }
    this.broadcastPresence();
    return changed;
  }

  destroyRoom(room) {
    this.rooms.delete(room.code);
  }

  // -------------------------------------------------------------------------
  // Social state (friends, presence, invitations)
  // -------------------------------------------------------------------------

  sessionsForAccount(accountId) {
    const out = [];
    if (!this.sessions || !accountId) return out;
    for (const session of this.sessions.values()) {
      if (session.account?.id === accountId) out.push(session);
    }
    return out;
  }

  isAccountOnline(accountId) {
    return this.sessionsForAccount(accountId).length > 0;
  }

  accountBusy(accountId) {
    for (const session of this.sessionsForAccount(accountId)) {
      if (session.room || this.teamQueue.has(session.id)) return true;
    }
    return false;
  }

  accountStatus(accountId) {
    const list = this.sessionsForAccount(accountId);
    if (list.length === 0) return 'offline';
    return list.some((s) => s.room || this.teamQueue.has(s.id)) ? 'busy' : 'online';
  }

  publicFriend(account) {
    return account ? { id: account.id, uid: account.uid, username: account.username, name: account.name } : null;
  }

  remotePublic(ref) {
    if (!ref) return null;
    return {
      id: `remote:${ref.uid}`,
      uid: ref.uid,
      username: ref.username,
      name: ref.name,
      remote: true,
    };
  }

  remoteFriendEntry(ref) {
    const status = this.federation?.getRemoteStatus(ref.baseUrl, ref.uid) || 'offline';
    return {
      ...this.remotePublic(ref),
      online: status !== 'offline',
      status,
    };
  }

  friendEntry(account) {
    return {
      ...this.publicFriend(account),
      online: this.isAccountOnline(account.id),
      status: this.accountStatus(account.id),
    };
  }

  invitePayload(invite) {
    const from = this.accounts?.getAccount(invite.from);
    const to = this.accounts?.getAccount(invite.to);
    return {
      id: invite.id,
      createdAt: invite.createdAt,
      expiresIn: Math.max(0, invite.expiresAt - this.nowMs()),
      from: this.publicFriend(from),
      to: this.publicFriend(to),
    };
  }

  socialFor(accountId) {
    const account = this.accounts?.getAccount(accountId);
    if (!account) return null;
    const friends = [];
    for (const id of account.friends) {
      const friend = this.accounts.getAccount(id);
      if (friend) friends.push(this.friendEntry(friend));
    }
    for (const remote of account.remoteFriends || []) friends.push(this.remoteFriendEntry(remote));
    friends.sort((a, b) => (a.online === b.online ? a.name.localeCompare(b.name) : a.online ? -1 : 1));
    const incoming = [];
    for (const r of account.incoming) {
      const from = this.accounts.getAccount(r.from);
      if (from) incoming.push({ id: r.id, at: r.at, from: this.friendEntry(from) });
    }
    for (const r of account.remoteIncoming || []) {
      incoming.push({ id: r.id, at: r.at, from: this.remotePublic(r.from), remote: true });
    }
    const outgoing = [];
    for (const r of account.outgoing) {
      const to = this.accounts.getAccount(r.to);
      if (to) outgoing.push({ id: r.id, at: r.at, to: this.friendEntry(to) });
    }
    for (const r of account.remoteOutgoing || []) {
      outgoing.push({ id: r.id, at: r.at, to: this.remotePublic(r.to), remote: true });
    }
    let invite = null;
    let incomingInvite = null;
    for (const inv of this.invites.values()) {
      if (inv.from === accountId) invite = this.invitePayload(inv);
      else if (inv.to === accountId) incomingInvite = this.invitePayload(inv);
    }
    return { friends, incoming, outgoing, invite, incomingInvite };
  }

  sendSocial(session) {
    if (!this.accounts || !session.account) return;
    const state = this.socialFor(session.account.id);
    if (state) this.sessionSend(session, { t: 'social', ...state });
  }

  broadcastSocial() {
    if (!this.accounts || !this.sessions) return;
    for (const session of this.sessions.values()) {
      if (session.account) this.sendSocial(session);
    }
  }

  onAccountOnline(session) {
    this.broadcastSocial();
    return session;
  }

  onAccountOffline(accountId) {
    this.cancelInvitesForAccount(accountId, 'offline');
    this.broadcastSocial();
  }

  accountHasInvite(accountId) {
    for (const inv of this.invites.values()) {
      if (inv.from === accountId || inv.to === accountId) return inv;
    }
    return null;
  }

  expireInvites(now = this.nowMs()) {
    let changed = false;
    for (const inv of [...this.invites.values()]) {
      if (inv.expiresAt > now) continue;
      this.invites.delete(inv.id);
      changed = true;
      for (const id of [inv.from, inv.to]) {
        for (const s of this.sessionsForAccount(id)) {
          this.sessionSend(s, { t: 'friend_invite_result', id: inv.id, accepted: false, expired: true });
        }
      }
    }
    if (changed) this.broadcastSocial();
    return changed;
  }

  cancelInvitesForAccount(accountId, reason = 'leave') {
    let changed = false;
    for (const inv of [...this.invites.values()]) {
      if (inv.from !== accountId && inv.to !== accountId) continue;
      this.invites.delete(inv.id);
      changed = true;
      const other = inv.from === accountId ? inv.to : inv.from;
      for (const s of this.sessionsForAccount(other)) {
        this.sessionSend(s, { t: 'friend_invite_result', id: inv.id, accepted: false, cancelled: true, reason });
      }
    }
    if (changed) this.broadcastSocial();
    return changed;
  }

  friendError(session, code, message) {
    this.sessionSend(session, { t: 'friend_result', ok: false, code, message });
  }

  friendOk(session, message, extra = {}) {
    this.sessionSend(session, { t: 'friend_result', ok: true, message, ...extra });
  }

  notifyRemoteFriendAccepted(accountId, friend) {
    const friendName = friend?.name || '对方';
    for (const s of this.sessionsForAccount(accountId)) {
      this.sessionSend(s, {
        t: 'friend_result',
        ok: true,
        code: 'FRIEND_ACCEPTED',
        action: 'friend_remote_accepted',
        message: `${friendName} 已通过你的好友申请`,
      });
    }
    this.broadcastSocial();
  }

  notifyRemoteFriendDeclined(accountId, friendName = '对方') {
    for (const s of this.sessionsForAccount(accountId)) {
      this.sessionSend(s, {
        t: 'friend_result',
        ok: false,
        code: 'FRIEND_DECLINED',
        message: `${friendName}拒绝了你的好友申请`,
      });
    }
    this.broadcastSocial();
  }

  requireSocialAccount(session) {
    const id = session.account?.id;
    if (!id || !this.accounts) {
      this.friendError(session, 'NOT_AUTHENTICATED', '请先登录账号后再使用好友系统');
      return null;
    }
    return id;
  }

  handleFriendRequest(session, username) {
    this.sendFriendRequest(session, 'friend_request', (accountId) => this.accounts.sendFriendRequest(accountId, username));
  }

  handleFriendRequestByUid(session, uid) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    // A UID that exists in this server's own account file is a normal local
    // request. Otherwise ask the LAN discovery layer to locate its owner.
    if (!this.accounts.findByUid(uid) && this.federation) {
      return this.federation.requestFriendByUid(accountId, uid)
        .then((result) => this.finishFriendRequest(session, accountId, 'friend_request_uid', result))
        .catch((err) => this.failFriendRequest(session, 'friend_request_uid', err));
    }
    this.sendFriendRequest(session, 'friend_request_uid', (id) => this.accounts.sendFriendRequestByUid(id, uid));
  }

  sendFriendRequest(session, action, requestFriend) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    try {
      this.finishFriendRequest(session, accountId, action, requestFriend(accountId));
    } catch (err) {
      this.failFriendRequest(session, action, err);
    }
  }

  finishFriendRequest(session, accountId, action, result) {
    if (result.autoAccepted) {
      this.friendOk(session, '对方此前已向你发送申请，你们已成为好友', {
        action,
        targetUid: result.friend?.uid || null,
      });
      for (const s of this.sessionsForAccount(result.friend?.id || '')) {
        this.sessionSend(s, {
          t: 'friend_result',
          ok: true,
          code: 'FRIEND_ACCEPTED',
          action: 'friend_request_auto_accepted',
          message: `${this.accounts.getAccount(accountId).name} 已通过你的好友申请`,
        });
      }
    } else {
      this.friendOk(session, `已向 ${result.target.name}（UID ${result.target.uid}）发送好友申请`, {
        action,
        targetUid: result.target.uid,
        targetName: result.target.name,
        remote: !!result.remote,
      });
    }
    this.broadcastSocial();
  }

  failFriendRequest(session, action, err) {
    this.sessionSend(session, {
      t: 'friend_result',
      ok: false,
      code: err.code || 'FRIEND_ERROR',
      message: err.message || '发送好友申请失败',
      action,
    });
  }

  /** Search registered players by username or callsign for the friends panel. */
  handleFriendSearch(session, rawQuery) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const query = String(rawQuery ?? '').trim().slice(0, 20);
    if (!query || !this.accounts || typeof this.accounts.searchAccounts !== 'function') {
      this.sessionSend(session, { t: 'friend_search', ok: true, query, results: [] });
      return;
    }
    const me = this.accounts.getAccount(accountId);
    if (!me) {
      this.friendError(session, 'NOT_AUTHENTICATED', '登录状态已失效，请重新登录');
      return;
    }
    const results = [];
    for (const account of this.accounts.searchAccounts(query, 30)) {
      if (!account || account.id === accountId) continue;
      let relation = 'none';
      if (me.friends.includes(account.id)) relation = 'friend';
      else if (me.outgoing.some((r) => r.to === account.id)) relation = 'outgoing';
      else if (me.incoming.some((r) => r.from === account.id)) relation = 'incoming';
      results.push({
        id: account.id,
        uid: account.uid,
        username: account.username,
        name: account.name,
        status: this.accountStatus(account.id),
        relation,
      });
      if (results.length >= 20) break;
    }
    this.sessionSend(session, { t: 'friend_search', ok: true, query, results });
  }

  handleFriendAccept(session, requestId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const me = this.accounts.getAccount(accountId);
    if ((me?.remoteIncoming || []).some((request) => request.id === requestId)) {
      if (!this.federation) {
        this.friendError(session, 'FEDERATION_DISABLED', '当前未启用局域网好友发现，无法通过跨服务器申请');
        return;
      }
      return this.federation.acceptIncoming(accountId, requestId)
        .then((result) => {
          this.friendOk(session, `已与 ${result.friend.name} 成为好友`);
          this.broadcastSocial();
        })
        .catch((err) => this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '通过好友申请失败'));
    }
    try {
      const result = this.accounts.acceptFriendRequest(accountId, requestId);
      this.friendOk(session, `已与 ${result.friend.name} 成为好友`);
      for (const s of this.sessionsForAccount(result.friend.id)) {
        this.sessionSend(s, { t: 'friend_result', ok: true, code: 'FRIEND_ACCEPTED', message: `${result.requester.name} 已通过你的好友申请` });
      }
      this.broadcastSocial();
    } catch (err) {
      this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '通过好友申请失败');
    }
  }

  handleFriendDecline(session, requestId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const me = this.accounts.getAccount(accountId);
    if ((me?.remoteIncoming || []).some((request) => request.id === requestId)) {
      if (!this.federation) {
        this.friendError(session, 'FEDERATION_DISABLED', '当前未启用局域网好友发现，无法处理跨服务器申请');
        return;
      }
      return this.federation.declineIncoming(accountId, requestId)
        .then(() => {
          this.friendOk(session, '已拒绝好友申请');
          this.broadcastSocial();
        })
        .catch((err) => this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '操作失败'));
    }
    try {
      const result = this.accounts.declineFriendRequest(accountId, requestId);
      this.friendOk(session, '已拒绝好友申请');
      for (const s of this.sessionsForAccount(result.requesterId)) {
        this.sessionSend(s, { t: 'friend_result', ok: false, code: 'FRIEND_DECLINED', message: '对方拒绝了你的好友申请' });
      }
      this.broadcastSocial();
    } catch (err) {
      this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '操作失败');
    }
  }

  handleFriendRemove(session, friendId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const rawId = String(friendId || '');
    if (rawId.startsWith('remote:')) {
      if (!this.federation) {
        this.friendError(session, 'FEDERATION_DISABLED', '当前未启用局域网好友发现，无法移除跨服务器好友');
        return;
      }
      return this.federation.removeRemoteFriend(accountId, rawId.slice('remote:'.length))
        .then(() => {
          this.friendOk(session, '已删除好友');
          this.broadcastSocial();
        })
        .catch((err) => this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '删除好友失败'));
    }
    try {
      const friend = this.accounts.getAccount(friendId);
      this.accounts.removeFriend(accountId, friendId);
      this.cancelInvitesForAccount(accountId, 'unfriended');
      this.friendOk(session, '已删除好友');
      if (friend) {
        for (const s of this.sessionsForAccount(friendId)) {
          this.sessionSend(s, { t: 'friend_result', ok: true, message: `${this.accounts.getAccount(accountId)?.name || '对方'} 已将你从好友列表中移除` });
        }
      }
      this.broadcastSocial();
    } catch (err) {
      this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '删除好友失败');
    }
  }

  handleFriendInvite(session, toId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    try {
      if (String(toId || '').startsWith('remote:')) {
        throw Object.assign(new Error('这是另一台 RIFT 服务器上的好友；请双方进入同一台服务器后再发起约战'), {
          code: 'REMOTE_FRIEND',
        });
      }
      const target = this.accounts.getAccount(toId);
      if (!target) throw Object.assign(new Error('该好友不存在'), { code: 'USER_NOT_FOUND' });
      if (target.id === accountId) throw Object.assign(new Error('不能向自己发起约战'), { code: 'SELF_INVITE' });
      if (!this.accounts.areFriends(accountId, target.id)) {
        throw Object.assign(new Error('只能邀请好友进行单挑'), { code: 'NOT_FRIENDS' });
      }
      if (!this.isAccountOnline(target.id)) throw Object.assign(new Error('对方当前不在线'), { code: 'TARGET_OFFLINE' });
      if (this.accountBusy(accountId)) throw Object.assign(new Error('请先离开当前对局或匹配队列'), { code: 'YOU_BUSY' });
      if (this.accountBusy(target.id)) throw Object.assign(new Error('对方正在对局或匹配中，暂时无法约战'), { code: 'TARGET_BUSY' });
      const existing = this.accountHasInvite(accountId) || this.accountHasInvite(target.id);
      if (existing) {
        const mine = existing.from === accountId;
        throw Object.assign(new Error(mine ? '你已有一条待处理的约战邀请' : '对方已有待处理的约战邀请'), {
          code: mine ? 'ALREADY_INVITING' : 'TARGET_BUSY',
        });
      }
      const now = this.nowMs();
      const invite = {
        id: `inv_${crypto.randomBytes(6).toString('hex')}`,
        from: accountId,
        to: target.id,
        createdAt: now,
        expiresAt: now + this.friendInviteTtlMs,
      };
      this.invites.set(invite.id, invite);
      const payload = this.invitePayload(invite);
      this.sessionSend(session, { t: 'friend_invite_sent', invite: payload });
      for (const s of this.sessionsForAccount(target.id)) this.sessionSend(s, { t: 'friend_invite', invite: payload });
      this.broadcastSocial();
    } catch (err) {
      this.friendError(session, err.code || 'FRIEND_ERROR', err.message || '发送约战邀请失败');
    }
  }

  handleFriendInviteAccept(session, inviteId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const invite = this.invites.get(String(inviteId));
    const fail = (code, message, remove = false) => {
      if (remove && invite) {
        this.invites.delete(invite.id);
        const other = invite.from === accountId ? invite.to : invite.from;
        for (const s of this.sessionsForAccount(other)) {
          this.sessionSend(s, { t: 'friend_invite_result', id: invite.id, accepted: false, expired: code === 'INVITE_EXPIRED' });
        }
        this.broadcastSocial();
      }
      this.friendError(session, code, message);
    };
    if (!invite) return fail('INVITE_NOT_FOUND', '约战邀请不存在或已失效');
    if (invite.to !== accountId) return fail('NOT_YOUR_INVITE', '这条约战邀请不是发给你的');
    if (this.nowMs() >= invite.expiresAt) return fail('INVITE_EXPIRED', '约战邀请已过期', true);
    if (!this.accounts.areFriends(invite.from, accountId)) return fail('NOT_FRIENDS', '你们已不是好友', true);
    if (session.room || this.teamQueue.has(session.id)) return fail('YOU_BUSY', '你正在对局或匹配中，无法接受约战');
    if (this.accountBusy(invite.from)) return fail('INVITER_BUSY', '对方已开始对局或匹配，本次约战取消', true);
    const inviterSession = this.sessionsForAccount(invite.from).find((s) => !s.room && !this.teamQueue.has(s.id));
    if (!inviterSession) return fail('INVITER_OFFLINE', '对方已离线，本次约战取消', true);

    this.invites.delete(invite.id);
    const room = this.createRoomRecord('duel', { privateRoom: true });
    // Friend duels stay invite-only and are never joinable by room code.
    room.inviteOnly = true;
    this._seatSession(inviterSession, room, inviterSession.account?.name || inviterSession.name);
    this._seatSession(session, room, session.account?.name || session.name);
    this.sessionSend(inviterSession, {
      t: 'friend_invite_result',
      id: invite.id,
      accepted: true,
      by: this.publicFriend(session.account),
    });
    this.friendOk(session, '已接受约战，进入好友单挑房间');
    this.broadcastPresence();
    this.broadcastSocial();
    room.afterHumanJoined();
  }

  handleFriendInviteDecline(session, inviteId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const invite = this.invites.get(String(inviteId));
    if (!invite) return this.friendError(session, 'INVITE_NOT_FOUND', '约战邀请不存在或已失效');
    if (invite.to !== accountId) return this.friendError(session, 'NOT_YOUR_INVITE', '这条约战邀请不是发给你的');
    this.invites.delete(invite.id);
    for (const s of this.sessionsForAccount(invite.from)) {
      this.sessionSend(s, { t: 'friend_invite_result', id: invite.id, accepted: false, declined: true });
    }
    this.friendOk(session, '已拒绝约战邀请');
    this.broadcastSocial();
  }

  handleFriendInviteCancel(session, inviteId) {
    const accountId = this.requireSocialAccount(session);
    if (!accountId) return;
    const invite = this.invites.get(String(inviteId));
    if (!invite) return this.friendOk(session, '约战邀请已结束');
    if (invite.from !== accountId) return this.friendError(session, 'NOT_YOUR_INVITE', '不能取消对方的约战邀请');
    this.invites.delete(invite.id);
    for (const s of this.sessionsForAccount(invite.to)) {
      this.sessionSend(s, { t: 'friend_invite_result', id: invite.id, accepted: false, cancelled: true });
    }
    this.friendOk(session, '已取消约战邀请');
    this.broadcastSocial();
  }

  tick() {
    const now = this.nowMs();
    if (this.teamQueue.size >= TEAM_QUEUE.slowAt && this.queueDeadline !== null && now >= this.queueDeadline) {
      try {
        this.startTeamMatchFromQueue();
      } catch (err) {
        console.error('[matchmaking] failed to start match', err);
      }
    }
    for (const room of [...this.rooms.values()]) {
      try {
        room.tick();
      } catch (err) {
        console.error(`[room ${room.code}] tick failed`, err);
      }
    }
    this.expireInvites(now);
  }

  handle(session, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    switch (msg.t) {
      case 'play':
        this.play(session, msg.mode, msg.name);
        break;
      case 'room_create':
        this.createPrivateRoom(session, msg.mode, msg.name);
        break;
      case 'room_join':
        this.joinPrivateRoom(session, msg.code, msg.name);
        break;
      case 'room_start':
        this.startPrivateRoom(session);
        break;
      case 'leave':
        this.leave(session);
        this.sessionSend(session, { t: 'left' });
        break;
      case 'input':
        this.handleInput(session, msg);
        break;
      case 'switch': {
        const room = session.room;
        const p = session.player;
        if (room && p) room.switchWeapon(p, msg.slot);
        break;
      }
      case 'reload': {
        const p = session.player;
        if (p && session.room && session.room.phase === 'playing') p.wantReload = true;
        break;
      }
      case 'rematch': {
        const room = session.room;
        if (!room || room.phase !== 'ended') break;
        if (room.mode === 'team' && !room.privateRoom) this.requeueFromRoom(session);
        else room.startMatch();
        break;
      }
      case 'ping':
        this.sessionSend(session, { t: 'pong', c: Number(msg.c) || 0 });
        break;
      case 'social':
        if (session.account && this.accounts) this.sendSocial(session);
        else this.friendError(session, 'NOT_AUTHENTICATED', '请先登录账号');
        break;
      case 'friend_request':
        this.handleFriendRequest(session, msg.username);
        break;
      case 'friend_request_uid':
        return this.handleFriendRequestByUid(session, msg.uid);
      case 'friend_search':
        this.handleFriendSearch(session, msg.query);
        break;
      case 'friend_accept':
        return this.handleFriendAccept(session, msg.id);
      case 'friend_decline':
        return this.handleFriendDecline(session, msg.id);
      case 'friend_remove':
        return this.handleFriendRemove(session, msg.id);
      case 'friend_invite':
        this.handleFriendInvite(session, msg.to);
        break;
      case 'friend_invite_accept':
        this.handleFriendInviteAccept(session, msg.id);
        break;
      case 'friend_invite_decline':
        this.handleFriendInviteDecline(session, msg.id);
        break;
      case 'friend_invite_cancel':
        this.handleFriendInviteCancel(session, msg.id);
        break;
      default:
        break;
    }
  }

  handleInput(session, msg) {
    const room = session.room;
    const p = session.player;
    if (!room || !p || room.phase !== 'playing') return;
    const seq = Number(msg.seq);
    if (!Number.isFinite(seq) || seq <= p.lastSeq) return;
    if (p.queue.length >= 16) p.queue.splice(0, p.queue.length - 8);
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    p.queue.push({
      seq,
      forward: clamp(num(msg.forward), -1, 1),
      strafe: clamp(num(msg.strafe), -1, 1),
      yaw: wrapAngle(num(msg.yaw)),
      pitch: clamp(num(msg.pitch), -1.45, 1.45),
      jump: !!msg.jump,
      sprint: !!msg.sprint,
      crouch: !!msg.crouch,
      ads: !!msg.ads,
      adsSlow: clamp(num(msg.adsSlow) || 1, 0.35, 1),
      lean: clamp(num(msg.lean), -1, 1),
      fire: !!msg.fire,
      rtt: 0,
      dt: TICK_DT,
    });
    p.rtt = clamp(num(msg.rtt), 0, 300);
    p.lastSeq = seq;
  }

  setPresenceBroadcaster(fn) {
    this._onlineBroadcast = fn;
  }

  broadcastPresence() {
    if (this._onlineBroadcast) this._onlineBroadcast();
  }
}

// Name sanitisation is also exported for tests.
export function sanitizeName(raw) {
  let name = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) {
    const suffix = Math.floor(1000 + Math.random() * 9000);
    name = `游侠-${suffix}`;
  }
  const chars = [...name];
  if (chars.length > 12) name = chars.slice(0, 12).join('');
  return name;
}

export { Combatant };
