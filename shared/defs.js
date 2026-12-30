// Shared gameplay definitions. Imported by both the browser client and the
// authoritative Node server so movement and hit rules stay in lock-step.

export const TICK_RATE = 40;
export const TICK_DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 2; // 20 Hz snapshots

export const WORLD = {
  half: 32,
  playableHalf: 31.1,
  wallHeight: 5.4,
  wallThickness: 1.3,
};

export const PLAYER = {
  radius: 0.42,
  eyeHeight: 1.62,
  crouchEyeHeight: 1.04,
  speed: 5.7,
  sprintSpeed: 7.7,
  crouchSpeed: 3.05,
  groundAccel: 14,
  airAccel: 2.3,
  jumpVelocity: 6.35,
  gravity: 20,
  // Apex-inspired movement tech.
  slideSpeedStart: 9.9,
  slideSpeedEnd: 4.4,
  slideDuration: 0.88,
  slideCooldown: 1.05,
  slideSteerRate: 0.95,
  slideMinEntrySpeed: 6.15,
  airDrag: 0.18,
  wallJumpHorizontal: 6.6,
  wallJumpUp: 6.2,
  wallJumpCooldown: 0.3,
  // Q/E peek: sideways eye/hitbox offset, limited to the body radius so a
  // leaning player cannot put their head through a wall.
  leanOffset: 0.38,
  leanSpeed: 6.5,
};

// Energy shield sits on top of health and recharges after avoiding damage.
// The combined 175 effective HP (plus lower weapon damage) gives fights a
// noticeably longer, more readable TTK than a classic 100-HP arena shooter.
export const SHIELD = {
  max: 75,
  regenDelay: 4.5,
  regenRate: 24,
};

