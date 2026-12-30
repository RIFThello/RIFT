import * as THREE from '/vendor/three.module.min.js';
import {
  TICK_DT,
  WEAPON,
  WEAPONS,
  ARENA,
  getMap as mapById,
  SHIELD,
  PLAYER,
  MODES,
  PALETTES,
  ATTACHMENTS,
  ATTACHMENT_SLOTS,
  normalizeLoadout,
  buildLoadoutWeapons,
  clamp,
  wrapAngle,
} from '/shared/defs.js';
import { stepPlayer, hasLineOfSight } from '/shared/sim.js';
import { createArenaEngine } from './world.js';
import { Avatar } from './avatar.js';
import { SoundSystem } from './audio.js';

// ---------------------------------------------------------------------------
// DOM handles and small helpers
// ---------------------------------------------------------------------------

const canvas = document.getElementById('game-canvas');
const el = {};
for (const node of document.querySelectorAll('[id]')) {
  el[node.id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = node;
}
el.hudTimer = document.querySelector('.hud-timer');
el.healthPanel = document.querySelector('.health-panel');
el.ammoPanel = document.querySelector('.ammo-panel');
el.resultCard = document.querySelector('.result-card');
const MODE_BUTTONS = { team: el.btnModeTeam, rumble: el.btnModeRumble, duel: el.btnModeDuel };

const r4 = (n) => Math.round(n * 10000) / 10000;
const clamp01 = (n) => clamp(n, 0, 1);
const pad2 = (n) => String(n).padStart(2, '0');
const formatTime = (seconds) => {
  const total = Math.max(0, Math.ceil(seconds));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
};
const textCache = new WeakMap();
function setText(node, value) {
  if (!node) return;
  const text = String(value);
  if (textCache.get(node) !== text) {
    node.textContent = text;
    textCache.set(node, text);
  }
}
function toggleHidden(node, hidden) {
  if (node && node.hidden !== hidden) node.hidden = hidden;
}
function paletteAt(index) {
  const n = PALETTES.length;
  return PALETTES[((Number(index) | 0) % n + n) % n];
}
function paletteOf(id) {
  const member = S.roster.get(id);
  return paletteAt(member ? member.palette : 0);
}
function nameOf(id, fallback = '对手') {
  return S.roster.get(id)?.name || fallback;
}
function modeOf(id) {
  return MODES[id] || MODES.team;
}
function teamName(team) {
  return team === 1 ? 'BRAVO' : 'ALPHA';
}
function displayModeName() {
  return S.friendDuel ? '好友单挑 1V1' : modeOf(S.mode).name;
}
function showFatal(title, message) {
  const overlay = document.getElementById('fatal');
  if (!overlay) return;
  const t = document.getElementById('fatal-title');
  const m = document.getElementById('fatal-message');
  if (t) t.textContent = title;
  if (m) m.textContent = message;
  overlay.hidden = false;
}

// ---------------------------------------------------------------------------
// Engine, audio and network bootstrapping
// ---------------------------------------------------------------------------

let engine;
try {
  engine = createArenaEngine(canvas);
} catch (err) {
  console.error('[RIFT] WebGL init failed', err);
  showFatal('无法启动 3D 战场', '当前浏览器或显卡驱动未能启用 WebGL。请更新浏览器/显卡驱动，或在 Chrome、Edge 中打开硬件加速后重试。');
  throw err;
}
const audio = new SoundSystem();
const camera = engine.camera;
const INTERP_DELAY = 105; // ms of interpolation buffer for remote players
const CALLSIGNS = ['夜航', '赤隼', '零度', '逐光', '白鸦', '北辰', '孤星', '疾风', 'KESTREL', 'NOVA', 'MAKO', 'ECHO', 'VESPER', 'RIME', 'ORBIT', 'LYNX', 'ONYX', 'SABLE'];
const WEAPON_SVG = '<svg viewBox="0 0 30 14" aria-hidden="true"><path d="M1 6h15l2-3h5v3h5v2h-6l-1 2h-3l-1-2H9l-1 3H5l1-3H1V6Z" fill="currentColor"/></svg>';
const TOUCH_QUERY = typeof window.matchMedia === 'function' ? window.matchMedia('(hover: none) and (pointer: coarse)') : null;
let touchQueryOverride = null;
try {
  touchQueryOverride = new URLSearchParams(location.search).get('touch');
} catch {
  /* ignore */
}
const TOUCH_DEVICE = touchQueryOverride === '0'
  ? false
  : touchQueryOverride === '1'
    || !!(TOUCH_QUERY && TOUCH_QUERY.matches)
    || /Android/i.test(navigator.userAgent || '');

let net = null;

const S = {
  view: 'home',
  room: null,
  you: null,
  roster: new Map(),
  mode: 'team',
  mapId: ARENA.id,
  phase: 'idle',
  targetKills: MODES.team.targetKills,
  timeLeft: MODES.team.duration,
  teamScores: [0, 0],
  online: 0,
  account: null,
  authToken: null,
  authMode: 'login',
  authBusy: false,
  authPendingAction: null,
  authTimer: 0,
  social: { friends: [], incoming: [], outgoing: [], invite: null, incomingInvite: null },
  friendSearch: { query: '', results: [] },
  friendUidPending: false,
  queue: null,
  queuePlayersKey: '',
  roomPanelMode: null,
  roomBusy: null,
  roomTimer: 0,
  roomInviteUrl: '',
  roomWaitKey: '',
  autoJoinRoom: null,
  serverInfo: null,
  phoneCooldownUntil: 0,
  phoneBusy: false,
  inviteActionPending: false,
  friendDuel: false,
  joining: false,
  joinMode: null,
  pendingJoin: null,
  joinTimer: 0,
  serverPlayers: new Map(),
  latestSnap: null,
  me: null,
  localAmmo: WEAPON.magSize,
  lastSnapAmmo: WEAPON.magSize,
  lastSnapReload: 0,
  lastSnapSlot: 0,
  weaponSlot: 0,
  loadout: normalizeLoadout(null),
  weapons: buildLoadoutWeapons(null),
  loadoutWeapon: 0,
  styledSlot: -1,
  switchLockUntil: 0,
  lastSwitchAt: -9999,
  lastLocalShotAt: -9999,
  boltUntil: 0,
  boltDuration: 0,
  boltPendingSeq: 0,
  leanSmooth: 0,
  pred: null,
  predReady: false,
  pending: [],
  seq: 0,
  ack: 0,
  yaw: 0,
  pitch: 0,
  snapYawNext: true,
  awaitingStartSnap: false,
  keys: Object.create(null),
  touchActive: TOUCH_DEVICE,
  touchShown: false,
  touchForward: 0,
  touchStrafe: 0,
  touchSprint: false,
  touchCrouch: false,
  touchLeanLeft: false,
  touchLeanRight: false,
  jumpQueued: false,
  mouseDown: false,
  adsHeld: false,
  firing: false,
  nextLocalShotAt: 0,
  inputAcc: 0,
  mouseDX: 0,
  mouseDY: 0,
  pointerLocked: false,
  hasLocked: false,
  lockPending: false,
  engaged: false,
  paused: false,
  scoreboardHeld: false,
  resultOpen: false,
  resultDeadline: 0,
  lastOver: null,
  latency: 0,
  pingShown: -1,
  sensitivity: 1,
  localReloadUntil: 0,
  killedBy: null,
  prevAlive: true,
  deathT: 0,
  spreadKick: 0,
  camKick: 0,
  camRoll: 0,
  landDip: 0,
  eyeSmooth: PLAYER.eyeHeight,
  slideSmooth: 0,
  adsSmooth: 0,
  prevSliding: false,
  prevGrounded: true,
  bobTime: 0,
  moveAmt: 0,
  corrX: 0,
  corrZ: 0,
  damageFlash: 0,
  hurtFlash: 0,
  hurtAngle: 0,
  lowHpShown: false,
  actors: new Map(),
  reloadHintText: '',
  reloadHintClass: '',
  respawnShown: false,
  protectShown: false,
  hitTimeout: 0,
};

class NetClient {
  constructor() {
    this.ws = null;
    this.retryTimer = 0;
    this.delay = 1200;
    this.closedByUs = false;
  }
  isOpen() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }
  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(this.retryTimer);
    this.closedByUs = false;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try {
      ws = new WebSocket(`${proto}//${location.host}/ws`);
    } catch (err) {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.delay = 1200;
      onSocketOpen();
    });
    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg && typeof msg === 'object') handleMessage(msg);
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      onSocketClose();
      this.scheduleReconnect();
    });
    ws.addEventListener('error', () => {
      // The close event that follows handles cleanup and retries.
    });
  }
  scheduleReconnect() {
    if (this.closedByUs) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(6000, this.delay * 1.6);
  }
  send(payload) {
    if (!this.isOpen()) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }
}

function ensureNameFromInput() {
  let name = el.callsign.value.replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) {
    name = randomCallsign();
    el.callsign.value = name;
  }
  if ([...name].length > 12) name = [...name].slice(0, 12).join('');
  S.name = name;
  try {
    localStorage.setItem('rift.name', name);
  } catch {
    /* storage may be unavailable */
  }
  return name;
}

function randomCallsign() {
  const word = CALLSIGNS[Math.floor(Math.random() * CALLSIGNS.length)];
  const number = 10 + Math.floor(Math.random() * 90);
  return `${word}-${number}`;
}

function showToast(message, type = 'info', duration = 2800) {
  if (!el.toastStack) return;
  while (el.toastStack.children.length >= 3) el.toastStack.firstElementChild.remove();
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const dot = document.createElement('span');
  dot.className = 'toast-dot';
  const text = document.createElement('span');
  text.textContent = message;
  toast.append(dot, text);
  el.toastStack.append(toast);
  setTimeout(() => {
    toast.classList.add('out');
    setTimeout(() => toast.remove(), 280);
  }, duration);
}

// ---------------------------------------------------------------------------
// Pointer lock and joining
// ---------------------------------------------------------------------------

let touchMovePointerId = null;
let touchLookPointerId = null;
let touchMoveOriginX = 0;
let touchMoveOriginY = 0;
let touchLookLastX = 0;
let touchLookLastY = 0;
const touchHoldResetters = new Set();
const TOUCH_LOOK_MULTIPLIER = 1.35;

function touchInputAllowed() {
  return !!(S.touchActive && S.pointerLocked && S.engaged && S.view === 'combat' && S.phase === 'playing' && !S.resultOpen && el.pause.hidden && el.focusCurtain.hidden);
}

function resetTouchInputs() {
  S.touchForward = 0;
  S.touchStrafe = 0;
  S.touchSprint = false;
  S.touchCrouch = false;
  S.touchLeanLeft = false;
  S.touchLeanRight = false;
  S.firing = false;
  S.adsHeld = false;
  touchMovePointerId = null;
  touchLookPointerId = null;
  for (const reset of touchHoldResetters) reset();
  if (el.touchMoveZone) el.touchMoveZone.classList.remove('active');
  if (el.touchStick) {
    el.touchStick.style.left = '';
    el.touchStick.style.top = '';
  }
  if (el.touchStickKnob) el.touchStickKnob.style.transform = '';
  for (const button of document.querySelectorAll('.touch-btn.active')) button.classList.remove('active');
}

function engageTouchCombat() {
  if (S.view !== 'combat' || S.phase !== 'playing' || S.resultOpen) return false;
  S.hasLocked = true;
  S.lockPending = false;
  S.pointerLocked = true; // Virtual lock: touch mode has no OS pointer lock.
  S.paused = false;
  S.engaged = true;
  S.inputAcc = 0;
  S.keys = Object.create(null);
  S.jumpQueued = false;
  resetTouchInputs();
  hideFocusCurtain();
  toggleHidden(el.pause, true);
  audio.unlock();
  updateTouchVisibility();
  return true;
}

function engageCombat() {
  audio.unlock();
  if (S.touchActive) return engageTouchCombat();
  if (!requestLockNow()) {
    showToast('当前环境不支持鼠标锁定，请使用电脑端 Chrome / Edge 游玩', 'error');
    return false;
  }
  return true;
}

function updateTouchVisibility() {
  if (!S.touchActive) return;
  const show = touchInputAllowed() && S.prevAlive && !S.paused;
  if (show === S.touchShown) return;
  S.touchShown = show;
  if (el.touchControls) {
    el.touchControls.hidden = !show;
    el.touchControls.setAttribute('aria-hidden', String(!show));
  }
  document.body.classList.toggle('touch-playing', show);
  if (!show) resetTouchInputs();
}

function applyLookDelta(mx, my, isTouch = false) {
  // Scale look speed with the current zoom so aiming stays predictable in ADS.
  // Full 6x zoom needs correspondingly slower look speed or small movements
  // would overshoot distant targets.
  const zoomScale = clamp(camera.fov / 78, 0.12, 1.1);
  const unit = 0.0022 * S.sensitivity * zoomScale * (isTouch ? TOUCH_LOOK_MULTIPLIER : 1);
  S.yaw = wrapAngle(S.yaw - mx * unit);
  S.pitch = clamp(S.pitch - my * unit, -1.45, 1.45);
  S.mouseDX += mx;
  S.mouseDY += my;
}

function requestLockNow() {
  if (S.touchActive) return engageTouchCombat();
  if (document.pointerLockElement === canvas) {
    S.pointerLocked = true;
    return true;
  }
  if (typeof canvas.requestPointerLock !== 'function') return false;
  S.lockPending = true;
  try {
    const result = canvas.requestPointerLock();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        S.lockPending = false;
      });
    }
    return true;
  } catch {
    S.lockPending = false;
    return false;
  }
}

function releasePointerLock() {
  S.lockPending = false;
  if (document.pointerLockElement === canvas) {
    try {
      document.exitPointerLock();
    } catch {
      /* ignore */
    }
  }
}

function onPointerLockChange() {
  if (S.touchActive) return;
  const locked = document.pointerLockElement === canvas;
  S.pointerLocked = locked;
  if (locked) {
    S.lockPending = false;
    S.hasLocked = true;
    if (S.view === 'combat' && S.phase === 'playing' && !S.resultOpen) {
      S.paused = false;
      S.engaged = true;
      S.firing = false;
      S.adsHeld = false;
      S.inputAcc = 0;
      S.keys = Object.create(null);
      S.jumpQueued = false;
      toggleHidden(el.focusCurtain, true);
      toggleHidden(el.pause, true);
      if (S.me) S.localReloadUntil = 0;
      audio.unlock();
    }
  } else {
    S.engaged = false;
    S.firing = false;
    S.adsHeld = false;
    S.keys = Object.create(null);
    S.inputAcc = 0;
    S.jumpQueued = false;
    if (S.view === 'combat' && S.hasLocked && S.phase === 'playing' && !S.resultOpen) {
      showPauseMenu();
    }
  }
}

function showPauseMenu() {
  S.paused = true;
  S.engaged = false;
  S.firing = false;
  if (S.touchActive) {
    S.pointerLocked = false;
    resetTouchInputs();
    updateTouchVisibility();
  }
  toggleHidden(el.focusCurtain, true);
  toggleHidden(el.scoreboard, true);
  toggleHidden(el.hud, false);
  toggleHidden(el.pause, false);
  setText(el.pauseMode, modeOf(S.mode).name);
}

function closePauseMenu() {
  S.paused = false;
  toggleHidden(el.pause, true);
}

function showFocusCurtain() {
  S.engaged = false;
  S.paused = false;
  if (S.touchActive) resetTouchInputs();
  toggleHidden(el.pause, true);
  toggleHidden(el.focusCurtain, false);
}

function hideFocusCurtain() {
  toggleHidden(el.focusCurtain, true);
}

function setBusy(busy, mode = null) {
  S.joining = busy;
  S.joinMode = busy ? mode : null;
  for (const [id, btn] of Object.entries(MODE_BUTTONS)) {
    if (!btn) continue;
    btn.disabled = busy;
    const label = btn.querySelector('.mode-info strong');
    setText(label, busy && mode === id ? '正在进入…' : btn.dataset.title || modeOf(id).short);
  }
}

function beginPlay(mode) {
  if (S.joining || S.queue) return;
  ensureNameFromInput();
  audio.unlock();
  audio.ui();
  // 5V5 queues in the lobby and duel shows a waiting room; both later present
  // the click-to-engage curtain. Only rumble enters the fight immediately.
  if (mode === 'rumble') requestLockNow();
  S.pendingJoin = { t: 'play', mode, name: S.name, loadout: S.loadout };
  if (net.isOpen()) {
    sendPendingJoin();
  } else {
    setBusy(true, mode);
    net.connect();
    showToast('正在连接服务器…');
    armJoinTimeout();
  }
}

function armJoinTimeout() {
  clearTimeout(S.joinTimer);
  S.joinTimer = setTimeout(() => {
    if (!S.joining) return;
    S.pendingJoin = null;
    setBusy(false);
    showToast('连接超时，请检查网络后重试', 'error');
    if (S.view === 'home') releasePointerLock();
  }, 6000);
}

function sendPendingJoin() {
  if (!S.pendingJoin) return;
  if (!net.isOpen()) {
    net.connect();
    return;
  }
  const payload = { ...S.pendingJoin, loadout: S.loadout };
  S.pendingJoin = null;
  setBusy(true, payload.mode || 'team');
  net.send(payload);
  armJoinTimeout();
}

// ---------------------------------------------------------------------------
// Room-code multiplayer (5V5 team + rumble)
// ---------------------------------------------------------------------------

function normalizeRoomCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{5}$/.test(code) ? code : null;
}

/**
 * Accepts either a short 5-char room code (for the current server) or an
 * invitation: "http://host:port/?room=CODE", "host:port#CODE".
 * Remote invitations return the URL of the host's game page; opening it loads
 * the game from the host server and the `?room=` parameter auto-joins.
 */
function parseRoomInvite(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const code = normalizeRoomCode(url.searchParams.get('room'));
      if (!code) return null;
      if (url.protocol === location.protocol && url.host.toLowerCase() === location.host.toLowerCase()) {
        return { code, remoteUrl: null };
      }
      return { code, remoteUrl: `${url.protocol}//${url.host}/?room=${encodeURIComponent(code)}` };
    } catch {
      return null;
    }
  }
  const short = /^((?:\[[0-9a-fA-F:]+\])|[A-Za-z0-9.\-]+):(\d{1,5})#([A-Za-z0-9]{5})$/.exec(text);
  if (short) {
    const port = Number(short[2]);
    const code = normalizeRoomCode(short[3]);
    if (!code || port < 1 || port > 65535) return null;
    return { code, remoteUrl: `http://${short[1]}:${port}/?room=${encodeURIComponent(code)}` };
  }
  const code = normalizeRoomCode(text);
  return code ? { code, remoteUrl: null } : null;
}

function roomInviteUrl(code) {
  if (!code) return '';
  const info = S.serverInfo;
  const cleanCode = encodeURIComponent(code);
  if (info && info.publicUrl) return `${String(info.publicUrl).replace(/\/+$/, '')}/?room=${cleanCode}`;
  const locHost = location.hostname;
  const isLoopback = locHost === 'localhost' || locHost === '127.0.0.1' || locHost === '::1' || locHost === '[::1]';
  if (!isLoopback) return `${location.origin}/?room=${cleanCode}`;
  if (info && Array.isArray(info.hosts) && info.hosts.length > 0 && info.lan !== false) {
    return `http://${info.hosts[0]}:${info.port || location.port}/?room=${cleanCode}`;
  }
  return '';
}

function setRoomPanelBusy(busy) {
  if (!el.roomPanel) return;
  if (el.roomCreateBtn) el.roomCreateBtn.disabled = busy;
  if (el.roomJoinBtn) el.roomJoinBtn.disabled = busy;
  if (el.roomCodeInput) el.roomCodeInput.disabled = busy;
  if (el.roomPanelBack) el.roomPanelBack.disabled = busy;
}

function clearRoomAction() {
  clearTimeout(S.roomTimer);
  S.roomTimer = 0;
  S.roomBusy = null;
  setRoomPanelBusy(false);
}