// Four weapon classes. Each player carries all four and can swap freely during
// a round (1-4 / Q / mouse wheel), each with its own magazine and reload state.
export const WEAPONS = [
  {
    id: 'vk7',
    name: 'VK-7',
    label: '脉冲步枪',
    cls: '突击步枪',
    color: '#ff6b4a',
    magSize: 28,
    // Fire intervals are multiples of the 40 Hz simulation tick so client-side
    // ammo prediction and server shot cadence stay in lock-step.
    fireInterval: 0.1,
    reloadTime: 1.65,
    damage: 14,
    headMultiplier: 1.6,
    range: 110,
    spread: 0.0075,
    pellets: 1,
    falloffStart: 24,
    falloffEnd: 70,
    minDamageScale: 0.7,
    recoilPitch: 0.0017,
    recoilRand: 0.0012,
    recoilYawRand: 0.0012,
    kick: 1,
    flashMul: 1,
    spreadKick: 2.6,
    adsFov: 56,
    adsSpreadMul: 0.5,
    adsMoveFactor: 0.72,
    botFireMul: 1.2,
    botBurstMin: 3,
    botBurstMax: 5,
    botPauseMin: 0.35,
    botPauseMax: 0.7,
    botSpreadMul: 2.2,
    attachments: {
      muzzle: ['none', 'compensator', 'suppressor'],
      optic: ['none', 'quick', 'precise'],
      grip: ['none', 'vertical', 'angled'],
      mag: ['none', 'extended', 'fast'],
    },
  },
  {
    id: 'c9',
    name: 'C-9',
    label: '蜂鸟冲锋枪',
    cls: '冲锋枪',
    color: '#42d7c5',
    magSize: 32,
    fireInterval: 0.075,
    reloadTime: 1.35,
    damage: 9,
    headMultiplier: 1.35,
    range: 65,
    spread: 0.012,
    pellets: 1,
    falloffStart: 11,
    falloffEnd: 36,
    minDamageScale: 0.55,
    recoilPitch: 0.0011,
    recoilRand: 0.001,
    recoilYawRand: 0.0014,
    kick: 0.72,
    flashMul: 0.82,
    spreadKick: 2.05,
    adsFov: 63,
    adsSpreadMul: 0.68,
    adsMoveFactor: 0.8,
    botFireMul: 1.25,
    botBurstMin: 4,
    botBurstMax: 7,
    botPauseMin: 0.28,
    botPauseMax: 0.56,
    botSpreadMul: 1.55,
    attachments: {
      muzzle: ['none', 'suppressor', 'compensator'],
      optic: ['none', 'quick'],
      grip: ['none', 'vertical', 'angled'],
      mag: ['none', 'extended', 'fast'],
    },
  },
  {
    id: 'lr8',
    name: 'LR-8',
    label: '长弓狙击步枪',
    cls: '狙击步枪',
    color: '#ffd38a',
    magSize: 10,
    // Bolt-action pacing: a full 1.2 seconds (48 simulation ticks) between
    // shots. The client's local fire lock uses this same value.
    fireInterval: 1.2,
    // Bolt-action: after every shot the bolt must be cycled before the next
    // round can fire. The cycle spans fireInterval (1.2s).
    boltAction: true,
    reloadTime: 2.05,
    // A body hit deals 100 damage to the shield/health pool, with no distance
    // falloff. A full 75 shield absorbs 75 and the target keeps 75 health; an
    // unshielded 100-health target dies to one body hit.
    damage: 100,
    headMultiplier: 1.9,
    range: 170,
    spread: 0.0026,
    pellets: 1,
    falloffStart: 45,
    falloffEnd: 120,
    minDamageScale: 1,
    recoilPitch: 0.0095,
    recoilRand: 0.0022,
    recoilYawRand: 0.0016,
    kick: 1.7,
    flashMul: 1.35,
    spreadKick: 6.5,
    // 6x scope relative to the 78° hip FOV (78 / 13 = 6).
    adsFov: 13,
    adsSpreadMul: 0.25,
    adsMoveFactor: 0.58,
    botFireMul: 1.4,
    botBurstMin: 1,
    botBurstMax: 2,
    botPauseMin: 0.5,
    botPauseMax: 1.0,
    botSpreadMul: 1.5,
    attachments: {
      muzzle: ['none', 'muzzleBrake', 'suppressor'],
      optic: ['none', 'precise', 'quick'],
      grip: ['none', 'vertical', 'angled'],
      mag: ['none', 'extended', 'fast'],
    },
  },
  {
    id: 'kv12',
    name: 'KV-12',
    label: '破阵霰弹枪',
    cls: '霰弹枪',
    color: '#b99cff',
    magSize: 6,
    fireInterval: 0.625,
    reloadTime: 2.2,
    damage: 9,
    headMultiplier: 1.25,
    range: 32,
    spread: 0.052,
    pellets: 8,
    falloffStart: 7,
    falloffEnd: 21,
    minDamageScale: 0.25,
    recoilPitch: 0.019,
    recoilRand: 0.004,
    recoilYawRand: 0.0035,
    kick: 2.1,
    flashMul: 1.85,
    spreadKick: 9,
    adsFov: 64,
    adsSpreadMul: 0.8,
    adsMoveFactor: 0.78,
    botFireMul: 1.55,
    botBurstMin: 1,
    botBurstMax: 1,
    botPauseMin: 0.7,
    botPauseMax: 1.15,
    botSpreadMul: 0.9,
    attachments: {
      muzzle: ['none', 'compensator'],
      optic: ['none', 'quick'],
      grip: ['none', 'angled'],
      mag: ['none', 'extended', 'fast'],
    },
  },
];

// ---------------------------------------------------------------------------
// Gunsmith attachments. Each attachment contributes multiplicative modifiers
// to the weapon's handling stats. Options are restricted per weapon through
// the `attachments` table inside each WEAPONS entry.
// ---------------------------------------------------------------------------

export const ATTACHMENT_SLOTS = [
  { id: 'muzzle', label: '枪口' },
  { id: 'optic', label: '瞄具' },
  { id: 'grip', label: '握把' },
  { id: 'mag', label: '弹匣' },
];