function startRoomAction(payload) {
  clearTimeout(S.roomTimer);
  S.roomBusy = payload;
  setRoomPanelBusy(true);
  S.roomTimer = setTimeout(() => {
    if (!S.roomBusy) return;
    const kind = S.roomBusy.kind;
    const searching = !!S.roomBusy.searching;
    S.roomBusy = null;
    S.roomTimer = 0;
    setRoomPanelBusy(false);
    const message = kind === 'start'
      ? '开始对战超时，请重试'
      : kind === 'create'
        ? '创建房间超时，请检查服务器后重试'
        : searching
          ? '未找到这个房间号：请确认房主已创建房间、双方在同一 Wi-Fi，或改用邀请链接'
          : '加入房间超时，请检查房间号 / 邀请链接后重试';
    if (el.roomPanelError && S.view === 'home' && el.roomPanel && !el.roomPanel.hidden) setText(el.roomPanelError, message);
    if (el.roomWaitStatus && S.view === 'combat') setText(el.roomWaitStatus, message);
    showToast(message, 'error');
    if (S.view === 'combat') updateRoomUI();
  }, 6000);
}

function openRoomPanel(mode) {
  if (S.view !== 'home' || S.joining || S.queue || S.roomBusy || !el.roomPanel) return;
  const target = MODES[mode] ? mode : 'team';
  ensureNameFromInput();
  audio.unlock();
  audio.ui();
  S.roomPanelMode = target;
  clearRoomAction();
  toggleHidden(el.deployMain, true);
  toggleHidden(el.queuePanel, true);
  toggleHidden(el.roomPanel, false);
  setText(el.deployKicker, '房间号联机');
  setText(el.deployId, target === 'team' ? '5V5 / ROOM' : target === 'rumble' ? 'FFA / ROOM' : '1V1 / ROOM');
  setText(el.roomPanelMode, modeOf(target).name);
  setText(el.roomPanelTitle, `${modeOf(target).name} · 房间号联机`);
  let hint;
  if (target === 'team') hint = '创建房间获得 5 位房间号，把房间号或邀请链接发给朋友；朋友加入后由房主开始对战，人数不足由 AI 补齐至 10 人。';
  else if (target === 'rumble') hint = '创建房间获得 5 位房间号，把房间号或邀请链接发给朋友；朋友加入后由房主开始对战，人数不足由 AI 补齐至 6 人。';
  else hint = '创建房间获得 5 位房间号，把房间号或邀请链接发给朋友；1V1 只允许 2 名真人，两人到齐后由房主开始对战（不补 AI）。';
  setText(el.roomPanelHint, hint);
  setText(el.roomPanelError, '');
  el.roomCodeInput.value = '';
  try { el.roomCodeInput.focus(); } catch { /* ignore */ }
}

function hideRoomPanel() {
  S.roomPanelMode = null;
  if (el.roomPanel) toggleHidden(el.roomPanel, true);
  if (el.deployMain && S.view === 'home' && !S.queue) toggleHidden(el.deployMain, false);
  if (S.view === 'home' && !S.queue) {
    if (el.deployKicker) setText(el.deployKicker, '选择模式');
    if (el.deployId) setText(el.deployId, '3 MODES / ONLINE');
  }
  if (el.roomPanelError) setText(el.roomPanelError, '');
  setRoomPanelBusy(false);
}

function beginRoomCreate() {
  if (S.roomBusy || S.joining || S.queue) return;
  const mode = S.roomPanelMode;
  if (!mode) return;
  ensureNameFromInput();
  audio.unlock();
  audio.ui();
  if (!net.isOpen()) {
    setText(el.roomPanelError, '正在连接服务器，请稍候再试…');
    net.connect();
    return;
  }
  setText(el.roomPanelError, '');
  startRoomAction({ kind: 'create', mode });
  if (!net.send({ t: 'room_create', mode, name: S.name, loadout: S.loadout })) {
    clearRoomAction();
    setText(el.roomPanelError, '发送失败，连接可能已断开，请重试');
  }
}

function submitRoomJoin(event) {
  if (event) event.preventDefault();
  if (S.roomBusy || S.joining || S.queue) return;
  const parsed = parseRoomInvite(el.roomCodeInput.value);
  if (!parsed) {
    setText(el.roomPanelError, '请输入 5 位房间号，或粘贴完整邀请链接（http://主机:端口/?room=房间号）');
    return;
  }
  ensureNameFromInput();
  audio.unlock();
  audio.ui();
  if (parsed.remoteUrl) {
    clearRoomAction();
    setText(el.roomPanelError, '正在连接房主的服务器…');
    location.href = parsed.remoteUrl;
    return;
  }
  if (!net.isOpen()) {
    setText(el.roomPanelError, '正在连接服务器，请稍候再试…');
    net.connect();
    return;
  }
  setText(el.roomPanelError, '正在加入房间…');
  startRoomAction({ kind: 'join', code: parsed.code, lookup: true });
  if (!net.send({ t: 'room_join', code: parsed.code, name: S.name, loadout: S.loadout })) {
    clearRoomAction();
    setText(el.roomPanelError, '发送失败，连接可能已断开，请重试');
  }
}

async function copyTextToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back below */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function renderRoomWaitCard() {
  const room = S.room;
  if (!room) return;
  setText(el.roomWaitMode, modeOf(room.mode).name);
  setText(el.roomWaitCode, room.code || '—');
  const invite = roomInviteUrl(room.code);
  S.roomInviteUrl = invite;
  setText(el.roomWaitInvite, invite
    ? `邀请链接：${invite}`
    : '当前为仅本机模式（--local），其他设备无法加入；请以默认局域网模式重启 RIFT。');
  if (el.roomCopyInvite) {
    el.roomCopyInvite.disabled = !invite;
    el.roomCopyInvite.title = invite ? '复制邀请链接发给朋友' : '当前没有可用的局域网地址';
  }

  const members = [...S.roster.values()];
  const humans = members.filter((p) => !p.isBot);
  const bots = members.length - humans.length;
  const key = `${room.code}|${room.hostId}|${bots}|` + humans
    .map((p) => `${p.id}:${p.name}:${p.id === room.hostId ? 'h' : ''}:${p.id === S.you ? 'y' : ''}`)
    .join('|');
  if (key !== S.roomWaitKey) {
    S.roomWaitKey = key;
    const frag = document.createDocumentFragment();
    for (const p of humans) {
      const chip = document.createElement('span');
      chip.className = `queue-player-chip${p.id === S.you ? ' you' : ''}`;
      chip.textContent = `${p.name}${p.id === room.hostId ? ' · 房主' : ''}${p.id === S.you ? ' · 你' : ''}`;
      frag.append(chip);
    }
    el.roomWaitPlayers.replaceChildren(frag);
  }
  setText(el.roomWaitCount, `真人 ${humans.length}/${room.maxHumans}${bots > 0 ? ` · AI ${bots}` : ''}`);
  const isHost = room.hostId === S.you;
  const needMore = room.mode === 'duel' && humans.length < 2;
  if (el.roomStartBtn) {
    el.roomStartBtn.hidden = !isHost;
    el.roomStartBtn.disabled = !!S.roomBusy || needMore;
  }
  setText(el.roomStartBtn, S.roomBusy && S.roomBusy.kind === 'start' ? '正在开始…' : '开始对战');
  let hint;
  if (!isHost) hint = '等待房主开始对战…';
  else if (room.mode === 'duel') {
    hint = humans.length >= 2
      ? '两名玩家已到齐：点击「开始对战」（1V1 不补 AI）。'
      : '1V1 需要 2 名真人：等待朋友加入后再开始（不补 AI）。';
  } else hint = '你是房主：成员到齐后点击「开始对战」，人数不足由 AI 补齐。';
  setText(el.roomWaitHint, hint);
}

// ---------------------------------------------------------------------------
// In-room UI helpers
// ---------------------------------------------------------------------------

function updateRoomUI() {
  if (!S.room) {
    toggleHidden(el.roomWaitCard, true);
    toggleHidden(el.waitingBanner, true);
    return;
  }
  const modeName = displayModeName();
  setText(el.hudMode, modeName);
  setText(el.pauseMode, modeName);
  setText(el.hudGoal, `先达 ${S.targetKills} 击杀`);
  setText(el.hudKicker, modeName);
  const waiting = S.view === 'combat' && S.phase === 'waiting' && !S.resultOpen;
  const roomWait = waiting && !S.friendDuel && !!S.room.private
    && (S.room.mode === 'team' || S.room.mode === 'rumble' || S.room.mode === 'duel');
  if (waiting) setText(el.waitingText, S.friendDuel ? '好友单挑 1V1 · 准备进入房间…' : '单挑 1V1 · 等待一名真人对手加入…');
  toggleHidden(el.waitingBanner, !(waiting && !roomWait));
  toggleHidden(el.roomWaitCard, !roomWait);
  if (roomWait) renderRoomWaitCard();
}

function clearFeed() {
  if (el.killFeed) el.killFeed.replaceChildren();
}

function addNotice(text) {
  if (!el.killFeed) return;
  const item = document.createElement('div');
  item.className = 'feed-item notice';
  item.textContent = text;
  el.killFeed.append(item);
  while (el.killFeed.children.length > 5) el.killFeed.firstElementChild.remove();
  setTimeout(() => {
    item.classList.add('out');
    setTimeout(() => item.remove(), 380);
  }, 3200);
}

function addKillFeed(m) {
  if (!el.killFeed) return;
  const killer = S.roster.get(m.killer);
  const victim = S.roster.get(m.victim);
  const item = document.createElement('div');
  item.className = 'feed-item';
  const mine = m.killer === S.you || m.victim === S.you;
  if (mine) item.classList.add('mine');
  const kp = paletteAt(killer?.palette ?? 0);
  item.style.setProperty('--c-killer', kp.body);
  const dot = document.createElement('span');
  dot.className = 'feed-dot';
  dot.style.background = kp.body;
  dot.style.boxShadow = `0 0 8px ${kp.body}`;
  const kn = document.createElement('span');
  kn.className = 'feed-name';
  kn.textContent = killer?.name || '未知';
  const weapon = document.createElement('span');
  weapon.className = 'feed-weapon';
  weapon.innerHTML = WEAPON_SVG;
  weapon.append(document.createTextNode(WEAPONS[m.w || 0]?.name || 'VK-7'));
  const vn = document.createElement('span');
  vn.className = 'feed-name victim';
  vn.textContent = victim?.name || '未知';
  item.append(dot, kn, weapon);
  if (m.hs) {
    const hs = document.createElement('span');
    hs.className = 'feed-hs';
    hs.textContent = '爆头';
    item.append(hs);
  }
  item.append(vn);
  el.killFeed.append(item);
  while (el.killFeed.children.length > 5) el.killFeed.firstElementChild.remove();
  setTimeout(() => {
    item.classList.add('out');
    setTimeout(() => item.remove(), 380);
  }, 5200);
}

function makeActor(member) {
  const palette = paletteAt(member.palette);
  const avatar = new Avatar(engine.scene, palette);
  avatar.root.visible = false;
  const root = document.createElement('div');
  root.className = 'nameplate';
  root.style.setProperty('--np-color', palette.body);
  const name = document.createElement('span');
  name.className = 'np-name';
  const dot = document.createElement('i');
  const label = document.createElement('span');
  label.textContent = member.name;
  name.append(dot, label);
  const bar = document.createElement('span');
  bar.className = 'np-dmg';
  const fill = document.createElement('i');
  bar.append(fill);
  root.append(name, bar);
  el.nameplates.append(root);
  const actor = {
    id: member.id,
    member,
    palette,
    avatar,
    root,
    fill,
    samples: [],
    nextLosAt: 0,
    losVisible: false,
  };
  S.actors.set(member.id, actor);
  return actor;
}

function removeActor(id) {
  const actor = S.actors.get(id);
  if (!actor) return;
  actor.avatar.dispose();
  actor.root.remove();
  S.actors.delete(id);
}

function disposeActors() {
  for (const id of [...S.actors.keys()]) removeActor(id);
}

function setRoster(rosterList) {
  if (!Array.isArray(rosterList)) return;
  S.roster = new Map(rosterList.map((p) => [p.id, p]));
  for (const id of [...S.actors.keys()]) {
    if (id === S.you || !S.roster.has(id)) removeActor(id);
  }
  for (const member of rosterList) {
    if (member.id === S.you) continue;
    const actor = S.actors.get(member.id);
    if (!actor) makeActor(member);
    else actor.member = member;
  }
  updateRoomUI();
  if (S.scoreboardHeld) renderScoreboard();
}

function clearCombatFeedback() {
  S.damageFlash = 0;
  S.hurtFlash = 0;
  S.spreadKick = 0;
  S.camKick = 0;
  S.landDip = 0;
  S.corrX = 0;
  S.corrZ = 0;
  S.lowHpShown = false;
  S.respawnShown = false;
  S.protectShown = false;
  el.damageVignette.style.opacity = '0';
  el.hurtRing.style.opacity = '0';
  el.lowHpVignette.classList.remove('show');
  toggleHidden(el.respawnOverlay, true);
  toggleHidden(el.protectHint, true);
  el.crosshair.classList.remove('hm-hit', 'hm-head', 'hm-kill', 'dead');
  setReloadHint('', '');
}

function setReloadHint(text, cls) {
  if (S.reloadHintText === text && S.reloadHintClass === cls) return;
  S.reloadHintText = text;
  S.reloadHintClass = cls;
  el.reloadHint.textContent = text;
  el.reloadHint.className = `reload-hint ${cls}`.trim();
}

function weaponOf(slot = S.weaponSlot) {
  return S.weapons[slot] || S.weapons[0] || WEAPONS[slot] || WEAPONS[0];
}

function lowAmmoThreshold(w) {
  return Math.max(2, Math.ceil(w.magSize * 0.2));
}

function currentMap() {
  return mapById(S.mapId);
}

function updateMapUI() {
  const map = currentMap();
  if (el.hudMap) setText(el.hudMap, `地图 · ${map.name}`);
  if (el.roomWaitMap) {
    setText(el.roomWaitMap, S.phase === 'waiting' ? '地图 · 开局随机' : `地图 · ${map.name}`);
  }
}

/** Adopt the server's map choice and rebuild the active client scene if needed. */
function applyServerMap(mapId) {
  const map = mapById(mapId);
  const changed = S.mapId !== map.id;
  S.mapId = map.id;
  if (engine.getMapId() !== map.id) engine.setMap(map.id);
  updateMapUI();
  return changed;
}

const LOADOUT_STORAGE_KEY = 'rift.loadout.v1';

function persistStoredLoadout() {
  try {
    localStorage.setItem(LOADOUT_STORAGE_KEY, JSON.stringify(S.loadout));
  } catch {
    /* storage may be blocked */
  }
}

function readStoredLoadout() {
  try {
    const raw = localStorage.getItem(LOADOUT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function applyLoadout(raw, { persist = true, sync = false } = {}) {
  S.loadout = normalizeLoadout(raw);
  S.weapons = buildLoadoutWeapons(S.loadout);
  S.styledSlot = -1;
  if (persist) persistStoredLoadout();
  if (sync && net && net.isOpen()) net.send({ t: 'loadout_set', loadout: S.loadout });
  if (el.loadoutModal && !el.loadoutModal.hidden) renderLoadout();
}

function updateVitalsUI() {
  const me = S.me;
  if (!me) return;
  const w = weaponOf();
  const hp = clamp(Math.round(me.hp), 0, 100);
  const shield = clamp(Math.round(me.shield ?? 0), 0, SHIELD.max);
  setText(el.hpNumber, hp);
  el.hpFill.style.width = `${hp}%`;
  setText(el.shieldNumber, shield);
  el.shieldFill.style.width = `${(shield / SHIELD.max) * 100}%`;
  el.shieldBar.classList.toggle('empty', shield <= 0);
  el.healthPanel.classList.toggle('hp-mid', hp > 30 && hp <= 60);
  el.healthPanel.classList.toggle('hp-low', hp <= 30);

  if (S.styledSlot !== S.weaponSlot) {
    S.styledSlot = S.weaponSlot;
    engine.setWeaponStyle(w.color);
    engine.setWeaponModel(S.weaponSlot);
    const slots = el.weaponStrip.querySelectorAll('[data-slot]');
    for (const node of slots) node.classList.toggle('active', Number(node.dataset.slot) === S.weaponSlot);
  }
  const ws = me.weapons?.[S.weaponSlot] || { ammo: me.ammo, reload: me.reload };
  const ammo = clamp(S.localAmmo, 0, w.magSize);
  const lowAt = lowAmmoThreshold(w);
  setText(el.weaponName, w.name);
  setText(el.weaponLabel, w.label);
  setText(el.ammoCurrent, ammo);
  setText(el.ammoMax, w.magSize);
  const reloading = ws.reload > 0.001;
  el.ammoPanel.classList.toggle('low', ammo <= lowAt && !reloading);
  el.ammoPanel.classList.toggle('reloading', reloading);
  const progress = reloading ? clamp(1 - ws.reload / w.reloadTime, 0, 1) : 0;
  el.reloadFill.style.width = `${(progress * 100).toFixed(1)}%`;
  setText(el.ammoHintText, reloading ? '换弹中' : ammo <= 0 ? '自动换弹' : ammo <= lowAt ? '按 R 换弹' : '换弹');
  if (el.touchHp) {
    setText(el.touchHp, hp);
    setText(el.touchShield, shield);
    setText(el.touchAmmo, ammo);
    setText(el.touchAmmoMax, `/${w.magSize}`);
    setText(el.touchWeaponName, w.name);
  }
}

function updateTimerUI() {
  const urgent = S.timeLeft <= 30 && S.phase === 'playing';
  el.hudTimer.classList.toggle('urgent', urgent);
  setText(el.hudTime, formatTime(S.timeLeft));
  const mode = S.mode;
  el.hudScore.classList.toggle('team', mode === 'team');
  el.hudScore.classList.toggle('solo', mode !== 'team');
  const mine = S.serverPlayers.get(S.you);
  let left;
  let a;
  let sep;
  let b;
  let right;
  if (mode === 'team') {
    left = 'ALPHA';
    a = S.teamScores[0] ?? 0;
    sep = ':';
    b = S.teamScores[1] ?? 0;
    right = 'BRAVO';
  } else if (mode === 'rumble') {
    left = '个人击杀';
    a = mine?.k ?? 0;
    sep = '/';
    b = S.targetKills;
    right = '';
  } else {
    left = '你';
    a = mine?.k ?? 0;
    sep = ':';
    b = [...S.serverPlayers.values()].find((p) => p.id !== S.you)?.k ?? 0;
    right = '对手';
  }
  setText(el.hudScoreL, left);
  setText(el.hudScoreA, a);
  setText(el.hudScoreSep, sep);
  setText(el.hudScoreB, b);
  setText(el.hudScoreR, right);
}

function updatePingUI() {
  const shown = S.latency > 0 ? Math.round(S.latency) : 0;
  if (shown === S.pingShown) return;
  S.pingShown = shown;
  setText(el.pingText, shown ? `${shown} ms` : '-- ms');
  el.pingIndicator.classList.toggle('warn', shown >= 90 && shown < 160);
  el.pingIndicator.classList.toggle('bad', shown >= 160);
}

function showHitmarker(kind) {
  const ch = el.crosshair;
  ch.classList.remove('hm-hit', 'hm-head', 'hm-kill');
  // Force a reflow so the same animation can be retriggered immediately.
  void ch.offsetWidth;
  ch.classList.add(`hm-${kind}`);
  clearTimeout(S.hitTimeout);
  S.hitTimeout = setTimeout(() => ch.classList.remove('hm-hit', 'hm-head', 'hm-kill'), kind === 'kill' ? 420 : 320);
}

// ---------------------------------------------------------------------------
// Scoreboard, result, menu state
// ---------------------------------------------------------------------------

function sortedPlayers() {
  const out = [...S.serverPlayers.values()];
  if (S.mode === 'team') {
    out.sort(
      (a, b) =>
        (a.tm ?? 0) - (b.tm ?? 0) ||
        b.k - a.k ||
        a.d - b.d ||
        (S.roster.get(a.id)?.name || '').localeCompare(S.roster.get(b.id)?.name || ''),
    );
  } else {
    out.sort((a, b) => b.k - a.k || a.d - b.d || (S.roster.get(a.id)?.name || '').localeCompare(S.roster.get(b.id)?.name || ''));
  }
  return out;
}

function renderScoreboard() {
  if (!S.scoreboardHeld) return;
  const players = sortedPlayers();
  const mode = modeOf(S.mode);
  setText(el.sbRoom, mode.name);
  setText(el.sbTime, formatTime(S.timeLeft));
  const rows = document.createDocumentFragment();
  let ownRank = '—';
  players.forEach((p, i) => {
    const member = S.roster.get(p.id);
    const pal = paletteAt(member?.palette ?? 0);
    const row = document.createElement('div');
    row.className = `sb-row${p.id === S.you ? ' own' : ''}`;
    row.dataset.rank = String(i + 1);
    if (p.id === S.you) ownRank = String(i + 1);
    const rank = document.createElement('span');
    rank.className = 'sb-rank';
    rank.textContent = pad2(i + 1);
    const player = document.createElement('span');
    player.className = 'sb-player';
    const dot = document.createElement('i');
    dot.className = 'sb-dot';
    dot.style.background = pal.body;
    const name = document.createElement('span');
    name.className = 'sb-name';
    name.textContent = member?.name || '未知';
    player.append(dot, name);
    if (S.mode === 'team') {
      const teamTag = document.createElement('span');
      teamTag.className = `sb-team team-${p.tm === 1 ? 1 : 0}`;
      teamTag.textContent = teamName(p.tm);
      player.append(teamTag);
    }
    if (p.id === S.you) {
      const tag = document.createElement('span');
      tag.className = 'sb-you';
      tag.textContent = '你';
      player.append(tag);
    } else if (member?.isBot) {
      const tag = document.createElement('span');
      tag.className = 'sb-bot';
      tag.textContent = 'AI';
      player.append(tag);
    }
    const kills = document.createElement('span');
    kills.className = 'sb-k';
    kills.textContent = String(p.k);
    const deaths = document.createElement('span');
    deaths.className = 'sb-d';
    deaths.textContent = String(p.d);
    row.append(rank, player, kills, deaths);
    rows.append(row);
  });
  el.sbRows.replaceChildren(rows);
  if (S.mode === 'team') {
    setText(
      el.sbFootText,
      `团队比分 ALPHA ${S.teamScores[0] ?? 0} : ${S.teamScores[1] ?? 0} BRAVO · 先达 ${S.targetKills} 击杀获胜`,
    );
  } else {
    setText(el.sbFootText, `先达 ${S.targetKills} 击杀获胜 · 你当前排名 ${ownRank}`);
  }
}

function showScoreboard() {
  if (S.view !== 'combat' || S.phase !== 'playing' || S.resultOpen) return;
  S.scoreboardHeld = true;
  renderScoreboard();
  toggleHidden(el.scoreboard, false);
}

function hideScoreboard() {
  S.scoreboardHeld = false;
  toggleHidden(el.scoreboard, true);
}

function showResult(m) {
  S.phase = 'ended';
  S.resultOpen = true;
  S.lastOver = m;
  S.engaged = false;
  S.firing = false;
  S.adsHeld = false;
  if (S.touchActive) {
    S.pointerLocked = false;
    resetTouchInputs();
  }
  S.paused = false;
  S.keys = Object.create(null);
  S.inputAcc = 0;
  S.jumpQueued = false;
  S.scoreboardHeld = false;
  S.nextLocalShotAt = 0;
  const restartIn = Math.max(0, Number(m.restartIn) || 8);
  S.resultDeadline = performance.now() + restartIn * 1000;
  toggleHidden(el.focusCurtain, true);
  toggleHidden(el.pause, true);
  toggleHidden(el.scoreboard, true);
  toggleHidden(el.waitingBanner, true);
  toggleHidden(el.sniperScope, true);
  toggleHidden(el.respawnOverlay, true);
  toggleHidden(el.protectHint, true);
  S.respawnShown = false;
  S.protectShown = false;
  if (document.pointerLockElement === canvas) releasePointerLock();
  const standings = Array.isArray(m.standings) ? m.standings : [];
  const winner = standings.find((s) => s.id === m.winnerId) || standings[0] || null;
  const own = standings.find((s) => s.id === S.you);
  const ownRank = own ? standings.indexOf(own) + 1 : 0;
  const mode = S.mode;
  const roomMatch = !!(S.room && S.room.private && S.room.mode !== 'duel');
  const teamScores = Array.isArray(m.teamScores) ? m.teamScores : S.teamScores;
  S.teamScores = [teamScores[0] ?? 0, teamScores[1] ?? 0];
  let won = m.winnerId === S.you;
  let kicker = '';
  let title = '';
  let sub = '';
  let stamp = '';
  let winnerNameText = winner?.name || '—';
  let winnerScore = winner?.kills ?? 0;
  let winnerCaption = '本局胜者';
  let scoreLabel = '击杀';
  let winnerRank = '01';
  if (mode === 'team') {
    const myTeam = S.serverPlayers.get(S.you)?.tm === 1 ? 1 : 0;
    const wt = m.winnerTeam;
    const draw = wt === null || wt === undefined;
    won = !draw && wt === myTeam;
    const reasonText = m.reason === 'score' ? `率先达到 ${S.targetKills} 次团队击杀` : '时间到，团队击杀领先';
    const ownTeam = own && own.team === 1 ? 1 : 0;
    const teamRank = own ? standings.filter((s) => (s.team === 1 ? 1 : 0) === ownTeam && s.kills > own.kills).length + 1 : 0;
    kicker = won ? '胜利 · 团队竞技' : draw ? '平局 · 团队竞技' : '惜败 · 团队竞技';
    title = draw ? '势均力敌' : `${teamName(wt)} 获胜`;
    sub = `${teamName(0)} ${S.teamScores[0]} : ${S.teamScores[1]} ${teamName(1)}${draw ? '，双方战平' : `，${teamName(wt)} ${reasonText}`}。你${own ? `在本队排名第 ${teamRank} · 本局 ${own.kills} 击杀 / ${own.deaths} 阵亡` : '下一局即将开始'}。`;
    stamp = won ? 'VICTORY' : draw ? 'DRAW' : 'DEFEAT';
    winnerNameText = draw ? '势均力敌' : `${teamName(wt)} · ${wt === 0 ? '珊瑚小队' : '薄荷小队'}`;
    winnerScore = draw ? S.teamScores[0] : S.teamScores[wt];
    winnerCaption = draw ? '团队比分' : '获胜队伍';
    scoreLabel = '团队击杀';
    winnerRank = 'TEAM';
  } else if (mode === 'duel') {
    const duelName = S.friendDuel ? '好友单挑' : '单挑 1V1';
    kicker = won ? `胜利 · ${duelName}` : `惜败 · ${duelName}`;
    title = won ? '单挑之王' : '惜败一筹';
    stamp = won ? 'VICTORY' : 'DUEL';
    winnerCaption = '单挑胜者';
    const ownText = own ? `你本局 ${own.kills} 击杀 / ${own.deaths} 阵亡` : '下一局即将开始';
    sub = `${winner ? `${winner.name} 拿下单挑。` : ''}${ownText}。`;
  } else {
    kicker = won ? '胜利 · 大乱斗' : '对战结束 · 大乱斗';
    title = won ? '独占鳌头' : winner?.isBot ? '棋逢对手' : '强者登顶';
    stamp = won ? 'VICTORY' : 'FINAL';
    const reasonText = m.reason === 'score' ? `率先达到 ${S.targetKills} 次击杀` : '时间到，击杀数领先';
    const ownText = own ? `你排名第 ${ownRank} · 本局 ${own.kills} 击杀 / ${own.deaths} 阵亡` : '下一局即将开始';
    sub = winner ? `${winner.name} ${reasonText}。${ownText}。` : ownText;
  }
  el.resultCard.classList.toggle('victory', won);
  setText(el.resultKicker, kicker);
  setText(el.resultTitle, title);
  setText(el.resultSub, sub);
  setText(el.resultStamp, stamp);
  setText(el.winnerRank, winnerRank);
  setText(el.winnerCaption, winnerCaption);
  setText(el.winnerName, winnerNameText);
  setText(el.winnerKills, winnerScore);
  setText(el.winnerScoreLabel, scoreLabel);
  setText(el.restartCount, String(Math.max(1, Math.ceil(restartIn))));
  const requeueNext = mode === 'team' && !roomMatch;
  setText(el.resultCountdownLabel, requeueNext ? '本局将在' : '下一局将在');
  setText(el.resultCountdownTail, requeueNext ? '秒后自动重新匹配' : '秒后自动开始');
  setText(el.btnRematchLabel || el.btnRematch.querySelector('span'), '再来一局');
  el.btnRematch.disabled = false;

  const frag = document.createDocumentFragment();
  standings.forEach((p, i) => {
    const pal = paletteAt(p.palette);
    const row = document.createElement('div');
    row.className = `rt-row${p.id === S.you ? ' own' : ''}`;
    row.dataset.rank = String(i + 1);
    const rank = document.createElement('span');
    rank.className = 'rt-rank';
    rank.textContent = pad2(i + 1);
    const player = document.createElement('span');
    player.className = 'rt-player';
    const dot = document.createElement('i');
    dot.className = 'rt-dot';
    dot.style.background = pal.body;
    const name = document.createElement('span');
    name.className = 'rt-name';
    name.textContent = p.name;
    player.append(dot, name);
    if (mode === 'team') {
      const teamTag = document.createElement('span');
      teamTag.className = `sb-team team-${p.team === 1 ? 1 : 0}`;
      teamTag.textContent = teamName(p.team);
      player.append(teamTag);
    }
    if (p.id === S.you) {
      const tag = document.createElement('span');
      tag.className = 'sb-you';
      tag.textContent = '你';
      player.append(tag);
    } else if (p.isBot) {
      const tag = document.createElement('span');
      tag.className = 'sb-bot';
      tag.textContent = 'AI';
      player.append(tag);
    }
    const kills = document.createElement('span');
    kills.className = 'rt-kills';
    kills.textContent = String(p.kills);
    const deaths = document.createElement('span');
    deaths.className = 'rt-deaths';
    deaths.textContent = String(p.deaths);
    const acc = document.createElement('span');
    acc.className = 'rt-acc';
    acc.textContent = `${p.accuracy ?? 0}%`;
    row.append(rank, player, kills, deaths, acc);
    frag.append(row);
  });
  el.resultRows.replaceChildren(frag);
  toggleHidden(el.result, false);
  updateRoomUI();
}

/** Duel only: the opponent left or the next round cannot start yet. */
function onWaitMessage(msg) {
  if (S.view !== 'combat') return;
  clearTimeout(S.hitTimeout);
  S.phase = 'waiting';
  if (msg.mode) S.mode = msg.mode;
  S.resultOpen = false;
  S.lastOver = null;
  S.resultDeadline = 0;
  S.paused = false;
  S.scoreboardHeld = false;
  S.engaged = false;
  S.firing = false;
  S.adsHeld = false;
  S.mouseDown = false;
  S.prevAlive = true;
  S.deathT = 0;
  S.killedBy = null;
  S.pending = [];
  S.inputAcc = 0;
  S.jumpQueued = false;
  S.keys = Object.create(null);
  S.weaponSlot = 0;
  S.lastSwitchAt = -9999;
  S.lastLocalShotAt = -9999;
  S.switchLockUntil = 0;
  S.eyeSmooth = PLAYER.eyeHeight;
  S.slideSmooth = 0;
  S.adsSmooth = 0;
  toggleHidden(el.result, true);
  toggleHidden(el.pause, true);
  toggleHidden(el.focusCurtain, true);
  toggleHidden(el.scoreboard, true);
  toggleHidden(el.respawnOverlay, true);
  toggleHidden(el.protectHint, true);
  clearFeed();
  clearCombatFeedback();
  if (S.touchActive) {
    S.pointerLocked = false;
    resetTouchInputs();
  }
  releasePointerLock();
  updateRoomUI();
  updateTimerUI();
}

function resetCombatState() {
  S.pred = null;
  S.predReady = false;
  S.pending = [];
  S.seq = 0;
  S.ack = 0;
  S.serverPlayers = new Map();
  S.latestSnap = null;
  S.me = null;
  S.keys = Object.create(null);
  resetTouchInputs();
  S.jumpQueued = false;
  S.adsHeld = false;
  S.firing = false;
  S.nextLocalShotAt = 0;
  S.boltUntil = 0;
  S.boltDuration = 0;
  S.boltPendingSeq = 0;
  S.leanSmooth = 0;
  S.inputAcc = 0;
  S.engaged = false;
  S.paused = false;
  S.scoreboardHeld = false;
  S.resultOpen = false;
  S.resultDeadline = 0;
  S.lastOver = null;
  S.killedBy = null;
  S.prevAlive = true;
  S.deathT = 0;
  S.moveAmt = 0;
  S.localAmmo = weaponOf(0).magSize;
  S.lastSnapAmmo = weaponOf(0).magSize;
  S.lastSnapReload = 0;
  S.lastSnapSlot = 0;
  S.weaponSlot = 0;
  S.styledSlot = -1;
  S.switchLockUntil = 0;
  S.lastSwitchAt = -9999;
  S.lastLocalShotAt = -9999;
  S.eyeSmooth = PLAYER.eyeHeight;
  S.slideSmooth = 0;
  S.adsSmooth = 0;
  S.prevSliding = false;
  S.prevGrounded = true;
  S.localReloadUntil = 0;
  S.snapYawNext = true;
  S.awaitingStartSnap = false;
  S.mouseDX = 0;
  S.mouseDY = 0;
  S.hurtAngle = 0;
  clearTimeout(S.hitTimeout);
}

function onJoined(msg) {
  clearTimeout(S.joinTimer);
  setBusy(false);
  S.pendingJoin = null;
  if (msg.loadout) applyLoadout(msg.loadout, { persist: true, sync: false });
  resetCombatState();
  disposeActors();
  S.room = msg.room;
  S.you = msg.you;
  S.mode = msg.room.mode || 'team';
  S.friendDuel = !!msg.room.friendDuel;
  S.autoJoinRoom = null;
  S.roomWaitKey = '';
  clearRoomAction();
  setText(el.roomWaitStatus, '');
  hideQueuePanel();
  if (el.roomPanel) toggleHidden(el.roomPanel, true);
  S.roomPanelMode = null;
  try {
    if (new URLSearchParams(location.search).has('room')) history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
  const mode = modeOf(S.mode);
  S.phase = msg.room.phase || 'playing';
  applyServerMap(msg.room.map);
  S.targetKills = msg.room.targetKills || mode.targetKills;
  S.timeLeft = msg.room.duration || mode.duration;
  S.teamScores = [0, 0];
  S.view = 'combat';
  document.getElementById('app').dataset.view = 'combat';
  toggleHidden(el.home, true);
  toggleHidden(el.hud, false);
  toggleHidden(el.howModal, true);
  toggleHidden(el.authModal, true);
  toggleHidden(el.accountModal, true);
  toggleHidden(el.friendsModal, true);
  toggleHidden(el.loadoutModal, true);
  toggleHidden(el.duelInviteBanner, true);
  toggleHidden(el.result, true);
  toggleHidden(el.pause, true);
  toggleHidden(el.scoreboard, true);
  toggleHidden(el.focusCurtain, true);
  clearFeed();
  clearCombatFeedback();
  setRoster(msg.roster || []);
  updateTimerUI();
  updateVitalsUI();
  engine.setMode('combat');
  camera.position.set(0, 3.2, 22);
  camera.lookAt(0, 3, 0);
  if (S.phase === 'waiting') {
    S.hasLocked = false;
    S.engaged = false;
    S.firing = false;
    S.adsHeld = false;
    hideFocusCurtain();
    toggleHidden(el.pause, true);
    releasePointerLock();
  } else if (S.pointerLocked) {
    S.hasLocked = true;
    S.engaged = true;
    hideFocusCurtain();
  } else {
    S.hasLocked = false;
    showFocusCurtain();
  }
}

function resetToHome() {
  clearTimeout(S.joinTimer);
  S.pendingJoin = null;
  setBusy(false);
  S.view = 'home';
  S.room = null;
  S.you = null;
  S.friendDuel = false;
  S.social.invite = null;
  S.social.incomingInvite = null;
  S.inviteActionPending = false;
  hideQueuePanel();
  clearRoomAction();
  S.roomPanelMode = null;
  S.autoJoinRoom = null;
  S.roomWaitKey = '';
  if (el.roomPanel) toggleHidden(el.roomPanel, true);
  if (el.roomWaitCard) toggleHidden(el.roomWaitCard, true);
  if (el.roomPanelError) setText(el.roomPanelError, '');
  if (el.roomWaitStatus) setText(el.roomWaitStatus, '');
  S.phase = 'idle';
  S.resultOpen = false;
  S.paused = false;
  S.engaged = false;
  S.hasLocked = false;
  S.pointerLocked = false;
  S.scoreboardHeld = false;
  S.lastOver = null;
  S.resultDeadline = 0;
  S.killedBy = null;
  S.roster = new Map();
  disposeActors();
  resetCombatState();
  document.getElementById('app').dataset.view = 'home';
  toggleHidden(el.home, false);
  toggleHidden(el.hud, true);
  toggleHidden(el.result, true);
  toggleHidden(el.pause, true);
  toggleHidden(el.focusCurtain, true);
  toggleHidden(el.scoreboard, true);
  toggleHidden(el.waitingBanner, true);
  toggleHidden(el.howModal, true);
  toggleHidden(el.authModal, true);
  toggleHidden(el.accountModal, true);
  toggleHidden(el.friendsModal, true);
  toggleHidden(el.loadoutModal, true);
  toggleHidden(el.duelInviteBanner, true);
  toggleHidden(el.sniperScope, true);
  toggleHidden(el.respawnOverlay, true);
  toggleHidden(el.protectHint, true);
  clearFeed();
  clearCombatFeedback();
  el.sensRange.disabled = false;
  engine.setMode('menu');
  engine.setVisible(false);
  releasePointerLock();
  // Pick the updated orbit position immediately to avoid a visible jump on the
  // first frame back in the lobby.
  engine.updateMenuCamera(0.016);
  renderFriends();
  updateFriendBadge();
}

function requestReload() {
  const now = performance.now();
  if (!S.engaged || S.phase !== 'playing' || !S.me) return;
  const w = weaponOf();
  const ws = S.me.weapons?.[S.weaponSlot] || { ammo: S.localAmmo, reload: S.me.reload };
  if (ws.reload > 0 || now < S.localReloadUntil) return;
  if (S.localAmmo >= w.magSize) return;
  S.localReloadUntil = now + w.reloadTime * 1000;
  net.send({ t: 'reload' });
  audio.reload();
}

function switchWeapon(slot) {
  if (S.view !== 'combat' || S.phase !== 'playing' || S.resultOpen || !S.prevAlive || !S.me) return;
  slot = Number(slot);
  if (!Number.isInteger(slot) || slot < 0 || slot >= S.weapons.length || slot === S.weaponSlot) return;
  S.weaponSlot = slot;
  S.lastSwitchAt = performance.now();
  S.switchLockUntil = S.lastSwitchAt + 230;
  S.lastLocalShotAt = -9999;
  const ws = S.me.weapons?.[slot];
  S.localAmmo = ws ? ws.ammo : weaponOf(slot).magSize;
  S.lastSnapAmmo = S.localAmmo;
  S.lastSnapReload = 0;
  S.lastSnapSlot = slot;
  S.localReloadUntil = 0;
  S.nextLocalShotAt = 0;
  S.boltPendingSeq = 0;
  S.firing = false;
  S.mouseDown = false;
  S.adsHeld = false;
  net.send({ t: 'switch', slot });
  audio.ui();
  updateVitalsUI();
  setReloadHint('', '');
}

function cycleWeapon(direction) {
  switchWeapon((S.weaponSlot + direction + S.weapons.length) % S.weapons.length);
}

// ---------------------------------------------------------------------------
// Network events
// ---------------------------------------------------------------------------

function onSocketOpen() {
  const presence = el.onlineText.closest('.presence');
  presence?.classList.remove('offline');
  net.send({ t: 'ping', c: performance.now() });
  // Restore the account before any queued play request is sent, so the server
  // can attach the saved callsign to the next room/queue entry.
  if (S.authToken) resumeAuth();
  if (S.pendingJoin) sendPendingJoin();
  if (S.autoJoinRoom && !S.room && !S.queue && !S.roomBusy) {
    const code = S.autoJoinRoom;
    ensureNameFromInput();
    startRoomAction({ kind: 'join' });
    if (!net.send({ t: 'room_join', code, name: S.name, loadout: S.loadout })) clearRoomAction();
  }
  if (S.joining && S.view === 'home') setBusy(true, S.joinMode);
}

function onSocketClose() {
  const presence = el.onlineText.closest('.presence');
  presence?.classList.add('offline');
  setText(el.onlineText, '连接中断 · 正在重连');
  clearTimeout(S.authTimer);
  S.authPendingAction = null;
  setAuthBusy(false);
  S.social = emptySocial();
  S.inviteActionPending = false;
  toggleHidden(el.duelInviteBanner, true);
  updateFriendBadge();
  renderFriends();
  if (!el.authModal.hidden) setText(el.authError, '与服务器的连接已断开，请稍后重试');
  if (S.pendingJoin) {
    S.pendingJoin = null;
    setBusy(false);
    if (S.view === 'home') releasePointerLock();
    showToast('无法连接服务器，正在重试…', 'error');
  } else if (S.joining && S.view === 'home') {
    clearTimeout(S.joinTimer);
    setBusy(false);
    releasePointerLock();
    showToast('连接中断，正在重试…', 'error');
  }
  if (S.roomBusy) {
    clearRoomAction();
    showToast('与服务器的连接已断开，正在重试…', 'error');
  }
  if (S.view === 'combat' && S.room) {
    showToast('与服务器的连接已断开', 'error');
    resetToHome();
  } else if (S.queue) {
    showToast('与服务器的连接已断开，已退出匹配', 'error');
    resetToHome();
  }
}

function handleMessage(msg) {
  const now = performance.now();
  switch (msg.t) {
    case 'welcome':
      S.serverInfo = msg.server || null;
      if (S.view === 'combat') updateRoomUI();
      break;
    case 'online':
      S.online = msg.online;
      el.onlineText.closest('.presence')?.classList.remove('offline');
      setText(el.onlineText, `在线 ${msg.online} 人`);
      break;
    case 'joined':
      onJoined(msg);
      break;
    case 'roster':
      if (S.view !== 'combat' || !S.room) break;
      if (msg.room) {
        S.room = { ...(S.room || {}), ...msg.room };
        if (msg.room.mode) S.mode = msg.room.mode;
        S.phase = msg.room.phase || S.phase;
        if (msg.room.map) applyServerMap(msg.room.map);
      }
      setRoster(msg.roster || []);
      break;
    case 's':
      onSnapshot(msg, now);
      break;
    case 'shot':
      onShot(msg);
      break;
    case 'hurt':
      onHurt(msg);
      break;
    case 'kill':
      onKill(msg);
      break;
    case 'notice':
      if (S.view === 'combat') addNotice(msg.text);
      break;
    case 'over':
      if (S.view === 'combat') showResult(msg);
      break;
    case 'start':
      if (msg.map) applyServerMap(msg.map);
      onRoundStart();
      break;
    case 'wait':
      if (S.view === 'combat') onWaitMessage(msg);
      break;
    case 'closed':
      if (S.view === 'combat') resetToHome();
      showToast(msg.text || '房间已关闭', 'info');
      break;
    case 'left':
      resetToHome();
      if (msg.reason === 'queue_full') showToast('匹配队列已满，已退出排队', 'error');
      break;
    case 'auth':
      onAuthMessage(msg);
      break;
    case 'loadout':
      onLoadoutMessage(msg);
      break;
    case 'social':
      onSocialMessage(msg);
      break;
    case 'queue':
      onQueueMessage(msg);
      break;
    case 'room_found':
      onRoomFound(msg);
      break;
    case 'friend_result':
      onFriendResult(msg);
      break;
    case 'friend_search':
      onFriendSearch(msg);
      break;
    case 'friend_invite_sent':
      onFriendInviteSent(msg);
      break;
    case 'friend_invite':
      onFriendInvite(msg);
      break;
    case 'friend_invite_result':
      onFriendInviteResult(msg);
      break;
    case 'phone_code':
      onPhoneCode(msg);
      break;
    case 'phone_bind':
      onPhoneBind(msg);
      break;
    case 'pong':
      S.latency = clamp(now - (Number(msg.c) || now), 0, 999);
      updatePingUI();
      break;
    case 'error':
      onServerError(msg);
      break;
    default:
      break;
  }
}

function onServerError(msg) {
  clearTimeout(S.joinTimer);
  setBusy(false);
  S.pendingJoin = null;
  const wasRoomBusy = !!S.roomBusy;
  const busy = S.roomBusy;
  // A bare 5-char room code may belong to another RIFT instance on the same
  // LAN. If this server does not know the room, ask it to look for the host.
  if (msg.code === 'ROOM_NOT_FOUND' && wasRoomBusy && busy && busy.kind === 'join' && busy.lookup && !busy.searching) {
    startRoomAction({ kind: 'join', code: busy.code, lookup: true, searching: true });
    if (el.roomPanelError && S.view === 'home' && el.roomPanel && !el.roomPanel.hidden) {
      setText(el.roomPanelError, '本机没有这个房间，正在局域网内搜索房间号…');
    }
    if (net.isOpen() && net.send({ t: 'room_find', code: busy.code })) return;
    clearRoomAction();
    showToast('连接中断，无法搜索房间', 'error');
    return;
  }
  if (S.autoJoinRoom && wasRoomBusy) S.autoJoinRoom = null;
  clearRoomAction();
  if (S.view === 'home') {
    releasePointerLock();
    if (el.roomPanelError && el.roomPanel && !el.roomPanel.hidden) {
      setText(el.roomPanelError, msg.message || '操作失败，请重试');
    }
  }
  if (wasRoomBusy && S.view === 'combat' && el.roomWaitStatus) {
    setText(el.roomWaitStatus, msg.message || '操作失败，请重试');
  }
  if (S.view === 'combat' && S.room) updateRoomUI();
  showToast(msg.message || '操作失败，请重试', 'error');
}

function onRoomFound(msg) {
  if (!S.roomBusy || S.roomBusy.kind !== 'join' || !S.roomBusy.searching) return;
  const code = normalizeRoomCode(msg.code) || S.roomBusy.code;
  if (!msg.ok || !code || !msg.ip || !Number.isInteger(msg.port)) {
    clearRoomAction();
    const text = '未找到房间：请确认房主已创建房间、双方在同一 Wi-Fi，或直接粘贴邀请链接。';
    if (el.roomPanelError && S.view === 'home' && el.roomPanel && !el.roomPanel.hidden) setText(el.roomPanelError, text);
    showToast(text, 'error', 4200);
    return;
  }
  let host = String(msg.ip);
  if (host === '::1') host = '127.0.0.1';
  const hostPart = host.includes(':') ? `[${host}]` : host;
  const target = `http://${hostPart}:${msg.port}/?room=${encodeURIComponent(code)}`;
  clearRoomAction();
  if (el.roomPanelError) setText(el.roomPanelError, '已找到房间，正在进入…');
  location.href = target;
}

function onSnapshot(msg, now) {
  if (S.view !== 'combat' || !S.room) return;
  if (msg.map && msg.map !== S.mapId) applyServerMap(msg.map);
  const players = Array.isArray(msg.players) ? msg.players : [];
  const map = new Map();
  for (const p of players) map.set(p.id, p);
  const sp = map.get(S.you);
  if (!sp || !msg.me) return;
  S.latestSnap = msg;
  S.serverPlayers = map;
  S.me = msg.me;
  // A bolt-action shot is only predicted again after its own input sequence has
  // been acknowledged. This closes the stale-snapshot race where a slow frame
  // could predict a second LR-8 shot while the server was still cycling.
  if (S.boltPendingSeq > 0) {
    const acceptedSeq = Number(msg.me.shotSeq) || 0;
    const ackSeq = Number(msg.ack) || 0;
    if (acceptedSeq >= S.boltPendingSeq) {
      S.boltPendingSeq = 0;
    } else if (ackSeq >= S.boltPendingSeq) {
      // The server processed that input but rejected the shot (reload, death,
      // phase change, etc.). Drop the local prediction so the next shot can
      // retry once the server state allows it.
      S.boltPendingSeq = 0;
      S.boltUntil = 0;
      S.boltDuration = 0;
      S.nextLocalShotAt = 0;
    }
  }
  S.phase = msg.phase;
  if (msg.mode) S.mode = msg.mode;
  if (Array.isArray(msg.teamScores)) S.teamScores = [Number(msg.teamScores[0]) || 0, Number(msg.teamScores[1]) || 0];
  S.targetKills = msg.targetKills || S.targetKills;
  S.timeLeft = msg.timeLeft;
  if (msg.phase === 'waiting' && S.engaged) {
    S.engaged = false;
    S.firing = false;
    S.adsHeld = false;
    S.keys = Object.create(null);
    S.inputAcc = 0;
    releasePointerLock();
  }

  const firstSnap = !S.predReady;
  const startSnap = S.awaitingStartSnap;
  const meBase = () => ({
    x: sp.x,
    y: sp.y,
    z: sp.z,
    vx: msg.me.vx || 0,
    vy: msg.me.vy || 0,
    vz: msg.me.vz || 0,
    onGround: !!msg.me.g,
    crouch: !!msg.me.cr,
    sliding: (msg.me.sl || 0) > 0 && sp.sl === 1,
    slideTimer: msg.me.sl || 0,
    slideCooldown: msg.me.sc || 0,
    slideDirX: msg.me.sdx || 0,
    slideDirZ: msg.me.sdz || 0,
    wallTouch: !!msg.me.wt,
    wallNx: msg.me.wnx || 0,
    wallNz: msg.me.wnz || 0,
    wallJumpCooldown: msg.me.wj || 0,
    ads: !!sp.a,
    lean: Number(sp.ln) || 0,
  });
  if (firstSnap || startSnap) {
    S.pred = meBase();
    S.predReady = true;
    S.ack = msg.ack;
    S.pending = [];
    S.inputAcc = 0;
    S.corrX = 0;
    S.corrZ = 0;
    S.camKick = 0;
    S.landDip = 0;
    S.awaitingStartSnap = false;
    S.snapYawNext = true;
    S.firing = false;
    S.mouseDown = false;
    S.adsHeld = false;
    S.switchLockUntil = 0;
    S.lastLocalShotAt = -9999;
    S.nextLocalShotAt = 0;
    S.boltUntil = 0;
    S.boltDuration = 0;
  S.boltPendingSeq = 0;
    S.leanSmooth = 0;
    S.eyeSmooth = PLAYER.eyeHeight;
    S.slideSmooth = 0;
    S.adsSmooth = 0;
    S.prevSliding = false;
  } else if (!sp.alive || msg.phase !== 'playing') {
    S.pred = { ...meBase(), vx: 0, vz: 0, sliding: false, slideTimer: 0 };
    S.pending = [];
    S.corrX = 0;
    S.corrZ = 0;
  } else {
    S.ack = msg.ack;
    S.pending = S.pending.filter((c) => c.seq > msg.ack);
    const base = meBase();
    const oldX = S.pred.x;
    const oldZ = S.pred.z;
    for (const c of S.pending) stepPlayer(base, c, TICK_DT, currentMap());
    const ex = oldX - base.x;
    const ez = oldZ - base.z;
    const err = Math.hypot(ex, ez);
    S.pred = base;
    if (err > 1.8) {
      S.corrX = 0;
      S.corrZ = 0;
    } else if (err > 0.01) {
      S.corrX = clamp(S.corrX + ex, -0.65, 0.65);
      S.corrZ = clamp(S.corrZ + ez, -0.65, 0.65);
    }
  }
  if (S.snapYawNext) {
    S.yaw = sp.yaw;
    S.pitch = sp.pitch;
    S.snapYawNext = false;
  }

  // Keep our locally predicted weapon slot unless the server disagrees for a
  // sustained period (e.g. a switch request was rejected around a death).
  const serverSlot = clamp(Number(msg.me.weapon) || 0, 0, S.weapons.length - 1);
  const alive = sp.alive === 1;
  if (
    firstSnap ||
    startSnap ||
    (!S.prevAlive && alive) ||
    (serverSlot !== S.weaponSlot && now - S.lastSwitchAt > 650)
  ) {
    S.weaponSlot = serverSlot;
    S.switchLockUntil = 0;
    S.lastLocalShotAt = -9999;
  }

  // Ammo prediction bookkeeping for the currently selected weapon slot.
  const sw = S.weaponSlot;
  const slotState = msg.me.weapons?.[sw] || { ammo: msg.me.ammo, reload: msg.me.reload };
  const wasReloading = S.lastSnapReload > 0;
  // While a burst is in flight the local prediction can be a shot ahead of the
  // server. Trust the server whenever it has had time to catch up (170 ms after
  // the last local shot), during reloads, on slot changes, or if it reports
  // fewer rounds than we predicted.
  const settled = now - S.lastLocalShotAt > 170;
  if (
    slotState.reload > 0 ||
    wasReloading ||
    S.lastSnapSlot !== sw ||
    settled ||
    slotState.ammo < S.localAmmo
  ) {
    S.localAmmo = slotState.ammo;
    S.lastSnapAmmo = slotState.ammo;
  }
  if (slotState.reload === 0 && wasReloading) S.localReloadUntil = 0;
  S.lastSnapReload = slotState.reload;
  S.lastSnapSlot = sw;

  if (S.prevAlive && !alive) {
    S.firing = false;
    S.mouseDown = false;
    S.adsHeld = false;
    S.deathT = 0;
    S.localReloadUntil = 0;
    S.jumpQueued = false;
    S.nextLocalShotAt = 0;
    S.boltUntil = 0;
    S.boltDuration = 0;
  S.boltPendingSeq = 0;
    S.leanSmooth = 0;
    S.keys = Object.create(null);
    S.prevSliding = false;
    S.slideSmooth = 0;
  } else if (!S.prevAlive && alive) {
    S.deathT = 0;
    S.killedBy = null;
    S.snapYawNext = true;
    S.firing = false;
    S.mouseDown = false;
    S.adsHeld = false;
    S.localAmmo = slotState.ammo;
    S.lastSnapAmmo = slotState.ammo;
    S.localReloadUntil = 0;
    S.eyeSmooth = PLAYER.eyeHeight;
    S.slideSmooth = 0;
    S.adsSmooth = 0;
    S.prevSliding = false;
    S.switchLockUntil = 0;
    S.lastLocalShotAt = -9999;
    S.nextLocalShotAt = 0;
    S.boltUntil = 0;
    S.boltDuration = 0;
  S.boltPendingSeq = 0;
    if (S.phase === 'playing') audio.respawn();
  }
  S.prevAlive = alive;

  // Feed interpolation samples for every remote combatant.
  for (const p of players) {
    if (p.id === S.you) continue;
    const actor = S.actors.get(p.id);
    if (!actor) continue;
    actor.samples.push({ time: now, data: p });
    if (actor.samples.length > 30) actor.samples.splice(0, actor.samples.length - 24);
  }

  updateVitalsUI();
  updateTimerUI();
  updateRoomUI();
  if (S.scoreboardHeld) renderScoreboard();
}

function mixState(a, b, k) {
  if (a.alive === 1 && b.alive === 1) {
    return {
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
      z: a.z + (b.z - a.z) * k,
      yaw: a.yaw + wrapAngle(b.yaw - a.yaw) * k,
      pitch: a.pitch + (b.pitch - a.pitch) * k,
      ln: (Number(a.ln) || 0) + ((Number(b.ln) || 0) - (Number(a.ln) || 0)) * k,
      alive: 1,
      hp: b.hp,
      sh: b.sh ?? 0,
      c: k < 0.5 ? a.c || 0 : b.c || 0,
      sl: k < 0.5 ? a.sl || 0 : b.sl || 0,
      w: b.w ?? a.w ?? 0,
    };
  }
  if (a.alive !== b.alive) {
    const aliveNow = k < 0.5 ? a.alive : b.alive;
    if (aliveNow === 1) {
      return { x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, ln: Number(b.ln) || 0, alive: 1, hp: b.hp, sh: b.sh ?? 0, c: b.c || 0, sl: b.sl || 0, w: b.w ?? a.w ?? 0 };
    }
    const dead = a.alive === 0 ? a : b;
    return { x: dead.x, y: dead.y, z: dead.z, yaw: dead.yaw, pitch: dead.pitch, ln: 0, alive: 0, hp: 0, sh: 0, c: 0, sl: 0 };
  }
  // Both dead: keep the last death pose.
  return { x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, ln: 0, alive: 0, hp: 0, sh: 0, c: 0, sl: 0 };
}

function sampleActor(actor, t) {
  const samples = actor.samples;
  if (!samples.length) return null;
  if (samples.length === 1 || t <= samples[0].time) return samples[0].data;
  const last = samples[samples.length - 1];
  if (t >= last.time) return last.data;
  for (let i = samples.length - 1; i > 0; i--) {
    const a = samples[i - 1];
    const b = samples[i];
    if (a.time <= t) {
      const span = b.time - a.time || 1;
      return mixState(a.data, b.data, clamp((t - a.time) / span, 0, 1));
    }
  }
  return last.data;
}

function onShot(m) {
  if (S.view !== 'combat') return;
  const w = WEAPONS[m.w || 0] || WEAPONS[0];
  const paths = Array.isArray(m.paths) && m.paths.length ? m.paths : [m.to];
  if (m.by === S.you) {
    const from = engine.getMuzzleWorld(new THREE.Vector3());
    const impactColor = m.hs ? '#ffd48a' : paletteOf(m.hit || 0).body;
    for (const endpoint of paths) {
      engine.spawnTracer(from, endpoint, { color: w.color, width: w.pellets > 1 ? 0.01 : 0.013, life: 0.07 });
      engine.spawnImpact(endpoint, { color: impactColor, big: false });
    }
    if (m.hit) {
      showHitmarker(m.hs ? 'head' : 'hit');
      audio.hit(!!m.hs, false);
    }
  } else {
    const actor = S.actors.get(m.by);
    let from;
    if (actor) {
      actor.avatar.root.updateMatrixWorld(true);
      const muzzleZ = m.w === 2 ? -1.12 : -0.82;
      from = actor.avatar.gun.localToWorld(new THREE.Vector3(0, 0.01, muzzleZ));
    } else {
      from = new THREE.Vector3(m.to[0], m.to[1], m.to[2]);
    }
    const hitPal = m.hit ? paletteOf(m.hit) : null;
    for (const endpoint of paths) {
      engine.spawnTracer(from, endpoint, { color: w.color, width: w.pellets > 1 ? 0.007 : 0.009, life: 0.06 });
      engine.spawnImpact(endpoint, { color: hitPal ? hitPal.body : w.color, big: false });
    }
    const dist = from.distanceTo(camera.position);
    audio.shoot(false, Math.pow(clamp(1 - dist / 72, 0.05, 1), 1.5), w.id);
  }
}

function onHurt(m) {
  if (S.view !== 'combat') return;
  S.damageFlash = Math.min(1, S.damageFlash + 0.46 + (Number(m.dmg) || 0) / 100);
  S.hurtFlash = 1;
  const attacker = S.serverPlayers.get(m.from);
  if (attacker && S.pred) {
    const dx = attacker.x - S.pred.x;
    const dz = attacker.z - S.pred.z;
    const right = dx * Math.cos(S.yaw) - dz * Math.sin(S.yaw);
    const forward = -dx * Math.sin(S.yaw) - dz * Math.cos(S.yaw);
    S.hurtAngle = Math.atan2(right, forward);
    el.hurtRing.style.setProperty('--hurt-angle', `${S.hurtAngle.toFixed(3)}rad`);
  }
  audio.hurt(m.dmg);
}

function onKill(m) {
  if (S.view !== 'combat') return;
  addKillFeed(m);
  const victimPal = paletteOf(m.victim);
  if (m.killer === S.you) {
    showHitmarker('kill');
    audio.hit(!!m.hs, true);
    audio.eliminate();
  } else if (m.victim === S.you) {
    S.killedBy = nameOf(m.killer, '对手');
    S.damageFlash = 1;
  }
  const vp = S.serverPlayers.get(m.victim);
  if (vp) {
    engine.spawnImpact([vp.x, Math.max(0.5, vp.y + 1.15), vp.z], { color: victimPal.body, big: true });
  }
}

function onRoundStart() {
  if (S.view !== 'combat') return;
  clearRoomAction();
  if (el.roomWaitStatus) setText(el.roomWaitStatus, '');
  clearTimeout(S.hitTimeout);
  S.phase = 'playing';
  S.resultOpen = false;
  S.lastOver = null;
  S.awaitingStartSnap = true;
  S.pending = [];
  S.inputAcc = 0;
  S.keys = Object.create(null);
  S.firing = false;
  S.mouseDown = false;
  S.adsHeld = false;
  resetTouchInputs();
  S.jumpQueued = false;
  S.killedBy = null;
  S.prevAlive = true;
  S.deathT = 0;
  S.localReloadUntil = 0;
  S.localAmmo = weaponOf(0).magSize;
  S.lastSnapAmmo = weaponOf(0).magSize;
  S.lastSnapReload = 0;
  S.lastSnapSlot = 0;
  S.weaponSlot = 0;
  S.switchLockUntil = 0;
  S.lastSwitchAt = -9999;
  S.lastLocalShotAt = -9999;
  S.eyeSmooth = PLAYER.eyeHeight;
  S.slideSmooth = 0;
  S.adsSmooth = 0;
  S.prevSliding = false;
  S.snapYawNext = true;
  S.resultDeadline = 0;
  S.nextLocalShotAt = 0;
  S.boltUntil = 0;
  S.boltDuration = 0;
  S.boltPendingSeq = 0;
  S.leanSmooth = 0;
  S.lastLocalShotAt = -9999;
  S.scoreboardHeld = false;
  toggleHidden(el.result, true);
  toggleHidden(el.pause, true);
  toggleHidden(el.scoreboard, true);
  clearFeed();
  clearCombatFeedback();
  for (const actor of S.actors.values()) {
    actor.samples.length = 0;
    actor.root.classList.remove('show');
    actor.avatar.root.visible = false;
  }
  setText(el.btnRematch.querySelector('span'), '再来一局');
  el.btnRematch.disabled = false;
  updateRoomUI();
  if (S.pointerLocked) {
    S.hasLocked = true;
    S.engaged = true;
    S.paused = false;
    hideFocusCurtain();
  } else {
    S.hasLocked = false;
    showFocusCurtain();
  }
}

// ---------------------------------------------------------------------------
// Combat frame update
// ---------------------------------------------------------------------------

const _v = new THREE.Vector3();
const _proj = new THREE.Vector3();

function buildCommand() {
  const k = S.keys;
  const forward = clamp((k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0) + S.touchForward, -1, 1);
  const strafe = clamp((k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0) + S.touchStrafe, -1, 1);
  const sprint = ((!!(k.ShiftLeft || k.ShiftRight) && forward > 0) || (S.touchSprint && forward > 0));
  const w = weaponOf();
  return {
    forward,
    strafe,
    yaw: S.yaw,
    pitch: S.pitch,
    jump: false,
    sprint,
    crouch: !!k.KeyC || S.touchCrouch,
    ads: S.adsHeld,
    adsSlow: w.adsMoveFactor,
    lean: clamp((k.KeyE ? 1 : 0) - (k.KeyQ ? 1 : 0) + (S.touchLeanRight ? 1 : 0) - (S.touchLeanLeft ? 1 : 0), -1, 1),
  };
}

function localFireReady(now, w, ws) {
  if (!S.firing || !S.engaged || !S.pointerLocked || S.phase !== 'playing' || S.resultOpen || !S.me || !S.prevAlive) return false;
  if (S.localAmmo <= 0) return false;
  if (now < S.switchLockUntil || now < S.nextLocalShotAt || now < S.localReloadUntil) return false;
  if (ws.reload > 0.0001) return false;
  if (w.boltAction) {
    if (S.boltPendingSeq > 0) return false;
    if (now < S.boltUntil) return false;
    // Snapshots are 20 Hz. Avoid a local shot while the server still reports
    // a bolt cycle in progress (otherwise the visual shot would be a ghost).
    if ((Number(S.me.bolt) || 0) > 0.04) return false;
  }
  return true;
}

function applyLocalShot(now, w) {
  engine.onLocalShot(w.kick, w.flashMul);
  audio.shoot(true, 1, w.id);
  // Recoil is applied AFTER this tick's input command was sent, so the server
  // evaluates the shot with the same pre-recoil aim the player saw. The next
  // command carries the recoil-moved aim, matching the local camera.
  S.pitch = clamp(S.pitch + w.recoilPitch + Math.random() * w.recoilRand, -1.45, 1.45);
  S.yaw = wrapAngle(S.yaw + (Math.random() - 0.5) * w.recoilYawRand);
  S.spreadKick = Math.min(22, S.spreadKick + w.spreadKick);
  S.nextLocalShotAt = now + w.fireInterval * 1000;
  S.lastLocalShotAt = now;
  S.localAmmo = Math.max(0, S.localAmmo - 1);
  if (w.boltAction) {
    S.boltUntil = now + w.fireInterval * 1000;
    S.boltDuration = w.fireInterval * 1000;
    // Tie the local bolt cycle to this input's sequence. The next bolt shot is
    // locked until the server confirms (or rejects) that exact sequence.
    S.boltPendingSeq = S.seq;
    // Bolt handle clicks home near the end of the cycle.
    const delay = Math.max(120, w.fireInterval * 1000 - 100);
    setTimeout(() => {
      if (S.view === 'combat') audio.bolt();
    }, delay);
  } else {
    S.boltUntil = 0;
    S.boltDuration = 0;
  S.boltPendingSeq = 0;
  }
  updateVitalsUI();
}

function stepLocalPrediction(dt, now) {
  if (!S.pred || !S.predReady || S.phase !== 'playing' || !S.engaged || S.awaitingStartSnap || !S.prevAlive) {
    S.inputAcc = 0;
    return;
  }
  S.inputAcc += Math.min(dt, 0.1);
  const maxSteps = 4;
  const w = weaponOf();
  const ws = S.me?.weapons?.[S.weaponSlot] || { reload: S.me?.reload || 0 };
  let steps = 0;
  while (S.inputAcc >= TICK_DT && steps < maxSteps) {
    S.inputAcc -= TICK_DT;
    steps++;
    const cmd = buildCommand();
    S.seq++;
    cmd.seq = S.seq;
    const fireThisTick = localFireReady(now, w, ws);
    cmd.fire = fireThisTick;
    if (S.jumpQueued) {
      cmd.jump = true;
      S.jumpQueued = false;
    }
    const wasGround = S.pred.onGround;
    const vyBefore = S.pred.vy;
    const wasSliding = !!S.pred.sliding;
    stepPlayer(S.pred, cmd, TICK_DT, currentMap());
    if (!wasGround && S.pred.onGround) {
      S.landDip = Math.min(0.15, S.landDip + Math.min(0.1, Math.abs(vyBefore) * 0.012));
      if (Math.abs(vyBefore) > 3.2) audio.land();
    }
    if (!wasSliding && S.pred.sliding) audio.slide();
    S.prevSliding = !!S.pred.sliding;
    S.pending.push(cmd);
    if (S.pending.length > 64) S.pending.splice(0, S.pending.length - 48);
    net.send({
      t: 'input',
      seq: cmd.seq,
      forward: cmd.forward,
      strafe: cmd.strafe,
      yaw: r4(cmd.yaw),
      pitch: r4(cmd.pitch),
      jump: cmd.jump,
      sprint: cmd.sprint,
      crouch: cmd.crouch,
      ads: cmd.ads,
      adsSlow: cmd.adsSlow,
      fire: cmd.fire,
      lean: cmd.lean,
      rtt: Math.round(S.latency),
    });
    if (fireThisTick) applyLocalShot(now, w);
  }
  if (steps >= maxSteps) S.inputAcc = 0;
}

function updateActors(dt, now) {
  const targetTime = now - INTERP_DELAY;
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  for (const actor of S.actors.values()) {
    const st = sampleActor(actor, targetTime);
    if (!st) {
      actor.root.classList.remove('show');
      continue;
    }
    actor.avatar.update(st, dt);
    const lean = Number(st.ln) || 0;
    const leanX = Math.cos(st.yaw) * lean * PLAYER.leanOffset;
    const leanZ = -Math.sin(st.yaw) * lean * PLAYER.leanOffset;
    // Vision cone: actors outside the cone stop rendering, but their sample
    // buffers, interpolation and avatar animation keep running every frame.
    if (!engine.isInVisionCone(st.x + leanX, st.y + 1.15, st.z + leanZ, 1.45)) actor.avatar.root.visible = false;
    const latest = actor.samples.length ? actor.samples[actor.samples.length - 1].data : null;
    let show = false;
    let px = 0;
    let py = 0;
    if (latest && latest.alive === 1 && st.alive === 1) {
      const low = !!(st.c || st.sl);
      _v.set(st.x + leanX, st.y + (low ? 1.46 : 2.06), st.z + leanZ);
      const dist = _v.distanceTo(camera.position);
      if (dist < 64) {
        if (now >= actor.nextLosAt) {
          actor.nextLosAt = now + 150;
          actor.losVisible = hasLineOfSight(camera.position.x, camera.position.y, camera.position.z, st.x + leanX, st.y + (low ? 0.65 : 1.2), st.z + leanZ, currentMap());
        }
        if (actor.losVisible) {
          _proj.copy(_v).project(camera);
          if (_proj.z > -1 && _proj.z < 1 && Math.abs(_proj.x) < 1.12 && Math.abs(_proj.y) < 1.16) {
            px = (_proj.x * 0.5 + 0.5) * w;
            py = (-_proj.y * 0.5 + 0.5) * h;
            show = true;
          }
        }
      }
    }
    if (show && !engine.isInVisionCone(st.x + leanX, st.y + 1.3, st.z + leanZ, 1.6)) show = false;
    actor.root.classList.toggle('show', show);
    if (show) {
      actor.root.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -100%)`;
      actor.fill.style.width = `${clamp(((latest.hp + (latest.sh || 0)) / (100 + SHIELD.max)) * 100, 0, 100)}%`;
    }
  }
}

function updateCombat(dt, now) {
  const pred = S.pred;
  if (!pred) {
    engine.updateView(dt, { visible: false });
    return;
  }
  const alive = !!S.prevAlive;
  const speed = Math.hypot(pred.vx, pred.vz);
  const w = weaponOf();
  const slidingNow = alive && !!pred.sliding;
  const crouchedNow = alive && !!(pred.crouch || pred.sliding);
  S.slideSmooth += ((slidingNow ? 1 : 0) - S.slideSmooth) * Math.min(1, dt * 11);
  const adsNow = alive && !!pred.ads && !slidingNow && S.phase === 'playing' && S.engaged;
  S.adsSmooth += ((adsNow ? 1 : 0) - S.adsSmooth) * Math.min(1, dt * 12 * Math.max(0.25, w.adsSpeedMul || 1));
  const eyeTarget = crouchedNow ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight;
  S.eyeSmooth += (eyeTarget - S.eyeSmooth) * Math.min(1, dt * (crouchedNow ? 15 : 11));
  const hipFov = 78 + S.moveAmt * 2.4 + S.slideSmooth * 4.2;
  const targetFov = alive ? hipFov + (w.adsFov - hipFov) * S.adsSmooth : 78;
  if (Math.abs(camera.fov - targetFov) > 0.02) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 10);
    camera.updateProjectionMatrix();
  }
  const moveTarget = alive && pred.onGround && S.engaged ? clamp(speed / PLAYER.speed, 0, 1.3) : 0;
  S.moveAmt += (moveTarget - S.moveAmt) * Math.min(1, dt * 10);
  if (alive) S.bobTime += dt * (2.4 + speed * 1.45 + S.moveAmt * 2.2);
  else S.bobTime += dt * 0.4;
  if (alive) S.deathT = Math.max(0, S.deathT - dt * 4);
  else S.deathT = Math.min(1, S.deathT + dt * 2.8);
  S.corrX *= Math.exp(-11 * dt);
  S.corrZ *= Math.exp(-11 * dt);
  S.landDip *= Math.exp(-9 * dt);
  S.camKick *= Math.exp(-14 * dt);
  if (S.camKick < 0.00002) S.camKick = 0;
  S.spreadKick *= Math.exp(-4.3 * dt);
  if (S.spreadKick < 0.05) S.spreadKick = 0;

  const strafeInput = alive && S.engaged ? (S.keys.KeyD ? 1 : 0) - (S.keys.KeyA ? 1 : 0) : 0;
  const leanTarget = alive && pred ? pred.lean || 0 : 0;
  S.leanSmooth += (leanTarget - S.leanSmooth) * Math.min(1, dt * 18);
  const rollTarget = alive
    ? -strafeInput * 0.012 * (1 - S.adsSmooth * 0.65) - S.slideSmooth * 0.014 - leanTarget * 0.14
    : 0.32;
  S.camRoll += (rollTarget - S.camRoll) * Math.min(1, dt * 7);

  // Local firing feedback happens in stepLocalPrediction, aligned with the
  // tick's input command. This block only derives HUD state from snapshots.
  const ws = S.me?.weapons?.[S.weaponSlot] || { reload: S.me?.reload || 0 };
  const lowAt = lowAmmoThreshold(w);
  const boltRemaining = w.boltAction ? Math.max(0, S.boltUntil - now, (Number(S.me?.bolt) || 0) * 1000) : 0;
  const boltTotal = Math.max(1, w.fireInterval * 1000);
  const boltProgress = boltRemaining > 0 ? clamp01(1 - boltRemaining / boltTotal) : 0;

  // Camera pose from the predicted player state.
  const cosY = Math.cos(S.yaw);
  const sinY = Math.sin(S.yaw);
  const bobScale = (1 - S.slideSmooth * 0.65) * (1 - S.adsSmooth * 0.72);
  const bobY = Math.sin(S.bobTime * 2) * 0.022 * S.moveAmt * bobScale;
  const bobX = Math.cos(S.bobTime) * 0.024 * S.moveAmt * bobScale;
  const bobRoll = Math.sin(S.bobTime) * 0.006 * S.moveAmt * bobScale;
  const deadEase = 1 - Math.pow(1 - S.deathT, 3);
  const deadDip = deadEase * 1.04;
  const deadForward = deadEase * 0.22;
  const leanX = S.leanSmooth * PLAYER.leanOffset;
  camera.position.set(
    pred.x + S.corrX + cosY * bobX + cosY * leanX,
    pred.y + S.eyeSmooth + bobY - S.landDip - deadDip,
    pred.z + S.corrZ - sinY * bobX - deadForward - sinY * leanX,
  );
  camera.rotation.set(S.pitch + S.camKick + S.deathT * 0.05, S.yaw, S.camRoll + bobRoll);
  camera.updateMatrixWorld(true);

  const reloadProgress = ws.reload > 0.001 ? clamp(1 - ws.reload / w.reloadTime, 0, 1) : 0;
  engine.updateView(dt, {
    visible: alive,
    speedFactor: S.moveAmt,
    mouseDX: S.mouseDX,
    mouseDY: S.mouseDY,
    reload: reloadProgress,
    slide: S.slideSmooth,
    ads: S.adsSmooth,
    adsSpeed: w.adsSpeedMul || 1,
    bolt: boltProgress,
  });
  S.mouseDX = 0;
  S.mouseDY = 0;

  updateActors(dt, now);

  // Vignettes and damage indicators.
  S.damageFlash *= Math.exp(-4.7 * dt);
  if (S.damageFlash < 0.004) S.damageFlash = 0;
  el.damageVignette.style.opacity = S.damageFlash.toFixed(3);
  S.hurtFlash *= Math.exp(-3.3 * dt);
  if (S.hurtFlash < 0.012) S.hurtFlash = 0;
  el.hurtRing.style.opacity = S.hurtFlash.toFixed(2);

  // Crosshair spread.
  const gap = 5 + S.moveAmt * 3.5 + S.spreadKick + (!pred.onGround && alive ? 4.5 : 0);
  el.crosshair.style.setProperty('--gap', `${gap.toFixed(1)}px`);
  el.crosshair.classList.toggle('dead', !alive || S.phase !== 'playing');
  el.crosshair.classList.toggle('ads', S.adsSmooth > 0.55 && alive && S.phase === 'playing');
  el.crosshair.classList.toggle('sniper', S.weaponSlot === 2);
  const sniperNow = S.weaponSlot === 2 && alive && S.engaged && S.phase === 'playing' && !S.resultOpen && S.adsSmooth > 0.25;
  toggleHidden(el.sniperScope, !sniperNow);
  if (sniperNow) el.sniperScope.style.opacity = clamp01((S.adsSmooth - 0.25) / 0.45).toFixed(2);

  // Reload / low-ammo hint under the reticle.
  let hintText = '';
  let hintClass = '';
  if (alive && S.me) {
    if (ws.reload > 0.001) {
      hintText = `换弹中 ${Math.round(reloadProgress * 100)}%`;
      hintClass = 'show';
    } else if (boltRemaining > 0) {
      hintText = `拉栓中 ${Math.round(boltProgress * 100)}%`;
      hintClass = 'show';
    } else if (S.localAmmo <= 0) {
      hintText = '弹匣已空 · 换弹中';
      hintClass = 'show critical';
    } else if (S.localAmmo <= lowAt) {
      hintText = '弹药不足 · 按 R 换弹';
      hintClass = 'show warn';
    }
  }
  setReloadHint(hintText, hintClass);

  // Respawn and protection overlays.
  const showRespawn = !alive && S.phase === 'playing' && !S.resultOpen && S.pointerLocked;
  if (showRespawn) {
    toggleHidden(el.respawnOverlay, false);
    setText(el.respawnCount, Math.max(0, S.me?.respawn || 0).toFixed(1));
    setText(el.killedBy, S.killedBy || '对手');
  } else {
    toggleHidden(el.respawnOverlay, true);
  }
  S.respawnShown = showRespawn;
  const showProtect = alive && S.phase === 'playing' && !S.resultOpen && S.me && S.me.prot > 0.03;
  toggleHidden(el.protectHint, !showProtect);
  if (showProtect) setText(el.protectCount, `${S.me.prot.toFixed(1)}s`);
  S.protectShown = !!showProtect;

  const low = alive && S.phase === 'playing' && !S.resultOpen && S.me && S.me.hp < 35;
  if (low !== S.lowHpShown) {
    S.lowHpShown = low;
    el.lowHpVignette.classList.toggle('show', low);
  }

  // Round restart countdown lives on the result overlay.
  if (S.resultOpen) {
    const remain = Math.max(0, (S.resultDeadline - now) / 1000);
    setText(el.restartCount, String(Math.ceil(remain)));
  }
  updatePingUI();
}

function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
  lastFrame = now;
  engine.updateArena(dt);
  updateLobbyTimers(now);
  if (S.view === 'home') {
    engine.updateMenuCamera(dt);
    engine.updateEffects(dt);
  } else {
    stepLocalPrediction(dt, now);
    updateCombat(dt, now);
    engine.updateEffects(dt);
  }
  updateTouchVisibility();
  engine.render();
  requestAnimationFrame(frame);
}
let lastFrame = performance.now();

// ---------------------------------------------------------------------------
// Lobby and modal helpers
// ---------------------------------------------------------------------------

const MODAL_NODES = () => [el.howModal, el.authModal, el.accountModal, el.friendsModal, el.loadoutModal];

function openModal(id) {
  for (const node of MODAL_NODES()) {
    if (node) node.hidden = node.id !== id;
  }
}

function closeModals() {
  for (const node of MODAL_NODES()) {
    if (node) node.hidden = true;
  }
}

function anyModalOpen() {
  return MODAL_NODES().some((node) => node && !node.hidden);
}

function openHowModal() {
  openModal('how-modal');
}

function closeHowModal() {
  toggleHidden(el.howModal, true);
}

// ---------------------------------------------------------------------------
// Account / auth UI
// ---------------------------------------------------------------------------

function emptySocial() {
  return { friends: [], incoming: [], outgoing: [], invite: null, incomingInvite: null };
}

function storeAuthToken(token) {
  try {
    if (token) localStorage.setItem('rift.token', token);
    else localStorage.removeItem('rift.token');
  } catch {
    /* storage may be unavailable */
  }
}

function resumeAuth() {
  if (!S.authToken || !net || !net.isOpen()) return;
  S.authPendingAction = 'resume';
  net.send({ t: 'auth', token: S.authToken });
}

function setAuthBusy(busy) {
  S.authBusy = busy;
  if (!el.authSubmit) return;
  el.authSubmit.disabled = busy;
  setText(el.authSubmitLabel, busy ? '请稍候…' : S.authMode === 'register' ? '注册并登录' : '登录');
}

function setAuthMode(mode) {
  const register = mode === 'register';
  S.authMode = register ? 'register' : 'login';
  el.authTabLogin.classList.toggle('active', !register);
  el.authTabRegister.classList.toggle('active', register);
  el.authTabLogin.setAttribute('aria-selected', String(!register));
  el.authTabRegister.setAttribute('aria-selected', String(register));
  toggleHidden(el.authNameField, !register);
  if (register && !el.authName.value.trim() && !S.account) el.authName.value = el.callsign.value || '';
  el.authPassword.setAttribute('autocomplete', register ? 'new-password' : 'current-password');
  setText(el.authTitle, register ? '注册账号' : '登录账号');
  setText(el.authError, '');
  setAuthBusy(S.authBusy);
}

function openAuthModal(mode = 'login', message = '') {
  openModal('auth-modal');
  S.authMode = mode;
  setAuthMode(mode);
  setText(el.authError, message || '');
  setTimeout(() => el.authUsername.focus(), 30);
}

function updateAuthUI() {
  const logged = !!S.account;
  setText(el.authBtnLabel, logged ? S.account.name : '登录 / 注册');
  el.btnAuth.classList.toggle('logged-in', logged);
  el.btnAuth.title = logged ? `已登录 @${S.account.username} · UID ${S.account.uid || '—'} · 查看账号与手机号` : '登录或注册账号';
  toggleHidden(el.btnFriends, !logged);
  el.callsign.disabled = logged;
  el.callsign.readOnly = logged;
  el.callsignField.classList.toggle('locked', logged);
  el.randomName.disabled = logged;
  setText(
    el.callsignHint,
    logged ? `正在使用账号呼号 · @${S.account.username} · UID ${S.account.uid || '—'}` : '游客可直接开玩；登录账号后可保存呼号、添加好友并发起约战。',
  );
  if (logged) {
    el.callsign.value = S.account.name;
    S.name = S.account.name;
  }
  updateFriendBadge();
}

function updateAccountUI() {
  if (!S.account) return;
  setText(el.accountUid, S.account.uid || '—');
  setText(el.accountUsername, `@${S.account.username}`);
  setText(el.accountName, S.account.name);
  setText(el.accountPhone, S.account.phoneBound ? `${S.account.phoneMasked} · 已绑定` : '未绑定');
  setText(el.friendMyUid, S.account.uid || '—');
}

function setLoadoutMessage(text, ok = false) {
  if (!el.loadoutMessage) return;
  el.loadoutMessage.className = `form-error${ok ? ' ok' : ''}`;
  setText(el.loadoutMessage, text || '');
}

function describeAttachmentMods(mods = {}) {
  const parts = [];
  const pct = (factor) => `${factor > 1 ? '+' : ''}${Math.round((factor - 1) * 100)}%`;
  if (mods.recoilMul) parts.push(`后坐力 ${pct(mods.recoilMul)}`);
  if (mods.spreadMul) parts.push(`腰射散布 ${pct(mods.spreadMul)}`);
  if (mods.adsSpreadMul) parts.push(`开镜散布 ${pct(mods.adsSpreadMul)}`);
  if (mods.adsSpeedMul) parts.push(`开镜速度 ${pct(mods.adsSpeedMul)}`);
  if (mods.adsFovMul) {
    const m = mods.adsFovMul;
    parts.push(m < 1 ? `放大倍率 +${Math.round((1 / m - 1) * 100)}%` : `放大倍率 -${Math.round((1 - 1 / m) * 100)}%`);
  }
  if (mods.adsMoveMul) parts.push(`开镜移速 ${pct(mods.adsMoveMul)}`);
  if (mods.magMul) parts.push(`弹匣容量 ${pct(mods.magMul)}`);
  if (mods.reloadMul) parts.push(`换弹时间 ${pct(mods.reloadMul)}`);
  if (mods.flashMul) parts.push(`枪口火光 ${pct(mods.flashMul)}`);
  return parts.length ? parts.join(' · ') : '无属性变化';
}

function renderLoadoutStats(index) {
  if (!el.loadoutStats) return;
  const base = WEAPONS[index];
  const w = S.weapons[index] || base;
  const rows = [];
  const push = (label, value, tone = '') => rows.push({ label, value, tone });
  const toneOf = (value, baseValue, betterLower = true) => {
    if (Math.abs(value - baseValue) < 1e-6) return '';
    return (betterLower ? value < baseValue : value > baseValue) ? 'buff' : 'cost';
  };
  push('伤害', `${w.damage}`);
  push('弹匣容量', `${w.magSize} 发`, toneOf(w.magSize, base.magSize, false));
  push('换弹时间', `${w.reloadTime.toFixed(2)} 秒`, toneOf(w.reloadTime, base.reloadTime));
  push('开镜视野', `${w.adsFov.toFixed(1)}° · ${(78 / w.adsFov).toFixed(2)}×`);
  push('后坐力', `×${(w.recoilPitch / base.recoilPitch).toFixed(2)}`, toneOf(w.recoilPitch, base.recoilPitch));
  push('腰射散布', `×${(w.spread / base.spread).toFixed(2)}`, toneOf(w.spread, base.spread));
  push('开镜散布', `×${(w.adsSpreadMul / base.adsSpreadMul).toFixed(2)}`, toneOf(w.adsSpreadMul, base.adsSpreadMul));
  push('开镜速度', `×${w.adsSpeedMul.toFixed(2)}`, toneOf(w.adsSpeedMul, 1, false));
  push('开镜移速', `×${(w.adsMoveFactor / base.adsMoveFactor).toFixed(2)}`, toneOf(w.adsMoveFactor, base.adsMoveFactor, false));
  push('枪口火光', `×${(w.flashMul / base.flashMul).toFixed(2)}`, toneOf(w.flashMul, base.flashMul));
  const frag = document.createDocumentFragment();
  for (const row of rows) {
    const node = document.createElement('div');
    node.className = 'loadout-stat';
    const label = document.createElement('span');
    label.textContent = row.label;
    const value = document.createElement('strong');
    value.textContent = row.value;
    if (row.tone) value.className = row.tone;
    node.append(label, value);
    frag.append(node);
  }
  el.loadoutStats.replaceChildren(frag);
}

function renderLoadout() {
  if (!el.loadoutWeapons || !el.loadoutSlots) return;
  const index = clamp(Number(S.loadoutWeapon) || 0, 0, WEAPONS.length - 1);
  S.loadoutWeapon = index;
  const base = WEAPONS[index];
  const selection = S.loadout[base.id] || {};

  const tabs = document.createDocumentFragment();
  WEAPONS.forEach((weapon, i) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = `loadout-weapon-tab${i === index ? ' active' : ''}`;
    tab.dataset.loadoutWeapon = String(i);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', i === index ? 'true' : 'false');
    const strong = document.createElement('strong');
    strong.textContent = weapon.name;
    const span = document.createElement('span');
    span.textContent = weapon.cls;
    tab.append(strong, span);
    tabs.append(tab);
  });
  el.loadoutWeapons.replaceChildren(tabs);

  const slots = document.createDocumentFragment();
  for (const slot of ATTACHMENT_SLOTS) {
    const allowed = base.attachments?.[slot.id];
    if (!allowed || !allowed.length) continue;
    const section = document.createElement('section');
    section.className = 'loadout-slot';
    const head = document.createElement('div');
    head.className = 'loadout-slot-head';
    const title = document.createElement('strong');
    title.textContent = slot.label;
    const current = document.createElement('span');
    current.textContent = ATTACHMENTS[slot.id]?.[selection[slot.id] || 'none']?.name || '—';
    head.append(title, current);
    const options = document.createElement('div');
    options.className = 'loadout-options';
    for (const optionId of allowed) {
      const option = ATTACHMENTS[slot.id]?.[optionId];
      if (!option) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `loadout-option${selection[slot.id] === optionId ? ' selected' : ''}`;
      button.dataset.loadoutSlot = slot.id;
      button.dataset.loadoutOption = optionId;
      const name = document.createElement('strong');
      name.textContent = option.name;
      const effect = document.createElement('small');
      effect.textContent = describeAttachmentMods(option.mods);
      button.append(name, effect);
      options.append(button);
    }
    section.append(head, options);
    slots.append(section);
  }
  el.loadoutSlots.replaceChildren(slots);
  renderLoadoutStats(index);
}

function openLoadoutModal() {
  if (S.view !== 'home') return;
  openModal('loadout-modal');
  setLoadoutMessage('', false);
  renderLoadout();
}

function changeLoadoutAttachment(index, slotId, optionId) {
  if (S.view !== 'home') return;
  const base = WEAPONS[index];
  if (!base) return;
  const allowed = base.attachments?.[slotId] || [];
  if (!allowed.includes(optionId)) return;
  const next = normalizeLoadout(S.loadout);
  if (!next[base.id] || next[base.id][slotId] === optionId) return;
  next[base.id][slotId] = optionId;
  applyLoadout(next, { persist: true, sync: true });
  const slot = ATTACHMENT_SLOTS.find((item) => item.id === slotId);
  setLoadoutMessage(`${base.name} · ${slot?.label || slotId} 已选择「${ATTACHMENTS[slotId]?.[optionId]?.name || optionId}」`, true);
  audio.ui();
}

function resetCurrentLoadout() {
  const index = clamp(Number(S.loadoutWeapon) || 0, 0, WEAPONS.length - 1);
  const base = WEAPONS[index];
  if (!base) return;
  const next = normalizeLoadout(S.loadout);
  for (const slot of ATTACHMENT_SLOTS) {
    if (next[base.id] && slot.id in next[base.id]) next[base.id][slot.id] = 'none';
  }
  applyLoadout(next, { persist: true, sync: true });
  setLoadoutMessage(`${base.name} 已恢复默认配件`, true);
  audio.uiBack();
}

function onLoadoutMessage(msg) {
  if (!msg || msg.ok === false) {
    const text = msg?.message || '改枪方案保存失败，请重试';
    if (el.loadoutModal && !el.loadoutModal.hidden) setLoadoutMessage(text, false);
    return;
  }
  if (msg.loadout) applyLoadout(msg.loadout, { persist: true, sync: false });
}

function setPhoneHint(text, cls = '') {
  if (!el.phoneHint) return;
  el.phoneHint.className = `phone-hint${cls ? ` ${cls}` : ''}`;
  setText(el.phoneHint, text);
}

function openAccountModal() {
  if (!S.account) {
    openAuthModal('login', '请先登录账号');
    return;
  }
  openModal('account-modal');
  updateAccountUI();
  setText(el.phoneError, '');
  el.phoneInput.value = '';
  el.phoneCodeInput.value = '';
  setPhoneHint('未配置短信网关时，验证码会显示在下方（演示模式）。');
  setText(el.phoneCodeBtn, '获取验证码');
  el.phoneCodeBtn.disabled = false;
  el.phoneBindBtn.disabled = false;
  setText(el.phoneBindBtn, '绑定手机号');
  updatePhoneCooldown(performance.now());
}

function onAuthMessage(msg) {
  clearTimeout(S.authTimer);
  const action = S.authPendingAction;
  const wasLogged = !!S.account;
  const wasModalOpen = !el.authModal.hidden;
  S.authPendingAction = null;
  setAuthBusy(false);
  el.btnLogout.disabled = false;
  if (msg.ok) {
    S.account = msg.account;
    if (msg.loadout && S.view === 'home') applyLoadout(msg.loadout, { persist: true, sync: false });
    S.authToken = msg.token || S.authToken;
    storeAuthToken(S.authToken);
    el.authPassword.value = '';
    setText(el.authError, '');
    updateAuthUI();
    updateAccountUI();
    toggleHidden(el.authModal, true);
    renderFriends();
    renderInviteBanner();
    if (action !== 'resume' || !wasLogged) {
      const text =
        action === 'register'
          ? `注册成功，已登录 ${S.account.name}`
          : action === 'resume'
            ? `欢迎回来，${S.account.name}`
            : `已登录 ${S.account.name}`;
      showToast(text, 'success');
    }
    return;
  }
  if (msg.loggedOut) {
    S.account = null;
    S.authToken = null;
    storeAuthToken(null);
    S.social = emptySocial();
    S.inviteActionPending = false;
    let stored = '';
    try {
      stored = localStorage.getItem('rift.name') || '';
    } catch {
      /* ignore */
    }
    el.callsign.value = [...(stored || randomCallsign())].slice(0, 12).join('');
    S.name = el.callsign.value;
    updateAuthUI();
    renderFriends();
    renderInviteBanner();
    toggleHidden(el.accountModal, true);
    toggleHidden(el.friendsModal, true);
    showToast('已退出登录');
    return;
  }
  // Failure
  if (action === 'resume') {
    S.account = null;
    S.authToken = null;
    storeAuthToken(null);
    S.social = emptySocial();
    let stored = '';
    try {
      stored = localStorage.getItem('rift.name') || '';
    } catch {
      /* ignore */
    }
    el.callsign.value = [...(stored || randomCallsign())].slice(0, 12).join('');
    S.name = el.callsign.value;
    updateAuthUI();
    renderFriends();
    renderInviteBanner();
    if (wasModalOpen) setText(el.authError, msg.message || '登录已过期，请重新登录');
    else if (wasLogged) showToast('登录已过期，请重新登录', 'error');
  } else {
    setText(el.authError, msg.message || (action === 'register' ? '注册失败，请重试' : '登录失败，请重试'));
  }
}

function submitAuthForm(e) {
  e.preventDefault();
  if (S.authBusy) return;
  const mode = S.authMode;
  const username = el.authUsername.value.trim();
  const password = el.authPassword.value;
  if (!username) {
    setText(el.authError, '请输入用户名');
    el.authUsername.focus();
    return;
  }
  if (!password) {
    setText(el.authError, '请输入密码');
    el.authPassword.focus();
    return;
  }
  if (mode === 'register' && [...password].length < 6) {
    setText(el.authError, '密码至少需要 6 位');
    el.authPassword.focus();
    return;
  }
  if (!net.isOpen()) {
    setText(el.authError, '与服务器的连接已断开，请稍候重试');
    return;
  }
  setText(el.authError, '');
  S.authPendingAction = mode;
  setAuthBusy(true);
  const payload =
    mode === 'register'
      ? { t: 'register', username, password, name: el.authName.value.trim() }
      : { t: 'login', username, password };
  if (!net.send(payload)) {
    S.authPendingAction = null;
    setAuthBusy(false);
    setText(el.authError, '发送失败，请检查网络后重试');
    return;
  }
  clearTimeout(S.authTimer);
  S.authTimer = setTimeout(() => {
    if (S.authPendingAction !== mode) return;
    S.authPendingAction = null;
    setAuthBusy(false);
    setText(el.authError, '请求超时，请重试');
  }, 8000);
}

// ---------------------------------------------------------------------------
// Phone binding UI
// ---------------------------------------------------------------------------

function updatePhoneCooldown(now) {
  if (!el.phoneCodeBtn || S.phoneBusy) return;
  const remain = Math.max(0, S.phoneCooldownUntil - now);
  if (remain > 0) {
    el.phoneCodeBtn.disabled = true;
    setText(el.phoneCodeBtn, `${Math.ceil(remain / 1000)}s 后重发`);
  } else if (el.phoneCodeBtn.disabled) {
    el.phoneCodeBtn.disabled = false;
    setText(el.phoneCodeBtn, '获取验证码');
  }
}

function requestPhoneCode() {
  if (!S.account || S.phoneBusy) return;
  const phone = el.phoneInput.value.replace(/[\s-]/g, '');
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    setText(el.phoneError, '请输入正确的 11 位手机号');
    setPhoneHint('未配置短信网关时，验证码会显示在下方（演示模式）。');
    el.phoneInput.focus();
    return;
  }
  if (!net.isOpen()) {
    setText(el.phoneError, '与服务器的连接已断开，请稍候重试');
    return;
  }
  S.phoneBusy = true;
  setText(el.phoneError, '');
  el.phoneCodeBtn.disabled = true;
  setText(el.phoneCodeBtn, '发送中…');
  if (!net.send({ t: 'phone_code', phone })) {
    S.phoneBusy = false;
    el.phoneCodeBtn.disabled = false;
    setText(el.phoneCodeBtn, '获取验证码');
    setText(el.phoneError, '发送失败，请检查网络后重试');
  }
}

function onPhoneCode(msg) {
  S.phoneBusy = false;
  el.phoneCodeBtn.disabled = false;
  setText(el.phoneCodeBtn, '获取验证码');
  if (!msg.ok) {
    setText(el.phoneError, msg.message || '获取验证码失败');
    return;
  }
  setText(el.phoneError, '');
  S.phoneCooldownUntil = performance.now() + Math.max(0, Number(msg.resendIn) || 60) * 1000;
  if (msg.devCode) {
    setPhoneHint(`演示验证码：${msg.devCode}（${Math.max(1, Math.round((Number(msg.expiresIn) || 300) / 60))} 分钟内有效）`, 'dev');
    el.phoneCodeInput.focus();
  } else {
    setPhoneHint(`验证码已发送至 ${msg.phoneMasked || '您的手机'}，5 分钟内有效。`, 'ok');
  }
  updatePhoneCooldown(performance.now());
}

function bindPhone() {
  if (!S.account || S.phoneBusy) return;
  const phone = el.phoneInput.value.replace(/[\s-]/g, '');
  const code = el.phoneCodeInput.value.trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    setText(el.phoneError, '请输入正确的 11 位手机号');
    el.phoneInput.focus();
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    setText(el.phoneError, '请输入 6 位验证码');
    el.phoneCodeInput.focus();
    return;
  }
  if (!net.isOpen()) {
    setText(el.phoneError, '与服务器的连接已断开，请稍候重试');
    return;
  }
  S.phoneBusy = true;
  setText(el.phoneError, '');
  el.phoneBindBtn.disabled = true;
  setText(el.phoneBindBtn, '绑定中…');
  if (!net.send({ t: 'phone_bind', phone, code })) {
    S.phoneBusy = false;
    el.phoneBindBtn.disabled = false;
    setText(el.phoneBindBtn, '绑定手机号');
    setText(el.phoneError, '发送失败，请检查网络后重试');
  }
}

function onPhoneBind(msg) {
  S.phoneBusy = false;
  el.phoneBindBtn.disabled = false;
  setText(el.phoneBindBtn, '绑定手机号');
  if (!msg.ok) {
    setText(el.phoneError, msg.message || '绑定手机号失败');
    return;
  }
  S.account = msg.account;
  S.phoneCooldownUntil = 0;
  el.phoneCodeBtn.disabled = false;
  setText(el.phoneCodeBtn, '获取验证码');
  el.phoneInput.value = '';
  el.phoneCodeInput.value = '';
  setText(el.phoneError, '');
  setPhoneHint('绑定成功，手机号已验证。', 'ok');
  updateAuthUI();
  updateAccountUI();
  showToast('手机号绑定成功', 'success');
}

// ---------------------------------------------------------------------------
// Friends UI
// ---------------------------------------------------------------------------

function updateFriendBadge() {
  if (!el.friendsBadge) return;
  const count = (S.social?.incoming?.length || 0) + (S.social?.incomingInvite ? 1 : 0);
  toggleHidden(el.friendsBadge, !S.account || count === 0);
  setText(el.friendsBadge, count > 9 ? '9+' : String(count));
}

function setFriendMessage(text, ok = false) {
  if (!el.friendMessage) return;
  el.friendMessage.className = `form-error${ok ? ' ok' : ''}`;
  setText(el.friendMessage, text || '');
}

function normalizeUidInput(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^uid[\s:_#-]*/i, '')
    .replace(/[\s-]+/g, '');
}

function setFriendUidBusy(busy) {
  S.friendUidPending = busy;
  if (!el.friendUidBtn) return;
  el.friendUidBtn.disabled = busy;
  setText(el.friendUidBtn, busy ? '发送中…' : '添加好友');
}

function openFriendsModal() {
  if (!S.account) {
    openAuthModal('login', '登录后即可添加好友、发起 1v1 约战');
    return;
  }
  openModal('friends-modal');
  setText(el.friendMessage, '');
  el.friendMessage.className = 'form-error';
  el.friendUsername.value = '';
  el.friendUid.value = '';
  setFriendUidBusy(false);
  S.friendSearch = { query: '', results: [] };
  updateAccountUI();
  renderFriendSearch();
  renderFriends();
  if (net.isOpen()) net.send({ t: 'social' });
}

function friendStatusLabel(status) {
  return status === 'online' ? '在线 · 可约战' : status === 'busy' ? '对战中 / 匹配中' : '离线';
}

function createAvatar(name) {
  const avatar = document.createElement('span');
  avatar.className = 'friend-avatar';
  avatar.textContent = [...String(name || '?')][0]?.toUpperCase() || '?';
  return avatar;
}

function createFriendInfo(name, username, status, uid, remote = false) {
  const info = document.createElement('div');
  info.className = 'friend-info';
  const strong = document.createElement('strong');
  strong.textContent = name || username || '未知玩家';
  const sub = document.createElement('span');
  const identity = `${uid ? `UID ${uid} · ` : ''}@${username || '—'}${remote ? ' · 跨服' : ''}`;
  if (status) {
    const dot = document.createElement('i');
    dot.className = `friend-status-dot ${status}`;
    sub.append(dot, document.createTextNode(`${identity} · ${friendStatusLabel(status)}`));
  } else {
    sub.textContent = identity;
  }
  info.append(strong, sub);
  return info;
}

function renderFriendSearch() {
  if (!el.friendSearchSection) return;
  const results = S.friendSearch?.results || [];
  toggleHidden(el.friendSearchSection, results.length === 0);
  if (el.friendSearchCount) setText(el.friendSearchCount, String(results.length));
  const frag = document.createDocumentFragment();
  for (const r of results) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    row.append(createAvatar(r.name), createFriendInfo(r.name, r.username, r.status, r.uid));
    const actions = document.createElement('div');
    actions.className = 'friend-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    if (r.relation === 'friend') {
      btn.textContent = '已是好友';
      btn.disabled = true;
    } else if (r.relation === 'outgoing') {
      btn.textContent = '已申请';
      btn.disabled = true;
    } else if (r.relation === 'incoming') {
      btn.textContent = '通过申请';
      btn.dataset.addFriend = r.username;
      btn.dataset.targetUid = r.uid || '';
    } else {
      btn.textContent = '添加好友';
      btn.dataset.addFriend = r.username;
      btn.dataset.targetUid = r.uid || '';
    }
    actions.append(btn);
    row.append(actions);
    frag.append(row);
  }
  el.friendSearchResults.replaceChildren(frag);
}

function onFriendSearch(msg) {
  S.friendSearch = {
    query: String(msg.query || ''),
    results: Array.isArray(msg.results) ? msg.results : [],
  };
  renderFriendSearch();
  if (msg.ok === false) {
    setFriendMessage(msg.message || '搜索失败，请重试');
    return;
  }
  const n = S.friendSearch.results.length;
  if (n === 0) {
    setFriendMessage(S.friendSearch.query
      ? `没有找到与「${S.friendSearch.query}」匹配的用户名或呼号（请确认对方已在当前服务器注册，或改用 8 位 UID 直接添加）`
      : '', false);
  } else {
    setFriendMessage(`找到 ${n} 位玩家，点击「添加好友」发送申请`, true);
  }
}

function renderFriends() {
  if (!el.friendList) return;
  const social = S.social || emptySocial();
  const incoming = social.incoming || [];
  const outgoing = social.outgoing || [];
  const friends = social.friends || [];
  toggleHidden(el.friendRequestsSection, incoming.length === 0);
  toggleHidden(el.friendOutgoingSection, outgoing.length === 0);
  setText(el.friendRequestCount, String(incoming.length));
  setText(el.friendOutgoingCount, String(outgoing.length));
  setText(el.friendCount, String(friends.length));

  const reqFrag = document.createDocumentFragment();
  for (const req of incoming) {
    const from = req.from || {};
    const row = document.createElement('div');
    row.className = 'friend-row request';
    row.append(createAvatar(from.name), createFriendInfo(from.name, from.username, from.status, from.uid, !!from.remote));
    const actions = document.createElement('div');
    actions.className = 'friend-actions';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'btn btn-primary';
    accept.dataset.acceptRequest = req.id;
    accept.textContent = '通过';
    const decline = document.createElement('button');
    decline.type = 'button';
    decline.className = 'btn btn-ghost';
    decline.dataset.declineRequest = req.id;
    decline.textContent = '拒绝';
    actions.append(accept, decline);
    row.append(actions);
    reqFrag.append(row);
  }
  el.friendRequests.replaceChildren(reqFrag);

  const outFrag = document.createDocumentFragment();
  for (const req of outgoing) {
    const to = req.to || {};
    const row = document.createElement('div');
    row.className = 'friend-row';
    row.append(createAvatar(to.name), createFriendInfo(to.name, to.username, to.status, to.uid, !!to.remote));
    const wait = document.createElement('span');
    wait.className = 'friend-waiting';
    wait.textContent = '等待通过';
    row.append(wait);
    outFrag.append(row);
  }
  el.friendOutgoing.replaceChildren(outFrag);

  const listFrag = document.createDocumentFragment();
  if (friends.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'friend-empty';
    empty.textContent = '还没有好友，输入对方的 8 位 UID 直接添加，或按用户名 / 游戏呼号搜索。';
    listFrag.append(empty);
  }
  const invite = social.invite || null;
  const incomingInvite = social.incomingInvite || null;
  const selfBusy = !!S.queue || S.joining;
  for (const friend of friends) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    row.append(createAvatar(friend.name), createFriendInfo(friend.name, friend.username, friend.status, friend.uid, !!friend.remote));
    const actions = document.createElement('div');
    actions.className = 'friend-actions';
    const inviteBtn = document.createElement('button');
    inviteBtn.type = 'button';
    inviteBtn.className = 'btn btn-primary';
    inviteBtn.dataset.inviteFriend = friend.id;
    let label = '约战 1V1';
    let disabled = false;
    if (invite && invite.to?.id === friend.id) {
      label = '已邀请';
      disabled = true;
    } else if (invite) {
      label = '约战中';
      disabled = true;
    } else if (incomingInvite) {
      label = '待处理邀请';
      disabled = true;
    } else if (selfBusy) {
      label = '匹配中';
      disabled = true;
    } else if (friend.remote) {
      label = '需同服约战';
      disabled = true;
    } else if (friend.status === 'busy') {
      label = '对战中';
      disabled = true;
    } else if (friend.status !== 'online') {
      label = '离线';
      disabled = true;
    }
    inviteBtn.textContent = label;
    inviteBtn.disabled = disabled;
    inviteBtn.title = friend.remote
      ? '好友在另一台 RIFT 服务器上；双方进入同一台服务器后才能发起约战'
      : disabled ? '只有在线且空闲的好友可以约战' : `向 ${friend.name} 发起好友单挑 1V1`;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'friend-remove';
    removeBtn.dataset.removeFriend = friend.id;
    removeBtn.textContent = '移除';
    removeBtn.title = `删除好友 ${friend.name}`;
    actions.append(inviteBtn, removeBtn);
    row.append(actions);
    listFrag.append(row);
  }
  el.friendList.replaceChildren(listFrag);

  toggleHidden(el.friendInvitePanel, !invite);
  if (invite) {
    setText(el.friendInviteTitle, `等待 ${invite.to?.name || '好友'} 接受约战`);
    const seconds = Math.max(1, Math.round((Number(invite.expiresIn) || 60000) / 1000));
    setText(el.friendInviteDetail, `邀请 ${seconds} 秒内有效 · 接受后自动进入私密单挑房间`);
    el.friendInviteCancel.disabled = false;
  }
}

function renderInviteBanner() {
  if (!el.duelInviteBanner) return;
  const invite = S.social?.incomingInvite;
  const show = !!invite && !!S.account && S.view === 'home';
  toggleHidden(el.duelInviteBanner, !show);
  if (!show) return;
  setText(el.duelInviteText, `${invite.from?.name || '好友'} 邀请你单挑 1V1`);
  el.duelInviteAccept.disabled = S.inviteActionPending;
  el.duelInviteDecline.disabled = S.inviteActionPending;
}

function onSocialMessage(msg) {
  S.social = {
    friends: Array.isArray(msg.friends) ? msg.friends : [],
    incoming: Array.isArray(msg.incoming) ? msg.incoming : [],
    outgoing: Array.isArray(msg.outgoing) ? msg.outgoing : [],
    invite: msg.invite || null,
    incomingInvite: msg.incomingInvite || null,
  };
  S.inviteActionPending = false;
  updateFriendBadge();
  renderFriends();
  renderInviteBanner();
}

function onFriendResult(msg) {
  S.inviteActionPending = false;
  const wasUidPending = S.friendUidPending;
  setFriendUidBusy(false);
  if (wasUidPending && msg.ok && el.friendUid) el.friendUid.value = '';
  const text = msg.message || (msg.ok ? '操作成功' : '操作失败');
  setFriendMessage(text, !!msg.ok);
  showToast(text, msg.ok ? 'success' : 'error');
  updateFriendBadge();
  renderFriends();
  renderInviteBanner();
  renderFriendSearch();
  // Refresh search results so the button text (已申请 / 已是好友 / 通过申请)
  // follows the new relationship state.
  if (msg.ok && net && net.isOpen() && S.friendSearch?.query) {
    net.send({ t: 'friend_search', query: S.friendSearch.query });
  }
}

function onFriendInviteSent(msg) {
  if (msg.invite) S.social.invite = msg.invite;
  S.inviteActionPending = false;
  setFriendMessage(`已向 ${msg.invite?.to?.name || '好友'} 发出约战邀请，等待对方接受…`, true);
  updateFriendBadge();
  renderFriends();
}

function onFriendInvite(msg) {
  if (!msg.invite) return;
  S.social.incomingInvite = msg.invite;
  S.inviteActionPending = false;
  updateFriendBadge();
  renderFriends();
  renderInviteBanner();
  showToast(`${msg.invite.from?.name || '好友'} 邀请你单挑 1V1`, 'info', 3600);
}

function onFriendInviteResult(msg) {
  S.inviteActionPending = false;
  if (S.social.invite?.id === msg.id) S.social.invite = null;
  if (S.social.incomingInvite?.id === msg.id) S.social.incomingInvite = null;
  let text = '约战邀请已结束';
  let type = 'info';
  if (msg.accepted) {
    text = '好友接受了约战，正在进入私密房间…';
    type = 'success';
  } else if (msg.expired) text = '约战邀请已超时';
  else if (msg.declined) text = '好友婉拒了这次约战';
  else if (msg.cancelled) text = msg.reason === 'offline' ? '好友已离线，约战邀请已取消' : '约战邀请已取消';
  setFriendMessage(text, !!msg.accepted);
  showToast(text, type);
  updateFriendBadge();
  renderFriends();
  renderInviteBanner();
}

// ---------------------------------------------------------------------------
// 5V5 matchmaking UI
// ---------------------------------------------------------------------------

function hideQueuePanel() {
  S.queue = null;
  S.queuePlayersKey = '';
  if (el.queuePanel) toggleHidden(el.queuePanel, true);
  if (el.roomPanel) toggleHidden(el.roomPanel, true);
  S.roomPanelMode = null;
  if (el.deployMain) toggleHidden(el.deployMain, false);
  if (el.deployKicker) setText(el.deployKicker, '选择模式');
  if (el.deployId) setText(el.deployId, '3 MODES / ONLINE');
  if (el.queueCancel) {
    el.queueCancel.disabled = false;
    setText(el.queueCancel, '取消匹配');
  }
}

function ruleDurationText(ms) {
  if (ms >= 60000 && ms % 60000 === 0) return `${ms / 60000} 分钟`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)} 秒`;
  return `${Math.round(ms)} 毫秒`;
}

function onQueueMessage(msg) {
  if (S.view === 'combat') resetToHome();
  clearTimeout(S.joinTimer);
  S.pendingJoin = null;
  setBusy(false);
  S.view = 'home';
  document.getElementById('app').dataset.view = 'home';
  toggleHidden(el.home, false);
  toggleHidden(el.hud, true);
  S.queue = {
    count: Number(msg.count) || 0,
    stage: msg.stage || 'none',
    until: performance.now() + Math.max(0, Number(msg.remainingMs) || 0),
    slowMs: Number(msg.slowMs) || 300000,
    fastMs: Number(msg.fastMs) || 60000,
    slowAt: Number(msg.slowAt) || 2,
    fastAt: Number(msg.fastAt) || 4,
    maxMatch: Number(msg.maxMatch) || 10,
    players: Array.isArray(msg.players) ? msg.players : [],
  };
  S.queuePlayersKey = '';
  toggleHidden(el.deployMain, true);
  toggleHidden(el.queuePanel, false);
  setText(el.deployKicker, '正在匹配');
  setText(el.deployId, '5V5 / QUEUE');
  setText(el.queueRuleSlow, `${ruleDurationText(S.queue.slowMs)}倒计时`);
  setText(el.queueRuleFast, `缩短至 ${ruleDurationText(S.queue.fastMs)}`);
  el.queueCancel.disabled = false;
  setText(el.queueCancel, '取消匹配');
  releasePointerLock();
  renderQueueUI(performance.now());
}

function renderQueueUI(now) {
  const q = S.queue;
  if (!q) return;
  const remain = Math.max(0, q.until - now);
  setText(el.queueCount, `队列 ${q.count} 人`);
  let hint = `等待至少 ${q.slowAt} 名玩家加入后开始倒计时`;
  let time = '--:--';
  if (q.stage === 'fast') {
    hint = `已有 ${q.count} 人 · ${q.fastAt} 人及以上已触发快速匹配，倒计时缩短为 ${ruleDurationText(q.fastMs)}`;
    time = formatTime(remain / 1000);
  } else if (q.stage === 'slow') {
    hint = `已有 ${q.count} 人 · ${q.slowAt}-${q.fastAt - 1} 人时使用${ruleDurationText(q.slowMs)}倒计时；第 ${q.fastAt} 人加入后缩短为 ${ruleDurationText(q.fastMs)}`;
    time = formatTime(remain / 1000);
  }
  if (q.stage !== 'none' && remain <= 0) {
    hint = '倒计时结束，正在创建对局…';
    time = '00:00';
  }
  setText(el.queueHint, hint);
  setText(el.queueTime, time);
  const key = q.players.join('\u0001');
  if (key !== S.queuePlayersKey) {
    S.queuePlayersKey = key;
    const frag = document.createDocumentFragment();
    for (const name of q.players) {
      const chip = document.createElement('span');
      chip.className = `queue-player-chip${name === S.name ? ' you' : ''}`;
      chip.textContent = name;
      frag.append(chip);
    }
    el.queuePlayers.replaceChildren(frag);
  }
}

function cancelQueue() {
  if (!S.queue || el.queueCancel.disabled) return;
  audio.uiBack();
  el.queueCancel.disabled = true;
  setText(el.queueCancel, '正在取消…');
  if (!net.isOpen() || !net.send({ t: 'leave' })) {
    el.queueCancel.disabled = false;
    setText(el.queueCancel, '取消匹配');
    showToast('连接中断，无法取消匹配', 'error');
    resetToHome();
  }
}

function updateLobbyTimers(now) {
  if (S.view === 'home' && S.queue) renderQueueUI(now);
  if (!el.accountModal.hidden) updatePhoneCooldown(now);
}

function leaveRoom() {
  audio.uiBack();
  if (!S.room) {
    resetToHome();
    return;
  }
  if (!net.isOpen() || !net.send({ t: 'leave' })) resetToHome();
}

function syncSoundUI() {
  document.body.classList.toggle('is-muted', audio.muted);
  for (const btn of document.querySelectorAll('[data-sound-toggle]')) {
    btn.setAttribute('aria-pressed', String(audio.muted));
    btn.title = audio.muted ? '开启声音' : '关闭声音';
  }
}

function applySensitivity(value, persist = false) {
  S.sensitivity = clamp(Number(value) || 1, 0.35, 2);
  el.sensRange.value = String(S.sensitivity);
  setText(el.sensValue, S.sensitivity.toFixed(2));
  const fill = ((S.sensitivity - 0.35) / (2 - 0.35)) * 100;
  el.sensRange.style.setProperty('--fill', `${fill.toFixed(1)}%`);
  if (persist) {
    try {
      localStorage.setItem('rift.sens', String(S.sensitivity));
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Input events
// ---------------------------------------------------------------------------

const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyR', 'KeyC', 'KeyQ', 'KeyE']);

function wireEvents() {
  // ---- Sound toggles ----
  for (const btn of document.querySelectorAll('[data-sound-toggle]')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      audio.unlock();
      const muted = audio.toggleMute();
      syncSoundUI();
      if (!muted) audio.ui();
      showToast(muted ? '声音已关闭' : '声音已开启');
    });
  }

  // ---- Callsign ----
  el.callsign.addEventListener('input', () => {
    const clean = el.callsign.value.replace(/[<>]/g, '').slice(0, 12);
    if (clean !== el.callsign.value) el.callsign.value = clean;
    S.name = clean.trim();
    try {
      localStorage.setItem('rift.name', S.name);
    } catch {
      /* ignore */
    }
  });
  el.callsign.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && el.howModal.hidden && S.view === 'home' && !S.joining) {
      e.preventDefault();
      openRoomPanel('team');
    }
  });
  el.randomName.addEventListener('click', () => {
    audio.unlock();
    audio.ui();
    el.callsign.value = randomCallsign();
    ensureNameFromInput();
  });

  // ---- Home buttons ----
  for (const [mode, btn] of Object.entries(MODE_BUTTONS)) {
    btn.addEventListener('click', () => openRoomPanel(mode));
  }
  el.btnHow.addEventListener('click', () => {
    audio.unlock();
    audio.ui();
    openHowModal();
  });
  el.btnLoadout.addEventListener('click', () => {
    audio.unlock();
    audio.ui();
    openLoadoutModal();
  });
  el.btnAuth.addEventListener('click', () => {
    audio.unlock();
    audio.ui();
    if (S.account) openAccountModal();
    else openAuthModal('login');
  });
  el.btnFriends.addEventListener('click', () => {
    audio.unlock();
    audio.ui();
    openFriendsModal();
  });
  el.queueCancel.addEventListener('click', cancelQueue);

  // ---- Gunsmith / loadout ----
  el.loadoutWeapons.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const tab = target?.closest('[data-loadout-weapon]');
    if (!tab) return;
    S.loadoutWeapon = clamp(Number(tab.dataset.loadoutWeapon) || 0, 0, WEAPONS.length - 1);
    setLoadoutMessage('', false);
    renderLoadout();
    audio.ui();
  });
  el.loadoutSlots.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const option = target?.closest('[data-loadout-slot][data-loadout-option]');
    if (!option) return;
    changeLoadoutAttachment(S.loadoutWeapon, option.dataset.loadoutSlot, option.dataset.loadoutOption);
  });
  el.loadoutReset.addEventListener('click', resetCurrentLoadout);

  // ---- Room-code multiplayer ----
  el.roomPanelBack.addEventListener('click', () => {
    if (S.roomBusy) return;
    audio.unlock();
    audio.uiBack();
    hideRoomPanel();
  });
  el.roomCreateBtn.addEventListener('click', beginRoomCreate);
  el.roomJoinForm.addEventListener('submit', submitRoomJoin);
  el.roomLeaveBtn.addEventListener('click', () => {
    audio.unlock();
    leaveRoom();
  });
  el.roomStartBtn.addEventListener('click', () => {
    if (S.roomBusy || S.view !== 'combat' || S.phase !== 'waiting' || !S.room || !S.room.private) return;
    if (S.room.hostId !== S.you) return;
    if (!net.isOpen()) {
      showToast('连接中断，无法开始对战', 'error');
      return;
    }
    audio.unlock();
    audio.ui();
    setText(el.roomWaitStatus, '');
    startRoomAction({ kind: 'start' });
    updateRoomUI();
    if (!net.send({ t: 'room_start' })) {
      clearRoomAction();
      setText(el.roomWaitStatus, '发送失败，请重试');
      updateRoomUI();
      showToast('发送失败，请重试', 'error');
    }
  });
  el.roomCopyCode.addEventListener('click', async () => {
    if (!S.room) return;
    const code = S.room.code || '';
    const ok = await copyTextToClipboard(code);
    showToast(ok ? `房间号已复制：${code}` : `房间号：${code}`, ok ? 'success' : 'info');
  });
  el.roomCopyInvite.addEventListener('click', async () => {
    if (!S.roomInviteUrl) return;
    const ok = await copyTextToClipboard(S.roomInviteUrl);
    showToast(ok ? '邀请链接已复制，发给朋友即可加入' : `邀请链接：${S.roomInviteUrl}`, ok ? 'success' : 'info', 3800);
  });

  // ---- Auth / account ----
  el.authForm.addEventListener('submit', submitAuthForm);
  el.authTabLogin.addEventListener('click', () => setAuthMode('login'));
  el.authTabRegister.addEventListener('click', () => setAuthMode('register'));
  el.phoneCodeBtn.addEventListener('click', requestPhoneCode);
  el.phoneBindBtn.addEventListener('click', bindPhone);
  el.btnLogout.addEventListener('click', () => {
    if (!net.isOpen()) {
      showToast('与服务器的连接已断开，无法退出登录', 'error');
      return;
    }
    audio.uiBack();
    el.btnLogout.disabled = true;
    if (!net.send({ t: 'logout' })) {
      el.btnLogout.disabled = false;
      showToast('退出失败，请重试', 'error');
      return;
    }
    setTimeout(() => {
      el.btnLogout.disabled = false;
    }, 1800);
  });
  const copyOwnUid = async () => {
    if (!S.account?.uid) return;
    audio.unlock();
    audio.ui();
    const uid = String(S.account.uid);
    const ok = await copyTextToClipboard(uid);
    showToast(ok ? `你的 UID 已复制：${uid}` : `你的 UID：${uid}`, ok ? 'success' : 'info', 2800);
  };
  el.accountUidCopy.addEventListener('click', copyOwnUid);
  el.friendCopyUid.addEventListener('click', copyOwnUid);

  // ---- Friends ----
  el.friendUidForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!S.account) {
      openAuthModal('login', '登录后即可添加好友');
      return;
    }
    if (S.friendUidPending) return;
    const uid = normalizeUidInput(el.friendUid.value);
    if (!/^\d{8}$/.test(uid)) {
      setFriendMessage('请输入正确的 8 位数字 UID（例如 12345678）');
      el.friendUid.focus();
      return;
    }
    if (uid === String(S.account.uid || '')) {
      setFriendMessage('这是你自己的 UID，请填写对方的 UID');
      el.friendUid.focus();
      return;
    }
    if (!net.isOpen()) {
      setFriendMessage('与服务器的连接已断开，请稍候重试');
      return;
    }
    audio.unlock();
    audio.ui();
    setFriendUidBusy(true);
    setFriendMessage(`正在向 UID ${uid} 发送好友申请…`, true);
    if (!net.send({ t: 'friend_request_uid', uid })) {
      setFriendUidBusy(false);
      setFriendMessage('发送失败，请重试');
    }
  });
  el.friendForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!S.account) {
      openAuthModal('login', '登录后即可搜索和添加好友');
      return;
    }
    const query = el.friendUsername.value.trim();
    if (!query) {
      setFriendMessage('请输入对方的用户名或游戏呼号');
      el.friendUsername.focus();
      return;
    }
    if (!net.isOpen()) {
      setFriendMessage('与服务器的连接已断开，请稍候重试');
      return;
    }
    setFriendMessage('正在搜索玩家…', true);
    if (!net.send({ t: 'friend_search', query })) setFriendMessage('搜索失败，请重试');
  });
  el.friendSearchResults.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const addBtn = target?.closest('[data-add-friend]');
    if (!addBtn || addBtn.disabled) return;
    if (!net.isOpen()) {
      setFriendMessage('与服务器的连接已断开');
      return;
    }
    audio.unlock();
    audio.ui();
    addBtn.disabled = true;
    addBtn.textContent = '发送中…';
    setFriendMessage(`正在向 @${addBtn.dataset.addFriend} 发送好友申请…`, true);
    if (!net.send({ t: 'friend_request', username: addBtn.dataset.addFriend })) {
      addBtn.disabled = false;
      setFriendMessage('发送失败，请重试');
    }
  });
  el.friendList.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const inviteBtn = target?.closest('[data-invite-friend]');
    if (inviteBtn) {
      if (inviteBtn.disabled || S.inviteActionPending) return;
      if (!net.isOpen()) {
        showToast('与服务器的连接已断开，无法发送约战', 'error');
        return;
      }
      audio.unlock();
      audio.ui();
      S.inviteActionPending = true;
      setFriendMessage('正在发送约战邀请…', true);
      const sent = net.send({ t: 'friend_invite', to: inviteBtn.dataset.inviteFriend });
      if (!sent) {
        S.inviteActionPending = false;
        setFriendMessage('发送失败，请重试');
      }
      return;
    }
    const removeBtn = target?.closest('[data-remove-friend]');
    if (removeBtn) {
      if (!net.isOpen()) {
        showToast('与服务器的连接已断开', 'error');
        return;
      }
      audio.uiBack();
      setFriendMessage('正在移除好友…', true);
      net.send({ t: 'friend_remove', id: removeBtn.dataset.removeFriend });
    }
  });
  el.friendRequests.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const acceptBtn = target?.closest('[data-accept-request]');
    const declineBtn = target?.closest('[data-decline-request]');
    if (!acceptBtn && !declineBtn) return;
    if (!net.isOpen()) {
      showToast('与服务器的连接已断开', 'error');
      return;
    }
    audio.ui();
    if (acceptBtn) net.send({ t: 'friend_accept', id: acceptBtn.dataset.acceptRequest });
    else net.send({ t: 'friend_decline', id: declineBtn.dataset.declineRequest });
  });
  el.friendInviteCancel.addEventListener('click', () => {
    const invite = S.social.invite;
    if (!invite || el.friendInviteCancel.disabled) return;
    if (!net.isOpen()) {
      showToast('与服务器的连接已断开', 'error');
      return;
    }
    el.friendInviteCancel.disabled = true;
    audio.uiBack();
    net.send({ t: 'friend_invite_cancel', id: invite.id });
  });
  const answerInvite = (accept) => {
    const invite = S.social.incomingInvite;
    if (!invite || S.inviteActionPending) return;
    if (!net.isOpen()) {
      showToast('与服务器的连接已断开', 'error');
      return;
    }
    audio.unlock();
    audio.ui();
    S.inviteActionPending = true;
    renderInviteBanner();
    const sent = net.send({ t: accept ? 'friend_invite_accept' : 'friend_invite_decline', id: invite.id });
    if (!sent) {
      S.inviteActionPending = false;
      renderInviteBanner();
      showToast('发送失败，请重试', 'error');
    }
  };
  el.duelInviteAccept.addEventListener('click', () => answerInvite(true));
  el.duelInviteDecline.addEventListener('click', () => answerInvite(false));

  // ---- Modals ----
  for (const btn of document.querySelectorAll('[data-close-modal]')) {
    btn.addEventListener('click', () => {
      audio.unlock();
      audio.uiBack();
      closeModals();
    });
  }
  for (const modal of MODAL_NODES()) {
    if (modal) modal.addEventListener('mousedown', (e) => {
      if (e.target === modal) closeModals();
    });
  }

  // ---- In-game buttons ----
  el.btnEngage.addEventListener('click', () => {
    engageCombat();
  });
  el.btnResume.addEventListener('click', () => {
    engageCombat();
  });
  el.btnLeave.addEventListener('click', leaveRoom);
  el.btnLeaveResult.addEventListener('click', leaveRoom);
  el.waitingCancel.addEventListener('click', leaveRoom);
  el.btnRematch.addEventListener('click', () => {
    if (el.btnRematch.disabled) return;
    audio.unlock();
    audio.ui();
    const requeue = S.mode === 'team' && !(S.room && S.room.private);
    el.btnRematch.disabled = true;
    setText(el.btnRematch.querySelector('span'), requeue ? '正在重新匹配…' : '正在准备…');
    // Legacy public team matches re-enter the matchmaking queue; room-code
    // matches (and rumble/duel) simply start the next round in the same room.
    if (!requeue) requestLockNow();
    if (!net.send({ t: 'rematch' })) {
      el.btnRematch.disabled = false;
      setText(el.btnRematch.querySelector('span'), '再来一局');
      if (!requeue) releasePointerLock();
      showToast('连接中断，无法开始下一局', 'error');
    }
  });
  el.sensRange.addEventListener('input', () => applySensitivity(el.sensRange.value, true));
  el.fatalRetry.addEventListener('click', () => location.reload());

  // ---- Pointer lock ----
  document.addEventListener('pointerlockchange', onPointerLockChange);
  document.addEventListener('pointerlockerror', () => {
    S.lockPending = false;
    if (S.view === 'combat' || S.view === 'home') showToast('鼠标锁定失败，请再点击一次按钮', 'error');
  });

  // ---- Mouse ----
  document.addEventListener('mousemove', (e) => {
    if (S.touchActive) return;
    if (!S.pointerLocked || S.view !== 'combat' || !S.engaged || S.phase !== 'playing' || S.resultOpen) return;
    const mx = Number(e.movementX) || 0;
    const my = Number(e.movementY) || 0;
    applyLookDelta(mx, my, false);
  });
  canvas.addEventListener('mousedown', (e) => {
    if (S.touchActive) return;
    if (S.view !== 'combat' || !S.pointerLocked || !S.engaged || S.phase !== 'playing' || S.resultOpen) return;
    if (e.button === 2) {
      S.adsHeld = true;
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    S.mouseDown = true;
    if (S.view === 'combat' && S.pointerLocked && S.engaged && S.phase === 'playing' && !S.resultOpen) {
      S.firing = true;
      e.preventDefault();
    }
  });
  window.addEventListener('mouseup', (e) => {
    if (S.touchActive) return;
    if (e.button === 2) {
      S.adsHeld = false;
      return;
    }
    if (e.button !== 0) return;
    S.mouseDown = false;
    S.firing = false;
  });
  window.addEventListener(
    'wheel',
    (e) => {
      if (S.touchActive) return;
      if (S.view !== 'combat' || !S.pointerLocked || !S.engaged || S.phase !== 'playing' || S.resultOpen) return;
      e.preventDefault();
      if (e.deltaY !== 0) cycleWeapon(e.deltaY > 0 ? 1 : -1);
    },
    { passive: false },
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('dragstart', (e) => e.preventDefault());

  // ---- Touch controls ----
  const bindTouchHold = (button, onDown, onUp) => {
    if (!button) return;
    let pointerId = null;
    const clear = () => {
      pointerId = null;
      button.classList.remove('active');
    };
    touchHoldResetters.add(clear);
    button.addEventListener('pointerdown', (e) => {
      audio.unlock();
      if (!touchInputAllowed() || pointerId !== null) return;
      pointerId = e.pointerId;
      button.classList.add('active');
      try {
        button.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic or already-cancelled pointer */
      }
      if (onDown) onDown();
      e.preventDefault();
    });
    const end = (e) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      clear();
      if (onUp) onUp();
      if (e.cancelable) e.preventDefault();
    };
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
    button.addEventListener('lostpointercapture', end);
  };

  bindTouchHold(el.touchFire, () => { S.firing = true; }, () => { S.firing = false; });
  bindTouchHold(el.touchAds, () => { S.adsHeld = true; }, () => { S.adsHeld = false; });
  bindTouchHold(el.touchCrouch, () => { S.touchCrouch = true; }, () => { S.touchCrouch = false; });
  bindTouchHold(el.touchLeanLeft, () => { S.touchLeanLeft = true; }, () => { S.touchLeanLeft = false; });
  bindTouchHold(el.touchLeanRight, () => { S.touchLeanRight = true; }, () => { S.touchLeanRight = false; });
  bindTouchHold(el.touchJump, () => { if (touchInputAllowed()) S.jumpQueued = true; });
  bindTouchHold(el.touchReload, () => { if (touchInputAllowed()) requestReload(); });
  bindTouchHold(el.touchWeapon, () => { if (touchInputAllowed()) cycleWeapon(1); });

  if (el.touchMenu) {
    el.touchMenu.addEventListener('click', (e) => {
      e.preventDefault();
      audio.unlock();
      if (S.view !== 'combat' || S.phase !== 'playing' || S.resultOpen) return;
      audio.ui();
      showPauseMenu();
    });
  }

  if (el.touchLook) {
    const look = el.touchLook;
    look.addEventListener('pointerdown', (e) => {
      audio.unlock();
      if (!touchInputAllowed() || touchLookPointerId !== null) return;
      touchLookPointerId = e.pointerId;
      touchLookLastX = e.clientX;
      touchLookLastY = e.clientY;
      try {
        look.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      e.preventDefault();
    });
    look.addEventListener('pointermove', (e) => {
      if (e.pointerId !== touchLookPointerId) return;
      const dx = e.clientX - touchLookLastX;
      const dy = e.clientY - touchLookLastY;
      touchLookLastX = e.clientX;
      touchLookLastY = e.clientY;
      if (touchInputAllowed()) applyLookDelta(dx, dy, true);
      e.preventDefault();
    });
    const endLook = (e) => {
      if (e.pointerId !== touchLookPointerId) return;
      touchLookPointerId = null;
      if (e.cancelable) e.preventDefault();
    };
    look.addEventListener('pointerup', endLook);
    look.addEventListener('pointercancel', endLook);
    look.addEventListener('lostpointercapture', endLook);
  }

  if (el.touchMoveZone) {
    const zone = el.touchMoveZone;
    const stick = el.touchStick;
    const knob = el.touchStickKnob;
    const STICK_RADIUS = 52;
    const setStick = (dx, dy) => {
      const len = Math.hypot(dx, dy);
      const ox = len > STICK_RADIUS ? (dx / len) * STICK_RADIUS : dx;
      const oy = len > STICK_RADIUS ? (dy / len) * STICK_RADIUS : dy;
      if (knob) knob.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px)`;
      let forward = clamp(-oy / STICK_RADIUS, -1, 1);
      let strafe = clamp(ox / STICK_RADIUS, -1, 1);
      const mag = Math.hypot(forward, strafe);
      if (mag < 0.12) {
        forward = 0;
        strafe = 0;
        S.touchSprint = false;
      } else {
        const scale = clamp((mag - 0.12) / 0.88, 0, 1) / mag;
        forward *= scale;
        strafe *= scale;
        // Push the stick fully forward to sprint; holding crouch then slides.
        S.touchSprint = forward > 0.62 && mag > 0.68;
      }
      S.touchForward = forward;
      S.touchStrafe = strafe;
    };
    const endMove = (e) => {
      if (e.pointerId !== touchMovePointerId) return;
      touchMovePointerId = null;
      zone.classList.remove('active');
      if (stick) {
        stick.style.left = '';
        stick.style.top = '';
      }
      if (knob) knob.style.transform = '';
      S.touchForward = 0;
      S.touchStrafe = 0;
      S.touchSprint = false;
      if (e.cancelable) e.preventDefault();
    };
    zone.addEventListener('pointerdown', (e) => {
      audio.unlock();
      if (!touchInputAllowed() || touchMovePointerId !== null) return;
      touchMovePointerId = e.pointerId;
      touchMoveOriginX = e.clientX;
      touchMoveOriginY = e.clientY;
      if (stick) {
        const rect = zone.getBoundingClientRect();
        const x = clamp(e.clientX - rect.left, 70, Math.max(70, rect.width - 24));
        const y = clamp(e.clientY - rect.top, 70, Math.max(70, rect.height - 70));
        stick.style.left = `${x}px`;
        stick.style.top = `${y}px`;
      }
      zone.classList.add('active');
      setStick(0, 0);
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      e.preventDefault();
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== touchMovePointerId) return;
      if (!touchInputAllowed()) {
        endMove(e);
        return;
      }
      setStick(e.clientX - touchMoveOriginX, e.clientY - touchMoveOriginY);
      e.preventDefault();
    });
    zone.addEventListener('pointerup', endMove);
    zone.addEventListener('pointercancel', endMove);
    zone.addEventListener('lostpointercapture', endMove);
  }

  document.addEventListener('contextmenu', (e) => {
    if (S.touchActive && S.view === 'combat') e.preventDefault();
  });

  // ---- Keyboard ----
  window.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.code === 'Escape') {
      if (anyModalOpen()) closeModals();
      return;
    }
    if (S.view !== 'combat') return;
    if (e.code === 'Tab') {
      if (S.engaged && S.phase === 'playing' && !S.resultOpen) {
        e.preventDefault();
        if (!e.repeat) showScoreboard();
      }
      return;
    }
    if (S.phase !== 'playing' || !S.engaged || S.resultOpen) return;
    const digitMatch = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
    if (digitMatch) {
      e.preventDefault();
      if (!e.repeat) switchWeapon(Number(digitMatch[1]) - 1);
      return;
    }
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    if (
      e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD'
      || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyC'
      || e.code === 'KeyQ' || e.code === 'KeyE'
    ) {
      S.keys[e.code] = true;
    } else if (e.code === 'Space') {
      S.jumpQueued = true;
    } else if (e.code === 'KeyR') {
      requestReload();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Tab' && S.scoreboardHeld) {
      e.preventDefault();
      hideScoreboard();
    }
    S.keys[e.code] = false;
  });
  window.addEventListener('blur', () => {
    S.keys = Object.create(null);
    S.firing = false;
    S.adsHeld = false;
    S.mouseDown = false;
    S.jumpQueued = false;
    if (S.touchActive) resetTouchInputs();
    if (S.scoreboardHeld) hideScoreboard();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      S.keys = Object.create(null);
      S.firing = false;
      S.adsHeld = false;
      S.mouseDown = false;
      S.jumpQueued = false;
      if (S.touchActive) resetTouchInputs();
    }
  });
  window.addEventListener('pagehide', () => {
    if (net) net.closedByUs = true;
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function loadStoredSettings() {
  let storedName = '';
  let storedSens = '1';
  let storedToken = '';
  try {
    storedName = localStorage.getItem('rift.name') || '';
    storedSens = localStorage.getItem('rift.sens') || '1';
    storedToken = localStorage.getItem('rift.token') || '';
  } catch {
    /* storage may be blocked */
  }
  S.authToken = storedToken || null;
  applyLoadout(readStoredLoadout(), { persist: false, sync: false });
  const cleanStored = storedName.replace(/[<>]/g, '').trim();
  S.name = [...(cleanStored || randomCallsign())].slice(0, 12).join('');
  el.callsign.value = S.name;
  applySensitivity(storedSens, false);
  syncSoundUI();
  updateAuthUI();
}

function boot() {
  loadStoredSettings();
  document.body.classList.toggle('touch-device', S.touchActive);
  try {
    const code = normalizeRoomCode(new URLSearchParams(location.search).get('room'));
    if (code) S.autoJoinRoom = code;
  } catch {
    /* ignore */
  }
  wireEvents();
  net = new NetClient();
  net.connect();
  setInterval(() => {
    if (net.isOpen()) net.send({ t: 'ping', c: performance.now() });
  }, 2000);
  engine.resize();
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => engine.resize());
boot();

// Opt-in diagnostics for local development and automated browser tests. This
// is inert during normal play (it only attaches when ?debug=1 is in the URL).
try {
  if (new URLSearchParams(location.search).get('debug') === '1') {
    window.__RIFT_DEBUG__ = { state: S, engine };
  }
} catch {
  /* ignore */
}