export const ATTACHMENTS = {
  muzzle: {
    none: { name: '无枪口', mods: {} },
    compensator: { name: '战术制退器', mods: { recoilMul: 0.82, adsSpeedMul: 0.95 } },
    muzzleBrake: { name: '重型制退器', mods: { recoilMul: 0.78, adsSpeedMul: 0.9 } },
    suppressor: { name: '消音器', mods: { flashMul: 0.35, recoilMul: 0.92, adsSpeedMul: 0.94 } },
  },
  optic: {
    none: { name: '默认瞄具', mods: {} },
    quick: { name: '快速瞄具', mods: { adsSpeedMul: 1.15, adsFovMul: 1.1, adsSpreadMul: 1.06 } },
    precise: { name: '精密瞄具', mods: { adsSpeedMul: 0.88, adsFovMul: 0.82, adsSpreadMul: 0.85, adsMoveMul: 0.92 } },
  },
  grip: {
    none: { name: '无握把', mods: {} },
    vertical: { name: '垂直握把', mods: { spreadMul: 0.85, adsSpreadMul: 0.9 } },
    angled: { name: '直角握把', mods: { adsSpeedMul: 1.08, reloadMul: 0.9 } },
  },
  mag: {
    none: { name: '标准弹匣', mods: {} },
    extended: { name: '扩容弹匣', mods: { magMul: 1.35, reloadMul: 1.12 } },
    fast: { name: '快拔弹匣', mods: { magMul: 0.85, reloadMul: 0.82 } },
  },
};

export function normalizeLoadout(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const weapon of WEAPONS) {
    const selected = source[weapon.id] && typeof source[weapon.id] === 'object' ? source[weapon.id] : {};
    out[weapon.id] = {};
    for (const slot of ATTACHMENT_SLOTS) {
      const allowed = weapon.attachments?.[slot.id];
      if (!allowed) continue;
      const choice = String(selected[slot.id] ?? 'none');
      out[weapon.id][slot.id] = allowed.includes(choice) ? choice : 'none';
    }
  }
  return out;
}

const roundStat = (value, digits = 4) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Returns a new weapon definition with the selected attachments applied.
 * Invalid / unavailable attachment ids are treated as 'none'.
 */
export function applyWeaponAttachments(weapon, selection = {}) {
  const chosen = selection && typeof selection === 'object' ? selection : {};
  const mods = {};
  const picked = {};
  for (const slot of ATTACHMENT_SLOTS) {
    const allowed = weapon.attachments?.[slot.id];
    if (!allowed) continue;
    const id = allowed.includes(chosen[slot.id]) ? chosen[slot.id] : 'none';
    picked[slot.id] = id;
    const option = ATTACHMENTS[slot.id]?.[id];
    if (!option) continue;
    for (const [key, factor] of Object.entries(option.mods || {})) {
      mods[key] = (mods[key] ?? 1) * factor;
    }
  }
  const mul = (key) => mods[key] ?? 1;
  const effective = {
    ...weapon,
    spread: Math.max(0.0002, roundStat(weapon.spread * mul('spreadMul'), 6)),
    adsSpreadMul: clamp(roundStat(weapon.adsSpreadMul * mul('adsSpreadMul'), 4), 0.02, 2),
    recoilPitch: roundStat(weapon.recoilPitch * mul('recoilMul'), 6),
    recoilRand: roundStat(weapon.recoilRand * mul('recoilMul'), 6),
    recoilYawRand: roundStat(weapon.recoilYawRand * mul('recoilMul'), 6),
    magSize: Math.max(1, Math.round(weapon.magSize * mul('magMul'))),
    reloadTime: roundStat(weapon.reloadTime * mul('reloadMul'), 3),
    adsFov: clamp(roundStat(weapon.adsFov * mul('adsFovMul'), 2), 5, 78),
    adsMoveFactor: clamp(roundStat(weapon.adsMoveFactor * mul('adsMoveMul'), 4), 0.25, 1),
    flashMul: Math.max(0.1, roundStat(weapon.flashMul * mul('flashMul'), 3)),
    // ADS transition speed is consumed by the viewmodel; the server never
    // relies on this field, but keeping it on the effective weapon lets the
    // client use exactly the same object for HUD and feedback.
    adsSpeedMul: roundStat(mul('adsSpeedMul'), 4),
    modifiers: mods,
    attachmentSelection: picked,
  };
  return effective;
}

/** Builds the four effective weapons for a loadout selection. */
export function buildLoadoutWeapons(rawLoadout) {
  const loadout = normalizeLoadout(rawLoadout);
  return WEAPONS.map((weapon) => applyWeaponAttachments(weapon, loadout[weapon.id]));
}

export const DEFAULT_LOADOUT = normalizeLoadout(null);

// Default weapon alias kept for readability in callers that only need the rifle.
export const WEAPON = WEAPONS[0];

export const BOT = {
  viewRange: 36,
  damageScale: 0.64,
  reactionMin: 0.28,
  reactionMax: 0.62,
  respawnDelay: 2.3,
  names: ['KESTREL', 'NOVA', 'MAKO', 'VESPER', 'ECHO', 'RIME', 'SABLE', 'JUNO', 'ONYX', 'LYRA'],
};

export const MATCH = {
  targetKills: 20,
  duration: 300,
  respawnDelay: 2.4,
  restartDelay: 8,
  spawnProtection: 1.6,
  maxHumans: 8,
  publicFill: 6,
};

// The game's only three online modes. The old quick-mix / private-room modes
// were removed; every player enters one of these shared matchmaking rooms.
export const MODES = {
  team: {
    id: 'team',
    name: '5V5 团队竞技',
    short: '5V5',
    teamSize: 5,
    maxHumans: 10,
    targetKills: 30,
    duration: 360,
    botFill: true,
  },
  rumble: {
    id: 'rumble',
    name: '大乱斗',
    short: 'FFA',
    maxHumans: 8,
    fillTotal: 6,
    targetKills: 20,
    duration: 300,
    botFill: true,
  },
  duel: {
    id: 'duel',
    name: '单挑 1V1',
    short: '1V1',
    maxHumans: 2,
    targetKills: 10,
    duration: 240,
    botFill: false,
  },
};

// 5V5 matchmaking: a countdown starts at two players. Once a fourth player
// joins, the countdown is replaced by a shorter one-minute timer.
export const TEAM_QUEUE = {
  slowAt: 2,
  fastAt: 4,
  slowMs: 5 * 60 * 1000,
  fastMs: 60 * 1000,
  maxMatchHumans: 10,
  maxQueued: 40,
  friendInviteTtlMs: 60 * 1000,
};

export const PALETTES = [
  { name: 'coral', body: '#ff6b4a', soft: '#ffb199' },
  { name: 'mint', body: '#43d9c0', soft: '#a2f4e6' },
  { name: 'amber', body: '#ffc247', soft: '#ffe2a3' },
  { name: 'violet', body: '#9f8cff', soft: '#d3c9ff' },
  { name: 'sky', body: '#58b7ff', soft: '#b6dfff' },
  { name: 'rose', body: '#ff7eb6', soft: '#ffc2dc' },
  { name: 'lime', body: '#b8e35a', soft: '#e0f4aa' },
  { name: 'ice', body: '#e8edf7', soft: '#ffffff' },
];

// Boxes are defined for one quadrant and rotated around the origin four times.
// Rotational symmetry keeps every corner of the arena equally fair while the
// resulting pinwheel layout still feels hand-made rather than mirrored.
const QUADRANT = [
  { tag: 'innerA', cx: 8.2, cz: 4.8, sx: 5.6, sz: 1.3, h: 2.7, style: 'ivory' },
  { tag: 'innerB', cx: 4.8, cz: 8.2, sx: 1.3, sz: 5.6, h: 2.7, style: 'ivory' },
  // Offset toward +Z so the four long walls form a pinwheel with open lanes on
  // the cardinal axes. Spawns looking toward the centre get a clean sightline.
  { tag: 'long', cx: 15.2, cz: 7.4, sx: 1.4, sz: 9.4, h: 3.6, style: 'slate' },
  { tag: 'crate', cx: 14.6, cz: 10.6, sx: 2.2, sz: 2.2, h: 2.3, style: 'crate' },
  { tag: 'low', cx: 22.6, cz: 9.2, sx: 5.0, sz: 1.25, h: 1.25, style: 'low' },
  { tag: 'block', cx: 25.2, cz: 25.2, sx: 4.7, sz: 4.7, h: 4.4, style: 'block' },
  { tag: 'crateAlt', cx: 8.4, cz: 22.2, sx: 2.0, sz: 2.0, h: 1.9, style: 'mint' },
  { tag: 'lowBar', cx: 17.2, cz: 22.4, sx: 1.2, sz: 4.8, h: 1.25, style: 'low' },
];

function buildArenaBoxes() {
  const boxes = [];
  let id = 0;
  const add = (b) => {
    boxes.push({
      id: id++,
      tag: b.tag,
      style: b.style,
      cx: round(b.cx),
      cz: round(b.cz),
      sx: round(b.sx),
      sz: round(b.sz),
      h: round(b.h),
      minX: round(b.cx - b.sx / 2),
      maxX: round(b.cx + b.sx / 2),
      minZ: round(b.cz - b.sz / 2),
      maxZ: round(b.cz + b.sz / 2),
    });
  };

  // Central landmark tower.
  add({ tag: 'tower', style: 'tower', cx: 0, cz: 0, sx: 4.2, sz: 4.2, h: 6.2 });

  for (let rot = 0; rot < 4; rot++) {
    for (const src of QUADRANT) {
      let cx = src.cx;
      let cz = src.cz;
      let sx = src.sx;
      let sz = src.sz;
      for (let i = 0; i < rot; i++) {
        const nx = -cz;
        const nz = cx;
        cx = nx;
        cz = nz;
        const nsx = sz;
        sz = sx;
        sx = nsx;
      }
      add({ ...src, cx, cz, sx, sz });
    }
  }
  return boxes;
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Maps
//
// Every map shares the same outer arena bounds and run-time rules, but owns
// its collision boxes, spawn points, look and name. The server picks one map
// at match start and broadcasts it; clients use the same shared geometry for
// prediction and for building the scene. Keeping the data here means collision
// and visuals can never drift apart.
// ---------------------------------------------------------------------------

// Twelve spawn points, all clear of geometry, generated with the same rotational
// symmetry for every layout. Every spawn faces roughly toward the centre.
function buildSpawnRing(seeds) {
  const spawns = [];
  for (const [sx, sz] of seeds) {
    let x = sx;
    let z = sz;
    for (let rot = 0; rot < 4; rot++) {
      const r = Math.hypot(x, z);
      spawns.push({
        x: round(x),
        z: round(z),
        yaw: round(Math.atan2(x / r, z / r)),
      });
      const nx = -z;
      z = x;
      x = nx;
    }
  }
  return spawns;
}

const SPAWN_SEEDS = [
  [27.4, 0],
  [28, 16.2],
  [13.8, 29.5],
];

/** Build a box template set with four-fold rotational symmetry. */
function buildSymmetricalBoxes(center, quadrant) {
  const boxes = [];
  let id = 0;
  const add = (b) => {
    boxes.push({
      id: id++,
      tag: b.tag || b.style || 'cover',
      style: b.style || 'slate',
      cx: round(b.cx),
      cz: round(b.cz),
      sx: round(b.sx),
      sz: round(b.sz),
      h: round(b.h),
      minX: round(b.cx - b.sx / 2),
      maxX: round(b.cx + b.sx / 2),
      minZ: round(b.cz - b.sz / 2),
      maxZ: round(b.cz + b.sz / 2),
    });
  };
  for (const src of center) add(src);
  for (let rot = 0; rot < 4; rot++) {
    for (const src of quadrant) {
      let cx = src.cx;
      let cz = src.cz;
      let sx = src.sx;
      let sz = src.sz;
      for (let i = 0; i < rot; i++) {
        const nx = -cz;
        const nz = cx;
        cx = nx;
        cz = nz;
        const nsx = sz;
        sz = sx;
        sx = nsx;
      }
      add({ ...src, cx, cz, sx, sz });
    }
  }
  return boxes;
}

export const ARENA = {
  id: 'arena',
  name: '裂境竞技场',
  subtitle: 'PINWHEEL',
  description: '风车形掩体环绕中央信标塔，经典的四向对称战场。',
  theme: {
    clear: '#050819', fog: '#6b4a79', fogNear: 64, fogFar: 185,
    sun: '#ffd8b4', hemiSky: '#a9c2ff', hemiGround: '#49344c', fill: '#86a2ff',
    floorA: [36, 48, 72], floorB: [28, 38, 59], accent: '#ff8968',
    wall: '#283a54', wallMid: '#3c5678', trim: '#efe4d3', slab: '#0a0f1c',
    glow: '#ffcf9e', ink: '#111a2c',
  },
  boxes: buildArenaBoxes(),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

// Crossfire: low rails cut across the centre while tall containers frame the
// long lanes. Rotational symmetry keeps all four corners equally viable.
const CROSSFIRE = {
  id: 'crossfire',
  name: '十字火线',
  subtitle: 'CROSSFIRE',
  description: '低矮掩体切割中路，长短交替的火力走廊。',
  theme: {
    clear: '#041017', fog: '#31566b', fogNear: 58, fogFar: 178,
    sun: '#bfeee8', hemiSky: '#8fd4e0', hemiGround: '#233b3d', fill: '#6cb8c8',
    floorA: [30, 55, 65], floorB: [21, 39, 48], accent: '#57e3ce',
    wall: '#1d4650', wallMid: '#2f6c76', trim: '#dff4e8', slab: '#061217',
    glow: '#8bf8e8', ink: '#0a1b21',
  },
  boxes: buildSymmetricalBoxes(
    [{ tag: 'crossTower', style: 'tower', cx: 0, cz: 0, sx: 3.2, sz: 3.2, h: 5.0 }],
    [
      { tag: 'lowRail', style: 'low', cx: 7.5, cz: 2.5, sx: 5.6, sz: 1.2, h: 1.3 },
      { tag: 'longSlate', style: 'slate', cx: 14, cz: 5.5, sx: 1.25, sz: 8, h: 3.4 },
      { tag: 'midCrate', style: 'crate', cx: 20, cz: 4.5, sx: 2.2, sz: 2.3, h: 2.2 },
      { tag: 'innerRail', style: 'low', cx: 8.5, cz: 17, sx: 7, sz: 1.2, h: 1.3 },
      { tag: 'sideSlate', style: 'slate', cx: 21.5, cz: 17, sx: 1.3, sz: 7.5, h: 3.4 },
      { tag: 'cornerBlock', style: 'block', cx: 24.5, cz: 24, sx: 4.4, sz: 4.4, h: 4.2 },
      { tag: 'mintCrate', style: 'mint', cx: 5.5, cz: 24, sx: 2.2, sz: 2.2, h: 2.0 },
      { tag: 'backRail', style: 'low', cx: 14.5, cz: 24.5, sx: 1.2, sz: 5.2, h: 1.25 },
    ],
  ),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

// Bastion: a heavy central keep, paired columns and short fortified lanes.
const BASTION = {
  id: 'bastion',
  name: '四象堡垒',
  subtitle: 'BASTION',
  description: '中央堡垒与四角高墙，近距离巷战和绕点的主场。',
  theme: {
    clear: '#100c07', fog: '#5c4736', fogNear: 52, fogFar: 172,
    sun: '#ffd9a6', hemiSky: '#e0c9a2', hemiGround: '#493720', fill: '#c7965a',
    floorA: [57, 47, 38], floorB: [39, 32, 26], accent: '#ffb24d',
    wall: '#4c4034', wallMid: '#6b5840', trim: '#f4e8d0', slab: '#14100a',
    glow: '#ffd38c', ink: '#1d1710',
  },
  boxes: buildSymmetricalBoxes(
    [{ tag: 'keep', style: 'tower', cx: 0, cz: 0, sx: 5.2, sz: 5.2, h: 5.6 }],
    [
      { tag: 'column', style: 'slate', cx: 8.5, cz: 5.5, sx: 2.0, sz: 2.0, h: 3.8 },
      { tag: 'keepWall', style: 'ivory', cx: 13.5, cz: 5.6, sx: 7, sz: 1.2, h: 2.6 },
      { tag: 'lowLane', style: 'low', cx: 6.5, cz: 12.5, sx: 1.2, sz: 7.5, h: 1.25 },
      { tag: 'midCrate', style: 'crate', cx: 16, cz: 13, sx: 2.8, sz: 2.8, h: 2.4 },
      { tag: 'sideWall', style: 'slate', cx: 21, cz: 10, sx: 1.4, sz: 8, h: 3.8 },
      { tag: 'southRail', style: 'low', cx: 8, cz: 21, sx: 6.5, sz: 1.2, h: 1.3 },
      { tag: 'cornerBlock', style: 'block', cx: 24, cz: 22, sx: 4.2, sz: 4.2, h: 4.3 },
      { tag: 'backCrate', style: 'crate', cx: 13.5, cz: 26, sx: 2.0, sz: 2.0, h: 1.9 },
    ],
  ),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

// Foundry: offset shipping containers form a ring of covered passages around
// a compact central furnace stack.
const FOUNDRY = {
  id: 'foundry',
  name: '熔炉工厂',
  subtitle: 'FOUNDRY',
  description: '集装箱与管线围成的工业迷宫，长枪与霰弹枪都有舞台。',
  theme: {
    clear: '#120706', fog: '#5e3431', fogNear: 55, fogFar: 174,
    sun: '#ffc3a4', hemiSky: '#e0b5a4', hemiGround: '#44231f', fill: '#d67c5f',
    floorA: [57, 44, 39], floorB: [39, 30, 27], accent: '#ff6f4d',
    wall: '#463b36', wallMid: '#665047', trim: '#eadbd0', slab: '#160c09',
    glow: '#ff9b6a', ink: '#1a100d',
  },
  boxes: buildSymmetricalBoxes(
    [{ tag: 'furnace', style: 'tower', cx: 0, cz: 0, sx: 3.4, sz: 3.4, h: 4.6 }],
    [
      { tag: 'container', style: 'slate', cx: 10.5, cz: 4.5, sx: 10, sz: 2.8, h: 3.5 },
      { tag: 'pipeRail', style: 'low', cx: 4.2, cz: 13.5, sx: 1.2, sz: 7, h: 1.3 },
      { tag: 'crateStack', style: 'crate', cx: 16.5, cz: 10.5, sx: 3.0, sz: 3.0, h: 2.5 },
      { tag: 'shipping', style: 'slate', cx: 23, cz: 14.5, sx: 2.8, sz: 8.2, h: 3.8 },
      { tag: 'southRail', style: 'low', cx: 16.5, cz: 24, sx: 8, sz: 1.2, h: 1.25 },
      { tag: 'mintBox', style: 'mint', cx: 8, cz: 23.5, sx: 2.4, sz: 2.4, h: 2.2 },
      { tag: 'cornerBlock', style: 'block', cx: 27, cz: 26, sx: 4.0, sz: 4.0, h: 4.2 },
    ],
  ),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

// Mirror: an airy grid of tall columns and thin reflective ribbons; the long
// low walls create the map's signature sightlines.
const MIRROR = {
  id: 'mirror',
  name: '镜廊迷城',
  subtitle: 'MIRROR',
  description: '镜面柱廊与错落矮墙，纵横交错的中距离对枪线。',
  theme: {
    clear: '#090616', fog: '#49355f', fogNear: 60, fogFar: 182,
    sun: '#e3cfff', hemiSky: '#b8a2e8', hemiGround: '#36294c', fill: '#8e73d6',
    floorA: [45, 39, 67], floorB: [32, 27, 48], accent: '#b28cff',
    wall: '#372f58', wallMid: '#51457c', trim: '#eee6ff', slab: '#0c0918',
    glow: '#d2b9ff', ink: '#161027',
  },
  boxes: buildSymmetricalBoxes(
    [{ tag: 'mirrorPlinth', style: 'low', cx: 0, cz: 0, sx: 5, sz: 5, h: 1.4 }],
    [
      { tag: 'pillarA', style: 'slate', cx: 7, cz: 7, sx: 1.5, sz: 1.5, h: 4.6 },
      { tag: 'ribbon', style: 'ivory', cx: 13.5, cz: 5, sx: 9, sz: 1.1, h: 2.8 },
      { tag: 'pillarB', style: 'slate', cx: 19, cz: 4.5, sx: 1.3, sz: 1.3, h: 4.6 },
      { tag: 'longLow', style: 'low', cx: 7, cz: 16, sx: 1.2, sz: 10, h: 1.25 },
      { tag: 'midCrate', style: 'crate', cx: 14, cz: 15.5, sx: 2.6, sz: 2.6, h: 2.3 },
      { tag: 'mintCrate', style: 'mint', cx: 23, cz: 13, sx: 2.4, sz: 2.4, h: 2.1 },
      { tag: 'eastWall', style: 'slate', cx: 20.5, cz: 22, sx: 7, sz: 1.3, h: 3.6 },
      { tag: 'backLow', style: 'low', cx: 6.5, cz: 24, sx: 5, sz: 1.2, h: 1.3 },
      { tag: 'cornerBlock', style: 'block', cx: 27.5, cz: 25.5, sx: 3.5, sz: 3.5, h: 4.0 },
    ],
  ),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

// Terrace: a more open garden courtyard with a low cross at its heart, evenly
// spaced pillars, and shorter cover pieces for fluid rotations.
const TERRACE = {
  id: 'terrace',
  name: '穹顶花园',
  subtitle: 'TERRACE',
  description: '开阔庭院与环绕立柱，轻巧低墙带来从容的换位空间。',
  theme: {
    clear: '#05110e', fog: '#2c4d45', fogNear: 62, fogFar: 186,
    sun: '#d4f4c8', hemiSky: '#a5dfc4', hemiGround: '#284237', fill: '#6db59a',
    floorA: [36, 57, 48], floorB: [25, 41, 35], accent: '#7be58a',
    wall: '#284a42', wallMid: '#3a6c5e', trim: '#e6f4e7', slab: '#081410',
    glow: '#a5ffbd', ink: '#0d1e18',
  },
  boxes: buildSymmetricalBoxes(
    [
      { tag: 'crossA', style: 'low', cx: 0, cz: 0, sx: 5, sz: 1.2, h: 1.3 },
      { tag: 'crossB', style: 'low', cx: 0, cz: 0, sx: 1.2, sz: 5, h: 1.3 },
    ],
    [
      { tag: 'pillar', style: 'slate', cx: 8, cz: 8, sx: 1.6, sz: 1.6, h: 3.8 },
      { tag: 'gardenWall', style: 'ivory', cx: 14, cz: 6, sx: 6.5, sz: 1.2, h: 2.5 },
      { tag: 'lowLane', style: 'low', cx: 5.5, cz: 15, sx: 1.2, sz: 7, h: 1.25 },
      { tag: 'midCrate', style: 'crate', cx: 17, cz: 16, sx: 2.8, sz: 2.8, h: 2.4 },
      { tag: 'eastWall', style: 'slate', cx: 24, cz: 14, sx: 1.4, sz: 8.5, h: 3.5 },
      { tag: 'southRail', style: 'low', cx: 12, cz: 23, sx: 9, sz: 1.2, h: 1.3 },
      { tag: 'cornerBlock', style: 'block', cx: 22, cz: 26, sx: 4.2, sz: 4.2, h: 4.2 },
      { tag: 'frontCrate', style: 'crate', cx: 26.5, cz: 5.5, sx: 2.2, sz: 2.2, h: 2.1 },
    ],
  ),
  spawns: buildSpawnRing(SPAWN_SEEDS),
};

/** Every playable map. `getMap` never throws so stale ids fall back safely. */
export const MAPS = [ARENA, CROSSFIRE, BASTION, FOUNDRY, MIRROR, TERRACE];
export const DEFAULT_MAP_ID = ARENA.id;
const MAP_BY_ID = new Map(MAPS.map((map) => [map.id, map]));

export function getMap(id) {
  return MAP_BY_ID.get(String(id ?? '')) || ARENA;
}

/** Pick a random map id server-side; optionally avoid repeating the last one. */
export function randomMapId(random = Math.random, avoidId = null) {
  let pool = MAPS;
  if (avoidId && MAPS.length > 1) pool = MAPS.filter((map) => map.id !== avoidId);
  const pick = pool[Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)))];
  return pick.id;
}

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

// Combat vision cone: half-angles from the camera's forward axis (degrees).
// Static scene meshes and remote players outside this cone stop rendering
// (their data / animation / network state is kept), and a soft tunnel-vision
// mask darkens the world outside the cone. The first-person weapon and HUD are
// drawn separately and are not affected.
export const VISION_CONE = {
  horizontalHalfAngle: 45,
  verticalHalfAngle: 32,
};

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrapAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}
