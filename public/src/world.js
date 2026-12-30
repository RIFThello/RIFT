import * as THREE from '/vendor/three.module.min.js';
import { ARENA, MAPS, getMap, WORLD, WEAPON, VISION_CONE } from '/shared/defs.js';

// ---------------------------------------------------------------------------
// Texture helpers (all procedural, so the game works without any asset CDN).
// ---------------------------------------------------------------------------

function canvasTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function createFloorTexture(spawns = ARENA.spawns) {
  const SIZE = 2048;
  const WORLD_SIZE = 76;
  const PX = SIZE / WORLD_SIZE;
  const wx = (x) => (x + WORLD_SIZE / 2) * PX;
  const wz = (z) => (z + WORLD_SIZE / 2) * PX;
  const tex = canvasTexture(SIZE, SIZE, (ctx) => {
    ctx.fillStyle = '#101624';
    ctx.fillRect(0, 0, SIZE, SIZE);

    // 4 metre tiles with slight per-tile variation.
    for (let iz = 0; iz < 19; iz++) {
      for (let ix = 0; ix < 19; ix++) {
        const x = -38 + ix * 4;
        const z = -38 + iz * 4;
        const checker = (ix + iz) % 2 === 0;
        const v = hash2(ix, iz);
        const base = checker ? [36, 48, 72] : [28, 38, 59];
        const delta = Math.round((v - 0.5) * 7);
        ctx.fillStyle = `rgb(${base[0] + delta}, ${base[1] + delta}, ${base[2] + delta})`;
        ctx.fillRect(wx(x), wz(z), 4 * PX + 0.5, 4 * PX + 0.5);
      }
    }

    // Concrete grit.
    for (let i = 0; i < 5200; i++) {
      const x = Math.random() * SIZE;
      const y = Math.random() * SIZE;
      const a = 0.015 + Math.random() * 0.035;
      ctx.fillStyle = Math.random() > 0.5 ? `rgba(210,225,255,${a})` : `rgba(0,0,0,${a * 1.4})`;
      const s = 1 + Math.random() * 2.5;
      ctx.fillRect(x, y, s, s);
    }

    // Panel seams.
    ctx.strokeStyle = 'rgba(140, 165, 210, 0.24)';
    ctx.lineWidth = 2.2;
    for (let i = 0; i <= 19; i++) {
      const p = wx(-38 + i * 4);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, SIZE);
      ctx.stroke();
      const q = wz(-38 + i * 4);
      ctx.beginPath();
      ctx.moveTo(0, q);
      ctx.lineTo(SIZE, q);
      ctx.stroke();
    }
    // Faint sun-catching highlight beside some seams.
    ctx.strokeStyle = 'rgba(255, 190, 150, 0.055)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i <= 19; i++) {
      const p = wx(-38 + i * 4) + 2;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, SIZE);
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.lineCap = 'round';

    // Outer dashed halo around the centre monument.
    ctx.strokeStyle = 'rgba(255, 208, 174, 0.24)';
    ctx.lineWidth = 0.075 * PX;
    ctx.setLineDash([1.3 * PX, 1.05 * PX]);
    ctx.beginPath();
    ctx.arc(0, 0, 15.4 * PX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Two quiet concentric rings.
    ctx.strokeStyle = 'rgba(255, 133, 98, 0.26)';
    ctx.lineWidth = 0.085 * PX;
    ctx.beginPath();
    ctx.arc(0, 0, 11.8 * PX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 226, 196, 0.14)';
    ctx.lineWidth = 0.045 * PX;
    ctx.beginPath();
    ctx.arc(0, 0, 12.35 * PX, 0, Math.PI * 2);
    ctx.stroke();

    // Four cardinal ticks pointing inward.
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.rotate((k * Math.PI) / 2);
      ctx.fillStyle = 'rgba(255, 149, 110, 0.46)';
      ctx.beginPath();
      ctx.moveTo(0, -11.0 * PX);
      ctx.lineTo(-0.42 * PX, -12.5 * PX);
      ctx.lineTo(0.42 * PX, -12.5 * PX);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 226, 196, 0.19)';
      ctx.lineWidth = 0.035 * PX;
      ctx.beginPath();
      ctx.moveTo(0, -16.4 * PX);
      ctx.lineTo(0, -28.5 * PX);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // Spawn pads: a ring with four notches, aligned with ARENA.spawns.
    for (const sp of spawns) {
      const x = wx(sp.x);
      const y = wz(sp.z);
      ctx.save();
      ctx.translate(x, y);
      ctx.strokeStyle = 'rgba(255, 187, 142, 0.52)';
      ctx.lineWidth = 0.07 * PX;
      ctx.beginPath();
      ctx.arc(0, 0, 0.86 * PX, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 187, 142, 0.3)';
      ctx.lineWidth = 0.045 * PX;
      ctx.setLineDash([0.22 * PX, 0.22 * PX]);
      ctx.beginPath();
      ctx.arc(0, 0, 1.12 * PX, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 153, 112, 0.5)';
      for (let i = 0; i < 4; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 2 + Math.PI / 4);
        ctx.beginPath();
        ctx.moveTo(0, -0.6 * PX);
        ctx.lineTo(-0.16 * PX, -0.6 * PX);
        ctx.lineTo(0, -0.15 * PX);
        ctx.lineTo(0.16 * PX, -0.6 * PX);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }
  });
  tex.anisotropy = 8;
  return tex;
}

function createSkyTexture() {
  const tex = canvasTexture(1024, 512, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.0, '#030512');
    g.addColorStop(0.18, '#080c2a');
    g.addColorStop(0.33, '#1b1c52');
    g.addColorStop(0.42, '#47336f');
    g.addColorStop(0.475, '#b85f7e');
    g.addColorStop(0.497, '#f59478');
    g.addColorStop(0.512, '#c66e79');
    g.addColorStop(0.56, '#4b3161');
    g.addColorStop(0.72, '#0d1029');
    g.addColorStop(1.0, '#040612');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Subtle horizontal cloud bands for depth.
    for (let i = 0; i < 14; i++) {
      const y = h * (0.405 + i * 0.0065);
      ctx.fillStyle = `rgba(255, ${150 + i * 3}, ${130 + i * 2}, ${0.035 + (i % 4) * 0.012})`;
      ctx.fillRect(0, y, w, 2 + (i % 3) * 1.5);
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hexToRgba(hex, alpha = 1) {
  let h = String(hex || '#ffffff').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = Number.parseInt(h, 16);
  if (!Number.isFinite(n)) return `rgba(255,255,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/**
 * Theme-aware floor for the non-default maps: a quiet checker of 4 m panels,
 * a central range ring, and painted spawn pads matching the active map's
 * spawn definitions.
 */
function createMapFloorTexture(map) {
  const theme = { ...ARENA.theme, ...(map.theme || {}) };
  const SIZE = 1024;
  const WORLD_SIZE = 76;
  const PX = SIZE / WORLD_SIZE;
  const mapIndex = Math.max(0, MAPS.findIndex((entry) => entry.id === map.id));
  const wx = (x) => (x + WORLD_SIZE / 2) * PX;
  const wz = (z) => (z + WORLD_SIZE / 2) * PX;
  const tex = canvasTexture(SIZE, SIZE, (ctx) => {
    const a = theme.floorA || [36, 48, 72];
    const b = theme.floorB || [28, 38, 59];
    ctx.fillStyle = `rgb(${b[0]}, ${b[1]}, ${b[2]})`;
    ctx.fillRect(0, 0, SIZE, SIZE);
    for (let iz = 0; iz < 19; iz++) {
      for (let ix = 0; ix < 19; ix++) {
        const base = (ix + iz) % 2 === 0 ? a : b;
        const delta = Math.round((hash2(ix + mapIndex * 29, iz + mapIndex * 17) - 0.5) * 7);
        ctx.fillStyle = `rgb(${base[0] + delta}, ${base[1] + delta}, ${base[2] + delta})`;
        ctx.fillRect(wx(-38 + ix * 4), wz(-38 + iz * 4), 4 * PX + 0.5, 4 * PX + 0.5);
      }
    }
    // Grit.
    for (let i = 0; i < 2400; i++) {
      const x = hash2(i + mapIndex * 71, 91) * SIZE;
      const y = hash2(i + mapIndex * 37, 173) * SIZE;
      ctx.globalAlpha = 0.03 + hash2(i, 7 + mapIndex) * 0.05;
      ctx.fillStyle = i % 3 === 0 ? theme.trim : '#000000';
      const s = 1 + hash2(i, 13) * 2.2;
      ctx.fillRect(x, y, s, s);
    }
    ctx.globalAlpha = 1;
    // Panel seams.
    ctx.strokeStyle = hexToRgba(theme.trim, 0.16);
    ctx.lineWidth = 1.4;
    for (let i = 0; i <= 19; i++) {
      const p = wx(-38 + i * 4);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, SIZE);
      ctx.stroke();
      const q = wz(-38 + i * 4);
      ctx.beginPath();
      ctx.moveTo(0, q);
      ctx.lineTo(SIZE, q);
      ctx.stroke();
    }
    // Central range marks.
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.strokeStyle = hexToRgba(theme.accent, 0.28);
    ctx.lineWidth = 0.075 * PX;
    ctx.beginPath();
    ctx.arc(0, 0, 11.6 * PX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = hexToRgba(theme.trim, 0.16);
    ctx.lineWidth = 0.045 * PX;
    ctx.setLineDash([1.1 * PX, 1.1 * PX]);
    ctx.beginPath();
    ctx.arc(0, 0, 15.4 * PX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.rotate((k * Math.PI) / 2);
      ctx.fillStyle = hexToRgba(theme.accent, 0.5);
      ctx.beginPath();
      ctx.moveTo(0, -10.8 * PX);
      ctx.lineTo(-0.42 * PX, -12.5 * PX);
      ctx.lineTo(0.42 * PX, -12.5 * PX);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = hexToRgba(theme.trim, 0.2);
      ctx.lineWidth = 0.035 * PX;
      ctx.beginPath();
      ctx.moveTo(0, -16.4 * PX);
      ctx.lineTo(0, -28.5 * PX);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    // Painted spawn pads.
    for (const sp of map.spawns) {
      ctx.save();
      ctx.translate(wx(sp.x), wz(sp.z));
      ctx.strokeStyle = hexToRgba(theme.accent, 0.62);
      ctx.lineWidth = 0.075 * PX;
      ctx.beginPath();
      ctx.arc(0, 0, 0.86 * PX, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = hexToRgba(theme.glow, 0.34);
      ctx.lineWidth = 0.045 * PX;
      ctx.setLineDash([0.22 * PX, 0.22 * PX]);
      ctx.beginPath();
      ctx.arc(0, 0, 1.14 * PX, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = hexToRgba(theme.glow, 0.58);
      for (let i = 0; i < 4; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 2 + Math.PI / 4);
        ctx.beginPath();
        ctx.moveTo(0, -0.6 * PX);
        ctx.lineTo(-0.16 * PX, -0.6 * PX);
        ctx.lineTo(0, -0.15 * PX);
        ctx.lineTo(0.16 * PX, -0.6 * PX);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }
  });
  tex.anisotropy = 8;
  return tex;
}

function createRadialTexture(size = 128, stops = [[0, 'rgba(255,255,255,1)'], [0.35, 'rgba(255,220,180,0.65)'], [1, 'rgba(255,150,100,0)']]) {
  return canvasTexture(size, size, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    for (const [p, c] of stops) g.addColorStop(p, c);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

function createFlashTexture() {
  return canvasTexture(256, 256, (ctx, w, h) => {
    ctx.translate(w / 2, h / 2);
    const core = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.3);
    core.addColorStop(0, 'rgba(255,255,245,1)');
    core.addColorStop(0.28, 'rgba(255,225,180,0.95)');
    core.addColorStop(0.6, 'rgba(255,140,85,0.55)');
    core.addColorStop(1, 'rgba(255,90,50,0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.32, 0, Math.PI * 2);
    ctx.fill();
    // Star rays.
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + (i % 2) * 0.24;
      const len = i % 3 === 0 ? w * 0.48 : w * 0.3;
      ctx.save();
      ctx.rotate(a);
      const ray = ctx.createLinearGradient(0, 0, len, 0);
      ray.addColorStop(0, 'rgba(255,245,220,0.98)');
      ray.addColorStop(0.45, 'rgba(255,170,110,0.6)');
      ray.addColorStop(1, 'rgba(255,90,50,0)');
      ctx.fillStyle = ray;
      ctx.beginPath();
      ctx.moveTo(0, -w * 0.035);
      ctx.lineTo(len, 0);
      ctx.lineTo(0, w * 0.035);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  });
}

// ---------------------------------------------------------------------------
// Materials & mesh helpers.
// ---------------------------------------------------------------------------

const std = (color, roughness = 0.75, metalness = 0.1, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const basic = (color, extra = {}) => new THREE.MeshBasicMaterial({ color, ...extra });

export function createArenaEngine(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.autoClear = false;
  renderer.setClearColor(0x050819, 1);
  if ('useLegacyLights' in renderer) renderer.useLegacyLights = false;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x6b4a79, 64, 185);
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.06, 420);
  camera.rotation.order = 'YXZ';

  // =========================================================================
  // SKY / CELESTIAL
  // =========================================================================
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(260, 48, 24),
    new THREE.MeshBasicMaterial({ map: createSkyTexture(), side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false }),
  );
  sky.renderOrder = -20;
  sky.frustumCulled = false;
  scene.add(sky);

  const celestial = new THREE.Group();
  scene.add(celestial);
  const sunDir = new THREE.Vector3(-0.5, 0.17, -0.85).normalize();
  const sunPos = sunDir.clone().multiplyScalar(210);
  const sun = new THREE.Mesh(
    new THREE.CircleGeometry(16, 64),
    new THREE.MeshBasicMaterial({ color: 0xffd6a2, fog: false, toneMapped: false, depthWrite: false }),
  );
  sun.position.copy(sunPos);
  sun.lookAt(0, 0, 0);
  sun.renderOrder = -17;
  celestial.add(sun);
  const sunHaloTex = createRadialTexture(256, [
    [0, 'rgba(255,190,130,0.75)'],
    [0.3, 'rgba(255,135,95,0.32)'],
    [0.65, 'rgba(255,100,105,0.1)'],
    [1, 'rgba(255,90,110,0)'],
  ]);
  const sunHalo = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: sunHaloTex, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false }),
  );
  sunHalo.position.copy(sunPos);
  sunHalo.scale.set(128, 128, 1);
  sunHalo.renderOrder = -16;
  celestial.add(sunHalo);

  // Stars only in the upper hemisphere.
  const starGeo = new THREE.BufferGeometry();
  {
    const pts = [];
    let seed = 7331;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 420; i++) {
      const az = rand() * Math.PI * 2;
      const el = Math.asin(0.1 + rand() * 0.88);
      const r = 228;
      pts.push(r * Math.cos(el) * Math.sin(az), r * Math.sin(el), r * Math.cos(el) * Math.cos(az));
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  }
  const stars = new THREE.Points(
    starGeo,
    new THREE.PointsMaterial({ color: 0xf1e9ff, size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0.8, depthWrite: false, fog: false, toneMapped: false }),
  );
  stars.renderOrder = -18;
  stars.frustumCulled = false;
  celestial.add(stars);

  // =========================================================================
  // LIGHTS
  // =========================================================================
  const hemi = new THREE.HemisphereLight(0xa9c2ff, 0x49344c, 2.05);
  scene.add(hemi);
  const sunLight = new THREE.DirectionalLight(0xffd8b4, 3.75);
  sunLight.position.set(-36, 46, -46);
  sunLight.target.position.set(0, 0, 0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -43;
  sunLight.shadow.camera.right = 43;
  sunLight.shadow.camera.top = 43;
  sunLight.shadow.camera.bottom = -43;
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 140;
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.035;
  scene.add(sunLight, sunLight.target);
  const fillLight = new THREE.DirectionalLight(0x86a2ff, 1.05);
  fillLight.position.set(34, 26, 32);
  scene.add(fillLight);
  const warmBounce = new THREE.PointLight(0xff8a62, 65, 36, 2);
  warmBounce.position.set(0, 6.5, 0);
  scene.add(warmBounce);

  // Shared unit cube for all environment blocks.
  const UNIT = new THREE.BoxGeometry(1, 1, 1);
  const MAT = {
    ivory: std('#efe4d3', 0.82, 0.04),
    ivoryDim: std('#c9baa8', 0.86, 0.04),
    cream: std('#faf1e2', 0.68, 0.08),
    slate: std('#283a54', 0.7, 0.25),
    slateMid: std('#3c5678', 0.64, 0.28),
    ink: std('#111a2c', 0.62, 0.32),
    coral: std('#f47254', 0.58, 0.16),
    coralDim: std('#b84a3a', 0.66, 0.18),
    mint: std('#35b2a5', 0.58, 0.2),
    floorSide: std('#0a0f1c', 0.86, 0.12),
    glowWarm: basic(0xffcf9e, { toneMapped: false }),
    glowCyan: basic(0x86efe1, { toneMapped: false }),
    glowCoral: basic(0xff8968, { toneMapped: false }),
    glowSoft: basic(0xffb59a, { toneMapped: false }),
  };

  const addPart = (parent, w, h, d, x, y, z, material, opts = {}) => {
    const m = new THREE.Mesh(UNIT, material);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    if (opts.rx) m.rotation.x = opts.rx;
    if (opts.ry) m.rotation.y = opts.ry;
    if (opts.rz) m.rotation.z = opts.rz;
    m.castShadow = opts.cast ?? true;
    m.receiveShadow = opts.receive ?? true;
    parent.add(m);
    return m;
  };

  // Horizontal decorative bands wrapping all four sides of a block.
  const addBand = (g, sx, sz, y, thickness, depth, inset, material, cast = false) => {
    const w = Math.max(0.02, sx - inset * 2);
    const d = Math.max(0.02, sz - inset * 2);
    addPart(g, w, thickness, depth, 0, y, sz / 2 + depth / 2 - 0.003, material, { cast, receive: false });
    addPart(g, w, thickness, depth, 0, y, -sz / 2 - depth / 2 + 0.003, material, { cast, receive: false });
    addPart(g, depth, thickness, d, sx / 2 + depth / 2 - 0.003, y, 0, material, { cast, receive: false });
    addPart(g, depth, thickness, d, -sx / 2 - depth / 2 + 0.003, y, 0, material, { cast, receive: false });
  };

  const addVerticalStrips = (g, sx, sz, yCenter, height, width, depth, material) => {
    addPart(g, width, height, depth, 0, yCenter, sz / 2 + depth / 2 - 0.003, material, { cast: false, receive: false });
    addPart(g, width, height, depth, 0, yCenter, -sz / 2 - depth / 2 + 0.003, material, { cast: false, receive: false });
    addPart(g, depth, height, width, sx / 2 + depth / 2 - 0.003, yCenter, 0, material, { cast: false, receive: false });
    addPart(g, depth, height, width, -sx / 2 - depth / 2 + 0.003, yCenter, 0, material, { cast: false, receive: false });
  };

  // Default arena is assembled straight into mapRoot. Additional layouts are
  // generated lazily from the shared map boxes with their own themed root.
  const mapRoot = new THREE.Group();
  mapRoot.name = `map-${ARENA.id}`;
  mapRoot.userData.mapLayer = true;
  scene.add(mapRoot);
  const mapLayers = new Map([[ARENA.id, mapRoot]]);

  /**
   * Build a themed map layer from shared collision boxes. The silhouette of
   * each box is kept exact (only thin trim protrudes), so what the player sees
   * matches what the shared collision code blocks and raycasts against.
   */
  function buildAltMapRoot(map) {
    const root = new THREE.Group();
    root.name = `map-${map.id}`;
    root.userData.mapLayer = true;
    const theme = { ...ARENA.theme, ...(map.theme || {}) };
    const ink = std(theme.ink, 0.48, 0.3);
    const wall = std(theme.wall, 0.7, 0.2);
    const wallMid = std(theme.wallMid, 0.62, 0.28);
    const trim = std(theme.trim, 0.8, 0.05);
    const accent = std(theme.accent, 0.56, 0.18);
    const slabMat = std(theme.slab, 0.86, 0.12);
    const mint = std('#2f9388', 0.58, 0.22);
    const glow = basic(theme.glow, { toneMapped: false });
    const glowAccent = basic(theme.accent, { toneMapped: false });

    // Floor and floating base slab.
    const tex = createMapFloorTexture(map);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(76, 76),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.74, metalness: 0.13 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    root.add(floor);
    addPart(root, 78.5, 2.6, 78.5, 0, -1.36, 0, slabMat, { cast: false, receive: false });
    addPart(root, 79.4, 0.22, 79.4, 0, -2.58, 0, ink, { cast: false, receive: false });
    addBand(root, 78.5, 78.5, -1.95, 0.09, 0.06, 0.5, glowAccent, false);
    addBand(root, 78.5, 78.5, -2.25, 0.04, 0.05, 0.5, accent, false);

    // Perimeter wall with the same geometry as the default arena and a
    // theme-specific crown / bay treatment.
    const wallH = WORLD.wallHeight;
    const wallT = WORLD.wallThickness;
    const wallLen = WORLD.half * 2 + wallT * 2 + 0.2;
    const wallSides = [
      { x: 0, z: -(WORLD.half + wallT / 2), ry: 0 },
      { x: 0, z: WORLD.half + wallT / 2, ry: Math.PI },
      { x: WORLD.half + wallT / 2, z: 0, ry: Math.PI / 2 },
      { x: -(WORLD.half + wallT / 2), z: 0, ry: -Math.PI / 2 },
    ];
    wallSides.forEach((side, sideIdx) => {
      const g = new THREE.Group();
      g.position.set(side.x, 0, side.z);
      g.rotation.y = side.ry;
      root.add(g);
      addPart(g, wallLen, wallH, wallT, 0, wallH / 2, 0, wall);
      addPart(g, wallLen + 0.02, 0.55, wallT + 0.1, 0, 0.275, 0, ink);
      addPart(g, wallLen + 0.04, 0.2, wallT + 0.24, 0, wallH + 0.02, 0, trim, { receive: false });
      addPart(g, wallLen + 0.02, 0.1, wallT + 0.12, 0, wallH - 0.28, 0, wallMid, { cast: false });
      addPart(g, wallLen - 1.0, 0.95, 0.05, 0, 1.36, -wallT / 2 - 0.02, ink, { cast: false, receive: false });
      addPart(g, wallLen - 1.0, 0.62, 0.035, 0, 1.36, -wallT / 2 - 0.052, wallMid, { cast: false, receive: false });
      addPart(g, wallLen - 0.6, 0.075, 0.035, 0, 3.68, -wallT / 2 - 0.035, glow, { cast: false, receive: false });
      const bays = 8;
      for (let i = 0; i <= bays; i++) {
        const lx = -wallLen / 2 + 0.55 + (i * (wallLen - 1.1)) / bays;
        addPart(g, 0.24, wallH - 0.7, 0.12, lx, wallH / 2 + 0.12, -wallT / 2 - 0.035, trim);
        if (i < bays) {
          const cx = lx + (wallLen - 1.1) / bays / 2;
          addPart(g, 2.1, 0.32, 0.045, cx, 4.42, -wallT / 2 - 0.025, (i + sideIdx) % 3 === 0 ? glowAccent : wallMid, { cast: false, receive: false });
          addPart(g, 0.055, 1.7, 0.035, cx, 2.55, wallT / 2 + 0.04, (i + sideIdx) % 2 === 0 ? glow : glowAccent, { cast: false, receive: false });
        }
      }
      addPart(g, wallLen - 0.8, 0.06, 0.03, 0, 4.85, wallT / 2 + 0.02, glowAccent, { cast: false, receive: false });
    });

    // Interior cover, one group per shared collision box.
    for (const b of map.boxes) {
      const g = new THREE.Group();
      g.position.set(b.cx, 0, b.cz);
      root.add(g);
      const { sx, sz, h, style } = b;
      let bodyMat = wall;
      if (style === 'ivory') bodyMat = trim;
      else if (style === 'low') bodyMat = accent;
      else if (style === 'crate') bodyMat = wallMid;
      else if (style === 'mint') bodyMat = mint;
      else if (style === 'tower') bodyMat = wallMid;
      else if (style === 'block') bodyMat = wall;

      addPart(g, sx + 0.14, 0.28, sz + 0.14, 0, 0.14, 0, ink);
      addPart(g, sx, h - 0.3, sz, 0, 0.26 + (h - 0.3) / 2, 0, bodyMat);
      addPart(g, sx + 0.12, 0.16, sz + 0.12, 0, h + 0.02, 0, trim, { receive: false });

      if (style === 'low') {
        addBand(g, sx, sz, 0.34, 0.11, 0.03, 0.08, ink);
        addBand(g, sx, sz, h - 0.35, 0.055, 0.035, 0.18, trim);
      } else {
        addBand(g, sx, sz, h - 0.6, 0.07, 0.04, 0.24, glow);
        addBand(g, sx, sz, Math.min(1.5, h * 0.42), 0.075, 0.035, 0.25, ink);
        if (h > 3.3) {
          addBand(g, sx, sz, h - 1.55, 0.06, 0.035, 0.35, trim);
          for (const ax of [-1, 1]) {
            for (const az of [-1, 1]) {
              addPart(g, 0.16, h - 1.25, 0.16, ax * (sx / 2 - 0.07), 0.35 + (h - 0.3) / 2, az * (sz / 2 - 0.07), trim, { cast: false });
            }
          }
        }
      }

      if (style === 'crate' || style === 'mint') {
        const panel = style === 'mint' ? ink : wall;
        for (const s of [-1, 1]) {
          addPart(g, sx * 0.62, h * 0.48, 0.035, 0, h * 0.5, s * (sz / 2 + 0.02), panel, { cast: false });
          addPart(g, 0.035, h * 0.48, sz * 0.62, s * (sx / 2 + 0.02), h * 0.5, 0, panel, { cast: false });
        }
        addCrossBraces(g, sx, sz, h * 0.5, 0.68, h * 0.4, trim);
        addBand(g, sx, sz, h * 0.5, 0.1, 0.045, sx * 0.34, style === 'mint' ? glowAccent : glow);
      } else if (style === 'block') {
        for (const s of [-1, 1]) {
          addPart(g, sx * 0.56, h * 0.4, 0.055, 0, h * 0.42, s * (sz / 2 + 0.03), wallMid, { cast: false });
          addPart(g, 0.055, h * 0.4, sz * 0.56, s * (sx / 2 + 0.03), h * 0.42, 0, wallMid, { cast: false });
          addPart(g, 0.24, h * 0.26, 0.04, 0, h * 0.64, s * (sz / 2 + 0.065), glow, { cast: false, receive: false });
          addPart(g, 0.04, h * 0.26, 0.24, s * (sx / 2 + 0.065), h * 0.64, 0, glow, { cast: false, receive: false });
        }
        addBand(g, sx, sz, h * 0.72, 0.14, 0.05, 0.2, ink);
      } else if (style === 'tower') {
        // A compact beacon stack gives each layout a readable centre landmark.
        addPart(g, sx + 0.9, 0.34, sz + 0.9, 0, h + 0.2, 0, ink, { receive: false });
        addPart(g, sx + 0.62, 0.22, sz + 0.62, 0, h + 0.48, 0, trim, { receive: false });
        addPart(g, sx * 0.46, 0.62, sz * 0.46, 0, h + 0.88, 0, wall);
        const gem = new THREE.Mesh(
          new THREE.OctahedronGeometry(Math.max(0.48, Math.min(sx, sz) * 0.27), 0),
          new THREE.MeshStandardMaterial({
            color: theme.accent,
            emissive: theme.accent,
            emissiveIntensity: 0.55,
            roughness: 0.3,
            metalness: 0.35,
          }),
        );
        gem.scale.set(1, 1.55, 1);
        gem.position.set(0, h + 2.0, 0);
        gem.castShadow = true;
        g.add(gem);
        const core = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.24, 0),
          basic(theme.glow, { toneMapped: false }),
        );
        core.position.copy(gem.position);
        g.add(core);
      }
    }
    return root;
  }

  // =========================================================================
  // FLOOR & BASE
  // =========================================================================
  const floorTex = createFloorTexture(ARENA.spawns);
  floorTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(76, 76),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.7, metalness: 0.14 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  mapRoot.add(floor);
  // Thick floating slab under the arena so the menu fly-over reads as an island.
  const slab = addPart(mapRoot, 78.5, 2.6, 78.5, 0, -1.36, 0, MAT.floorSide, { cast: false, receive: false });
  addPart(mapRoot, 79.4, 0.22, 79.4, 0, -2.58, 0, MAT.ink, { cast: false, receive: false });
  addBand(mapRoot, 78.5, 78.5, -1.95, 0.09, 0.06, 0.5, MAT.glowCoral, false);
  addBand(mapRoot, 78.5, 78.5, -2.25, 0.04, 0.05, 0.5, MAT.coralDim, false);
  void slab;

  // =========================================================================
  // PERIMETER WALLS
  // =========================================================================
  const wallH = WORLD.wallHeight;
  const wallT = WORLD.wallThickness;
  const wallLen = WORLD.half * 2 + wallT * 2 + 0.2;
  const wallSides = [
    { x: 0, z: -(WORLD.half + wallT / 2), ry: 0 },
    { x: 0, z: WORLD.half + wallT / 2, ry: Math.PI },
    { x: WORLD.half + wallT / 2, z: 0, ry: Math.PI / 2 },
    { x: -(WORLD.half + wallT / 2), z: 0, ry: -Math.PI / 2 },
  ];

  wallSides.forEach((side, sideIdx) => {
    const g = new THREE.Group();
    g.position.set(side.x, 0, side.z);
    g.rotation.y = side.ry;
    mapRoot.add(g);
    // Main wall volume.
    addPart(g, wallLen, wallH, wallT, 0, wallH / 2, 0, MAT.slate);
    // Foot trim and crown.
    addPart(g, wallLen + 0.02, 0.55, wallT + 0.1, 0, 0.275, 0, MAT.ink);
    addPart(g, wallLen + 0.04, 0.2, wallT + 0.24, 0, wallH + 0.02, 0, MAT.ivory, { receive: false });
    addPart(g, wallLen + 0.02, 0.1, wallT + 0.12, 0, wallH - 0.28, 0, MAT.slateMid, { cast: false });
    // Inner face recess band.
    addPart(g, wallLen - 1.0, 0.95, 0.05, 0, 1.36, -wallT / 2 - 0.02, MAT.ink, { cast: false, receive: false });
    addPart(g, wallLen - 1.0, 0.62, 0.035, 0, 1.36, -wallT / 2 - 0.052, MAT.slateMid, { cast: false, receive: false });
    // Warm light line on the upper inner face.
    addPart(g, wallLen - 0.6, 0.075, 0.035, 0, 3.68, -wallT / 2 - 0.035, MAT.glowWarm, { cast: false, receive: false });
    // Vertical pilasters, alternating accent plates.
    const bays = 8;
    for (let i = 0; i <= bays; i++) {
      const lx = -wallLen / 2 + 0.55 + (i * (wallLen - 1.1)) / bays;
      addPart(g, 0.24, wallH - 0.7, 0.12, lx, wallH / 2 + 0.12, -wallT / 2 - 0.035, MAT.ivoryDim);
      if (i < bays) {
        const cx = lx + (wallLen - 1.1) / bays / 2;
        const accent = (i + sideIdx) % 4 === 0 ? MAT.coral : (i + sideIdx) % 4 === 2 ? MAT.mint : MAT.slateMid;
        addPart(g, 2.1, 0.32, 0.045, cx, 4.42, -wallT / 2 - 0.025, accent, { cast: false, receive: false });
        // Outer face windows.
        addPart(g, 0.13, 2.2, 0.035, cx, 2.55, wallT / 2 + 0.02, (i + sideIdx) % 3 === 0 ? MAT.coral : MAT.ink, { cast: false, receive: false });
        addPart(g, 0.055, 1.7, 0.035, cx, 2.55, wallT / 2 + 0.04, (i + sideIdx) % 2 === 0 ? MAT.glowCoral : MAT.glowWarm, { cast: false, receive: false });
      }
    }
    // Outer face crown light.
    addPart(g, wallLen - 0.8, 0.06, 0.03, 0, 4.85, wallT / 2 + 0.02, MAT.glowCoral, { cast: false, receive: false });
  });

  // =========================================================================
  // INTERIOR OBSTACLES
  // =========================================================================
  let towerCrystal = null;
  let towerSpire = null;
  const glowRings = [];

  const addCrossBraces = (g, sx, sz, y, spanW, spanH, barMat) => {
    const lenZ = Math.hypot(sx * spanW, spanH);
    const lenX = Math.hypot(sz * spanW, spanH);
    const angZ = Math.atan2(spanH, sx * spanW);
    const angX = Math.atan2(spanH, sz * spanW);
    for (const s of [-1, 1]) {
      addPart(g, lenZ, 0.055, 0.035, 0, y, s * (sz / 2 + 0.037), barMat, { rz: angZ * s, cast: false, receive: false });
      addPart(g, lenZ, 0.055, 0.035, 0, y, s * (sz / 2 + 0.042), barMat, { rz: -angZ * s, cast: false, receive: false });
      addPart(g, 0.035, 0.055, lenX, s * (sx / 2 + 0.037), y, 0, barMat, { rx: angX * s, cast: false, receive: false });
      addPart(g, 0.035, 0.055, lenX, s * (sx / 2 + 0.042), y, 0, barMat, { rx: -angX * s, cast: false, receive: false });
    }
  };

  for (const b of ARENA.boxes) {
    const g = new THREE.Group();
    g.position.set(b.cx, 0, b.cz);
    mapRoot.add(g);
    const { sx, sz, h, style } = b;

    if (style === 'ivory') {
      addPart(g, sx + 0.1, 0.24, sz + 0.1, 0, 0.12, 0, MAT.ink);
      addPart(g, sx, h - 0.3, sz, 0, 0.24 + (h - 0.3) / 2, 0, MAT.ivory);
      addPart(g, sx + 0.12, 0.16, sz + 0.12, 0, h + 0.01, 0, MAT.ink, { receive: false });
      addBand(g, sx, sz, h - 0.64, 0.065, 0.035, 0.25, MAT.coral);
      addBand(g, sx, sz, 1.98, 0.06, 0.03, 0.25, MAT.slateMid);
      addBand(g, sx, sz, 0.42, 0.06, 0.035, 0.12, MAT.coralDim);
      // Inset concrete panels near the floor.
      for (const s of [-1, 1]) {
        addPart(g, sx * 0.26, 1.05, 0.04, -sx * 0.18, 0.98, s * (sz / 2 + 0.022), MAT.ivoryDim, { cast: false });
        addPart(g, 0.04, 1.05, sz * 0.26, s * (sx / 2 + 0.022), 0.98, -sz * 0.18, MAT.ivoryDim, { cast: false });
      }
    } else if (style === 'slate') {
      addPart(g, sx + 0.1, 0.3, sz + 0.1, 0, 0.15, 0, MAT.ink);
      addPart(g, sx, h - 0.24, sz, 0, 0.2 + (h - 0.24) / 2, 0, MAT.slate);
      addPart(g, sx + 0.16, 0.15, sz + 0.16, 0, h + 0.03, 0, MAT.ivory, { receive: false });
      addPart(g, sx + 0.06, 0.07, sz + 0.06, 0, h - 0.27, 0, MAT.ink, { cast: false });
      addBand(g, sx, sz, 2.35, 0.09, 0.04, 0.45, MAT.glowCyan);
      addBand(g, sx, sz, 2.35, 0.44, 0.05, 0.52, MAT.ink);
      // Put the glow line on top of the recess band again so it stays visible.
      addBand(g, sx, sz, 2.35, 0.075, 0.07, 0.48, MAT.glowCyan);
      // End caps & slit windows.
      for (const s of [-1, 1]) {
        addPart(g, 0.08, h - 0.7, sz * 0.16, s * (sx / 2 + 0.035), h / 2 + 0.08, 0, MAT.ivoryDim, { cast: false });
        addPart(g, sx * 0.16, h - 0.7, 0.08, 0, h / 2 + 0.08, s * (sz / 2 + 0.035), MAT.ivoryDim, { cast: false });
        addPart(g, sx * 0.055, 0.7, 0.08, 0, 1.0, s * (sz / 2 + 0.035), MAT.coral, { cast: false });
      }
      // Thin cyan slits on the two ends.
      for (const s of [-1, 1]) {
        addPart(g, 0.035, h * 0.44, 0.085, s * (sx / 2 + 0.035), h * 0.57, 0, MAT.glowCyan, { cast: false, receive: false });
      }
    } else if (style === 'low') {
      addPart(g, sx + 0.06, 0.13, sz + 0.06, 0, 0.065, 0, MAT.ink);
      addPart(g, sx, h - 0.16, sz, 0, 0.11 + (h - 0.16) / 2, 0, MAT.coral);
      addPart(g, sx + 0.12, 0.11, sz + 0.12, 0, h + 0.0, 0, MAT.cream, { receive: false });
      addBand(g, sx, sz, 0.36, 0.11, 0.035, 0.08, MAT.ink);
      addBand(g, sx, sz, h - 0.25, 0.055, 0.035, 0.2, MAT.cream);
      // Small diagonal hazard cuts.
      for (const s of [-1, 1]) {
        addPart(g, 0.22, h * 0.62, 0.035, -sx * 0.29, h * 0.56, s * (sz / 2 + 0.02), MAT.coralDim, { rz: 0.32, cast: false });
        addPart(g, 0.22, h * 0.62, 0.035, sx * 0.29, h * 0.56, s * (sz / 2 + 0.02), MAT.coralDim, { rz: 0.32, cast: false });
      }
    } else if (style === 'crate' || style === 'mint') {
      const isMint = style === 'mint';
      const accent = isMint ? MAT.mint : MAT.coral;
      const panel = isMint ? std('#1e6e6c', 0.6, 0.28) : MAT.slateMid;
      addCrossBraces(g, sx, sz, h * 0.5, 0.7, h * 0.42, MAT.cream);
      addPart(g, sx + 0.04, 0.16, sz + 0.04, 0, 0.08, 0, MAT.ink);
      addPart(g, sx, h - 0.16, sz, 0, 0.12 + (h - 0.16) / 2, 0, MAT.ink);
      // Recessed side panels (drawn after the body and before the braces for contrast).
      for (const s of [-1, 1]) {
        addPart(g, sx * 0.66, h * 0.52, 0.035, 0, h * 0.5, s * (sz / 2 + 0.02), panel, { cast: false });
        addPart(g, 0.035, h * 0.52, sz * 0.66, s * (sx / 2 + 0.02), h * 0.5, 0, panel, { cast: false });
      }
      addPart(g, sx + 0.09, 0.13, sz + 0.09, 0, h + 0.015, 0, accent, { receive: false });
      addPart(g, sx * 0.36, 0.04, sz * 0.36, 0, h + 0.095, 0, MAT.glowSoft, { cast: false, receive: false });
      // Vertical corner protectors.
      for (const ax of [-1, 1]) {
        for (const az of [-1, 1]) {
          addPart(g, 0.1, h - 0.3, 0.1, ax * (sx / 2 - 0.015), 0.12 + (h - 0.3) / 2, az * (sz / 2 - 0.015), MAT.ivoryDim, { cast: false });
        }
      }
      // Small glowing stamp at the centre of each side.
      addBand(g, sx, sz, h * 0.5, 0.14, 0.05, sx * 0.33, isMint ? MAT.glowCyan : MAT.glowCoral);
    } else if (style === 'block') {
      addPart(g, sx + 0.16, 0.42, sz + 0.16, 0, 0.21, 0, MAT.ink);
      addPart(g, sx, h - 0.36, sz, 0, 0.3 + (h - 0.36) / 2, 0, MAT.slate);
      addPart(g, sx + 0.22, 0.22, sz + 0.22, 0, h + 0.03, 0, MAT.ivory, { receive: false });
      // Beige architectural panels on each face.
      for (const s of [-1, 1]) {
        addPart(g, sx * 0.58, h * 0.44, 0.055, 0, h * 0.42, s * (sz / 2 + 0.03), MAT.ivoryDim, { cast: false });
        addPart(g, 0.055, h * 0.44, sz * 0.58, s * (sx / 2 + 0.03), h * 0.42, 0, MAT.ivoryDim, { cast: false });
        addPart(g, 0.26, h * 0.3, 0.035, 0, h * 0.63, s * (sz / 2 + 0.062), MAT.ink, { cast: false });
        addPart(g, 0.035, h * 0.3, 0.26, s * (sx / 2 + 0.062), h * 0.63, 0, MAT.ink, { cast: false });
        addPart(g, 0.085, h * 0.24, 0.035, 0, h * 0.63, s * (sz / 2 + 0.082), MAT.glowCoral, { cast: false, receive: false });
        addPart(g, 0.035, h * 0.24, 0.085, s * (sx / 2 + 0.082), h * 0.63, 0, MAT.glowCoral, { cast: false, receive: false });
      }
      addBand(g, sx, sz, 1.05, 0.1, 0.035, 0.3, MAT.coral);
      addBand(g, sx, sz, h * 0.72, 0.16, 0.05, 0.2, MAT.ink);
      // Rooftop plant.
      const roof = new THREE.Group();
      roof.position.set(0.55, h + 0.14, -0.45);
      g.add(roof);
      addPart(roof, 1.7, 0.52, 1.4, 0, 0.26, 0, MAT.slateMid);
      addPart(roof, 1.8, 0.09, 1.5, 0, 0.56, 0, MAT.ivoryDim, { receive: false });
      addPart(roof, 0.95, 0.1, 0.04, 0, 0.27, 0.72, MAT.ink, { cast: false });
      addPart(roof, 0.68, 0.05, 0.03, 0, 0.27, 0.748, MAT.glowCoral, { cast: false, receive: false });
      addPart(roof, 0.9, 0.26, 0.9, -0.1, 0.73, -0.1, MAT.slate);
    } else if (style === 'tower') {
      addPart(g, sx + 1.3, 0.42, sz + 1.3, 0, 0.21, 0, MAT.ink);
      addPart(g, sx + 0.65, 0.38, sz + 0.65, 0, 0.6, 0, MAT.slateMid);
      addPart(g, sx, h - 0.5, sz, 0, 0.72 + (h - 0.5) / 2, 0, MAT.slate);
      // Ivory corner fins.
      for (const ax of [-1, 1]) {
        for (const az of [-1, 1]) {
          addPart(g, 0.26, h - 1.1, 0.26, ax * (sx / 2 - 0.08), 1.0 + (h - 1.1) / 2, az * (sz / 2 - 0.08), MAT.ivoryDim, { cast: true });
        }
      }
      addBand(g, sx, sz, 1.05, 0.32, 0.06, 0.16, MAT.ink);
      addBand(g, sx, sz, 2.55, 0.07, 0.055, 0.38, MAT.glowCoral);
      addBand(g, sx, sz, h - 0.85, 0.11, 0.055, 0.26, MAT.coral);
      addBand(g, sx, sz, 4.2, 0.07, 0.05, 0.5, MAT.ivoryDim);
      // Tall slit "eyes" on every face.
      for (const s of [-1, 1]) {
        addPart(g, 0.46, h * 0.36, 0.05, 0, h * 0.58, s * (sz / 2 + 0.028), MAT.ink, { cast: false });
        addPart(g, 0.13, h * 0.29, 0.045, 0, h * 0.58, s * (sz / 2 + 0.054), MAT.glowCoral, { cast: false, receive: false });
        addPart(g, 0.05, h * 0.36, 0.46, s * (sx / 2 + 0.028), h * 0.58, 0, MAT.ink, { cast: false });
        addPart(g, 0.045, h * 0.29, 0.13, s * (sx / 2 + 0.054), h * 0.58, 0, MAT.glowCoral, { cast: false, receive: false });
      }
      // Crown.
      addPart(g, sx + 0.42, 0.22, sz + 0.42, 0, h + 0.02, 0, MAT.ivory, { receive: false });
      addPart(g, 3.2, 0.28, 3.2, 0, h + 0.27, 0, MAT.slateMid);
      towerCrystal = new THREE.Mesh(
        new THREE.OctahedronGeometry(1.22, 0),
        new THREE.MeshStandardMaterial({ color: '#ff7451', emissive: '#ff5632', emissiveIntensity: 0.55, roughness: 0.3, metalness: 0.35 }),
      );
      towerCrystal.scale.set(1, 1.55, 1);
      towerCrystal.position.set(0, h + 1.9, 0);
      towerCrystal.castShadow = true;
      g.add(towerCrystal);
      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.42, 0),
        new THREE.MeshBasicMaterial({ color: '#ffe4c3', toneMapped: false }),
      );
      core.position.set(0, h + 1.9, 0);
      core.scale.set(1, 1.4, 1);
      g.add(core);
      towerSpire = new THREE.Group();
      towerSpire.position.set(0, h + 4.3, 0);
      g.add(towerSpire);
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.11, 1.6, 8), MAT.slateMid);
      spire.castShadow = true;
      towerSpire.add(spire);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), MAT.glowWarm);
      tip.position.y = 0.86;
      towerSpire.add(tip);
      // Small light rings orbiting the monument base.
      for (let i = 0; i < 3; i++) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(3.25 + i * 0.16, 0.028, 6, 72),
          basic(i === 0 ? 0xffb28d : 0xff8266, { transparent: true, opacity: 0.65, toneMapped: false }),
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.y = 3.6 + i * 0.22;
        const orbit = new THREE.Group();
        orbit.position.set(b.cx, 0, b.cz);
        orbit.add(ring);
        ring.position.x = 0;
        ring.position.z = 0;
        ring.userData.phase = i * 1.8;
        orbit.userData.ring = ring;
        orbit.userData.speed = 0.25 - i * 0.05;
        mapRoot.add(orbit);
        glowRings.push(orbit);
      }
    }
  }

  // =========================================================================
  // DISTANT MONOLITHS
  // =========================================================================
  {
    const monoMats = [std('#0e1426', 0.95, 0.06), std('#171d36', 0.92, 0.08), std('#202644', 0.9, 0.1)];
    const rng = (() => {
      let s = 9327;
      return () => {
        s = (s * 48271) % 2147483647;
        return s / 2147483647;
      };
    })();
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const radius = 66 + rng() * 56;
      const w = 5 + rng() * 8;
      const d = 4 + rng() * 7;
      const height = 18 + rng() * 34;
      const x = Math.sin(angle) * radius;
      const z = Math.cos(angle) * radius;
      const g = new THREE.Group();
      g.position.set(x, -14 + height / 2, z);
      g.rotation.y = angle + (rng() - 0.5) * 0.8;
      if (rng() < 0.4) g.rotation.z = (rng() - 0.5) * 0.16;
      scene.add(g);
      const mat = monoMats[i % monoMats.length];
      const m = addPart(g, w, height, d, 0, 0, 0, mat, { cast: false, receive: false });
      // Stepped top on some.
      if (rng() < 0.65) {
        addPart(g, w * 0.62, height * 0.26, d * 0.66, 0, height * 0.6, 0, mat, { cast: false, receive: false });
      }
      // Warm architectural slits on the inward side.
      if (rng() < 0.72) {
        const slit = addPart(g, 0.11, height * 0.42, 0.05, (rng() - 0.5) * w * 0.4, 4, d / 2 + 0.03, i % 3 === 0 ? MAT.glowCoral : MAT.glowWarm, { cast: false, receive: false });
        slit.material.fog = true;
      }
      void m;
    }
    // A low ridge ring behind the monoliths to anchor the horizon.
    const ridgeMat = std('#0c1225', 0.98, 0.02);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const r = 150 + rng() * 28;
      const g = new THREE.Group();
      g.position.set(Math.cos(a) * r, -24, Math.sin(a) * r);
      g.rotation.y = -a;
      scene.add(g);
      addPart(g, 44 + rng() * 24, 28 + rng() * 34, 20, 0, 14, 0, ridgeMat, { cast: false, receive: false });
    }
  }

  // =========================================================================
  // ATMOSPHERE — dust motes drifting in the low sun.
  // =========================================================================
  const dustGeo = new THREE.BufferGeometry();
  {
    const pts = [];
    let seed = 4242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 260; i++) {
      pts.push((rand() - 0.5) * 64, 0.4 + rand() * 7.5, (rand() - 0.5) * 64);
    }
    dustGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  }
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ color: 0xffd2aa, size: 0.055, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
  );
  scene.add(dust);

  // =========================================================================
  // EFFECTS — tracers & impact sparks live in world space.
  // =========================================================================
  const fxGroup = new THREE.Group();
  scene.add(fxGroup);

  // =========================================================================
  // VISION CONE — combat-only render culling (no dark edge overlay)
  // =========================================================================
  const VISION_H = THREE.MathUtils.degToRad(VISION_CONE.horizontalHalfAngle);
  const VISION_V = THREE.MathUtils.degToRad(VISION_CONE.verticalHalfAngle);
  const visionCosH = Math.cos(VISION_H);
  const visionSinH = Math.sin(VISION_H);
  const visionCosV = Math.cos(VISION_V);
  const visionSinV = Math.sin(VISION_V);

  // Only the active map layer participates in vision culling. Sky / celestial
  // backdrop / dust / dynamic FX and the distant skyline are left alone.
  let activeMap = ARENA;
  let activeMapRoot = mapRoot;
  const visionSkipRoots = new Set([sky, celestial, dust, fxGroup]);
  let visionCullables = [];
  let visionCullCount = 0;

  function applyMapTheme(map) {
    const t = { ...ARENA.theme, ...(map.theme || {}) };
    scene.fog.color.set(t.fog);
    scene.fog.near = Number(t.fogNear) || 64;
    scene.fog.far = Number(t.fogFar) || 185;
    renderer.setClearColor(t.clear, 1);
    sunLight.color.set(t.sun);
    hemi.color.set(t.hemiSky);
    hemi.groundColor.set(t.hemiGround);
    fillLight.color.set(t.fill);
  }

  function rebuildVisionCullables() {
    visionCullables = [];
    if (!activeMapRoot) return;
    // A layer may have been left half-culled by a previous combat frame.
    activeMapRoot.traverse((obj) => {
      if (obj.isMesh) obj.visible = true;
    });
    const worldScale = new THREE.Vector3();
    scene.updateMatrixWorld(true);
    scene.traverse((obj) => {
      if (!obj.isMesh) return;
      for (let p = obj; p; p = p.parent) {
        if (visionSkipRoots.has(p)) return;
        // Inactive map layers are still attached to the scene but never shown.
        if (p.userData?.mapLayer && p !== activeMapRoot) return;
        if (p === scene) break;
      }
      const geo = obj.geometry;
      if (!geo) return;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (!geo.boundingSphere) return;
      obj.getWorldScale(worldScale);
      const radius = geo.boundingSphere.radius
        * Math.max(Math.abs(worldScale.x), Math.abs(worldScale.y), Math.abs(worldScale.z));
      visionCullables.push({ mesh: obj, radius, baseVisible: obj.visible });
    });
  }

  /**
   * Switch the visible battleground. Hidden layers stay in memory so returning
   * to a recently played map is instant. Shared collision data never changes
   * here; main.js updates its own prediction map before calling this.
   */
  function setMap(mapId) {
    const next = getMap(mapId);
    if (next.id === activeMap.id) return false;
    activeMapRoot.visible = false;
    let root = mapLayers.get(next.id);
    if (!root) {
      root = buildAltMapRoot(next);
      scene.add(root);
      mapLayers.set(next.id, root);
    }
    for (const [id, layer] of mapLayers) layer.visible = id === next.id;
    root.visible = true;
    activeMap = next;
    activeMapRoot = root;
    applyMapTheme(next);
    rebuildVisionCullables();
    visionCullCount = 0;
    return true;
  }

  rebuildVisionCullables();
  applyMapTheme(ARENA);

  const tracerGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
  const UP = new THREE.Vector3(0, 1, 0);
  const glowTex = createRadialTexture(128, [
    [0, 'rgba(255,255,255,1)'],
    [0.3, 'rgba(255,238,210,0.9)'],
    [0.65, 'rgba(255,170,110,0.35)'],
    [1, 'rgba(255,120,70,0)'],
  ]);
  const tracers = [];
  const impacts = [];

  function makeUnitDir(x1, y1, z1, x2, y2, z2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dy, dz) || 1;
    return { dx: dx / len, dy: dy / len, dz: dz / len, len };
  }

  function spawnTracer(from, to, opts = {}) {
    const a = Array.isArray(from) ? new THREE.Vector3(from[0], from[1], from[2]) : from.clone();
    const b = Array.isArray(to) ? new THREE.Vector3(to[0], to[1], to[2]) : to.clone();
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 0.05) return;
    dir.divideScalar(len);
    const mat = new THREE.MeshBasicMaterial({
      color: opts.color ?? 0xffd6a4,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const mesh = new THREE.Mesh(tracerGeo, mat);
    mesh.position.copy(a).addScaledVector(dir, len / 2);
    mesh.quaternion.setFromUnitVectors(UP, dir);
    const width = opts.width ?? 0.018;
    mesh.scale.set(width, len, width);
    mesh.frustumCulled = false;
    fxGroup.add(mesh);
    tracers.push({ mesh, mat, life: opts.life ?? 0.085, maxLife: opts.life ?? 0.085, width });
  }

  function spawnImpact(pos, opts = {}) {
    const p = Array.isArray(pos) ? new THREE.Vector3(pos[0], pos[1], pos[2]) : pos.clone();
    const color = new THREE.Color(opts.color ?? 0xffc38f);
    const big = !!opts.big;
    const flashMat = new THREE.SpriteMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.position.copy(p);
    const baseScale = big ? 1.25 : 0.42;
    flash.scale.setScalar(baseScale);
    fxGroup.add(flash);
    const shards = [];
    const count = big ? 9 : 4;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: glowTex,
        color,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        fog: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.position.copy(p);
      const size = (big ? 0.14 : 0.075) + Math.random() * (big ? 0.15 : 0.07);
      sp.scale.setScalar(size);
      fxGroup.add(sp);
      const a = Math.random() * Math.PI * 2;
      const up = Math.random() * (big ? 4.8 : 2.7);
      const v = new THREE.Vector3(Math.cos(a) * (0.8 + Math.random() * (big ? 3.6 : 2.2)), up, Math.sin(a) * (0.8 + Math.random() * (big ? 3.6 : 2.2)));
      shards.push({ sp, mat, v, life: 0, maxLife: 0.22 + Math.random() * (big ? 0.35 : 0.16) });
    }
    impacts.push({
      flash,
      flashMat,
      shards,
      life: 0,
      maxLife: big ? 0.22 : 0.14,
      baseScale,
      big,
    });
  }

  // =========================================================================
  // FIRST-PERSON VIEWMODEL
  // =========================================================================
  const viewScene = new THREE.Scene();
  const viewCamera = new THREE.PerspectiveCamera(55, 16 / 9, 0.03, 20);
  viewCamera.position.set(0, 0, 0);
  viewScene.add(new THREE.HemisphereLight(0xffead8, 0x3b3049, 1.85));
  const gunKey = new THREE.DirectionalLight(0xffe2c2, 2.35);
  gunKey.position.set(-1.4, 2.2, 1.1);
  viewScene.add(gunKey);
  const gunRim = new THREE.DirectionalLight(0x88a6ff, 1.35);
  gunRim.position.set(2.0, 0.7, -1.6);
  viewScene.add(gunRim);
  const gunWarm = new THREE.PointLight(0xff855e, 3, 4, 2);
  gunWarm.position.set(0.3, -0.1, -0.8);
  viewScene.add(gunWarm);

  const GM = {
    ink: std('#111827', 0.42, 0.62),
    graphite: std('#1f293c', 0.38, 0.68),
    steel: std('#566178', 0.28, 0.82),
    shell: std('#d2c4ae', 0.55, 0.2),
    coral: std('#f06345', 0.42, 0.3),
    coralDim: std('#a23d30', 0.5, 0.35),
    sleeve: std('#8f8172', 0.86, 0.04),
    glove: std('#171d2b', 0.72, 0.22),
    glow: basic(0xffd9b0, { toneMapped: false }),
    glowCyan: basic(0x8ef3e5, { toneMapped: false }),
    // The optic lens is only a faint tint over the arena. Keep it nearly clear:
    // the viewmodel is drawn over a cleared depth buffer, so any opaque sight
    // geometry in front of the camera hides the world behind the scope.
    glass: basic(0x9cf4ea, { transparent: true, opacity: 0.08, depthWrite: false, toneMapped: false }),
  };
  const gAdd = (parent, w, h, d, x, y, z, material, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(UNIT, material);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    parent.add(m);
    return m;
  };

  const gunRoot = new THREE.Group();
  gunRoot.position.set(0.265, -0.24, -1.12);
  gunRoot.rotation.set(0.03, 0.09, 0.015);
  gunRoot.scale.setScalar(0.8);
  viewScene.add(gunRoot);
  const GUN_BASE_POS = gunRoot.position.clone();
  const GUN_BASE_ROT = new THREE.Euler(0.03, 0.09, 0.015);
  const GUN_BASE_ROT_X = GUN_BASE_ROT.x;
  const GUN_BASE_ROT_Y = GUN_BASE_ROT.y;
  const GUN_BASE_ROT_Z = GUN_BASE_ROT.z;

  // Rifle viewmodel (VK-7 / C-9 / KV-12). The LR-8 sniper rifle has its own
  // model below; setWeaponModel() toggles between the two groups.
  const rifleModel = new THREE.Group();
  rifleModel.name = 'rifle-viewmodel';
  gunRoot.add(rifleModel);

  // Receiver.
  gAdd(rifleModel, 0.15, 0.16, 0.55, 0, 0, 0, GM.ink);
  gAdd(rifleModel, 0.158, 0.035, 0.44, 0, 0.072, -0.035, GM.graphite);
  // Upper cream shroud.
  gAdd(rifleModel, 0.128, 0.085, 0.36, 0, 0.12, -0.075, GM.shell);
  gAdd(rifleModel, 0.106, 0.022, 0.33, 0, 0.17, -0.07, GM.graphite);
  for (let i = 0; i < 5; i++) {
    gAdd(rifleModel, 0.112, 0.028, 0.026, 0, 0.178, -0.19 + i * 0.065, GM.ink);
  }
  // Coral handguard with vent slots.
  gAdd(rifleModel, 0.148, 0.14, 0.34, 0, -0.002, -0.385, GM.coral);
  gAdd(rifleModel, 0.156, 0.045, 0.07, 0, -0.002, -0.225, GM.coralDim);
  for (let i = 0; i < 3; i++) {
    for (const s of [-1, 1]) {
      gAdd(rifleModel, 0.012, 0.038, 0.058, s * 0.076, 0.012, -0.32 - i * 0.085, GM.ink);
    }
  }
  gAdd(rifleModel, 0.072, 0.044, 0.3, 0, 0.092, -0.395, GM.shell);
  // Barrel, muzzle brake and glowing collar.
  {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.023, 0.5, 12), GM.steel);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.018, -0.57);
    rifleModel.add(barrel);
    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.052, 0.14, 12), GM.ink);
    brake.rotation.x = Math.PI / 2;
    brake.position.set(0, 0.018, -0.835);
    rifleModel.add(brake);
    const slot = gAdd(rifleModel, 0.09, 0.012, 0.076, 0, 0.018, -0.842, GM.steel);
    slot.rotation.z = 0;
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.011, 6, 16), GM.glow);
    collar.position.set(0, 0.018, -0.762);
    rifleModel.add(collar);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.037, 0.009, 6, 14), GM.coral);
    ring.position.set(0, 0.018, -0.907);
    rifleModel.add(ring);
  }
  // Stock.
  gAdd(rifleModel, 0.11, 0.15, 0.27, 0, -0.015, 0.36, GM.ink);
  gAdd(rifleModel, 0.122, 0.06, 0.24, 0, 0.072, 0.345, GM.shell);
  gAdd(rifleModel, 0.14, 0.18, 0.055, 0, -0.018, 0.505, GM.graphite);
  gAdd(rifleModel, 0.148, 0.04, 0.06, 0, 0.06, 0.51, GM.coral);
  gAdd(rifleModel, 0.148, 0.045, 0.065, 0, 0.055, 0.51, GM.ink);
  gAdd(rifleModel, 0.045, 0.045, 0.14, 0, 0.04, 0.21, GM.graphite);
  // Grip and trigger guard.
  gAdd(rifleModel, 0.08, 0.21, 0.11, 0, -0.175, 0.125, GM.ink, 0.28, 0, 0);
  gAdd(rifleModel, 0.085, 0.035, 0.12, 0, -0.258, 0.15, GM.steel, 0.28, 0, 0);
  gAdd(rifleModel, 0.034, 0.024, 0.14, 0, -0.1, 0.01, GM.steel);
  // Magazine (kept as a reference so it can drop during reloads).
  const mag = new THREE.Group();
  mag.position.set(0, -0.14, -0.07);
  rifleModel.add(mag);
  const MAG_BASE_Y = mag.position.y;
  gAdd(mag, 0.094, 0.22, 0.155, 0, -0.075, 0, GM.ink, -0.2, 0, 0);
  gAdd(mag, 0.102, 0.045, 0.165, 0, -0.095, 0.012, GM.shell, -0.2, 0, 0);
  gAdd(mag, 0.1, 0.035, 0.16, 0, -0.17, 0.045, GM.coral, -0.2, 0, 0);
  // Holographic optic. The frame is deliberately hollow: four thin rails around
  // an open window, a faint glass pane and a tiny emitter dot. There must be no
  // solid box or plate inside this aperture, otherwise the first-person overlay
  // (rendered on a cleared depth buffer) would paint over the arena when aiming.
  const OPTIC_Y = 0.22;
  const OPTIC_Z = -0.045;
  // Bottom and top rails of the window.
  gAdd(rifleModel, 0.088, 0.012, 0.105, 0, OPTIC_Y - 0.031, OPTIC_Z, GM.ink);
  gAdd(rifleModel, 0.088, 0.012, 0.105, 0, OPTIC_Y + 0.032, OPTIC_Z, GM.ink);
  // Left and right posts.
  gAdd(rifleModel, 0.012, 0.075, 0.105, -0.038, OPTIC_Y, OPTIC_Z, GM.ink);
  gAdd(rifleModel, 0.012, 0.075, 0.105, 0.038, OPTIC_Y, OPTIC_Z, GM.ink);
  // Protective hood above the window (clear of the sight line).
  gAdd(rifleModel, 0.096, 0.018, 0.125, 0, OPTIC_Y + 0.045, OPTIC_Z - 0.005, GM.shell);
  // Rear lens, barely tinted. Its depth buffer is disabled so it blends over
  // the already-rendered arena without occluding anything.
  gAdd(rifleModel, 0.062, 0.051, 0.004, 0, OPTIC_Y, OPTIC_Z + 0.038, GM.glass);
  // Holographic emitter dot at the exact centre of the window.
  gAdd(rifleModel, 0.006, 0.006, 0.006, 0, OPTIC_Y, OPTIC_Z + 0.044, GM.glowCyan);
  // Top adjustment drum.
  gAdd(rifleModel, 0.026, 0.02, 0.036, 0, OPTIC_Y + 0.064, OPTIC_Z + 0.02, GM.graphite);
  // Side glow strip.
  gAdd(rifleModel, 0.012, 0.026, 0.26, 0.079, 0.025, -0.33, GM.glow);
  gAdd(rifleModel, 0.012, 0.018, 0.16, -0.079, 0.02, -0.33, GM.glow);
  // Right forearm & glove, coming up from below the camera.
  gAdd(gunRoot, 0.16, 0.16, 0.56, 0.115, -0.32, 0.36, GM.sleeve, -0.22, -0.13, -0.12);
  gAdd(gunRoot, 0.17, 0.05, 0.13, 0.088, -0.26, 0.25, GM.coral, -0.22, -0.13, -0.12);
  gAdd(gunRoot, 0.14, 0.13, 0.18, 0.02, -0.155, 0.13, GM.glove, 0.25, 0, 0);
  gAdd(gunRoot, 0.16, 0.045, 0.072, 0.02, -0.1, 0.115, GM.shell, 0.25, 0, 0);
  // Left glove bracing the handguard from below.
  gAdd(gunRoot, 0.14, 0.13, 0.17, -0.052, -0.14, -0.34, GM.glove, 0.0, 0.0, 0.1);
  gAdd(gunRoot, 0.155, 0.04, 0.08, -0.052, -0.082, -0.335, GM.shell, 0.0, 0.0, 0.1);

  // -------------------------------------------------------------------------
  // LR-8 sniper rifle viewmodel: long barrel, heavy stock and a large 6x scope.
  // Its scope frame is hollow (open aperture + nearly clear lenses) for the
  // same reason as the rifle optic: the viewmodel is drawn over a cleared depth
  // buffer, so opaque geometry on the sightline would hide the zoomed world.
  // -------------------------------------------------------------------------
  const sniperModel = new THREE.Group();
  sniperModel.name = 'sniper-viewmodel';
  sniperModel.visible = false;
  gunRoot.add(sniperModel);
  let sniperBolt = null;
  let sniperKnob = null;
  {
    // Receiver / chassis and barrel shroud.
    gAdd(sniperModel, 0.13, 0.145, 0.62, 0, 0, 0.02, GM.ink);
    gAdd(sniperModel, 0.14, 0.03, 0.48, 0, 0.078, 0.02, GM.graphite);
    gAdd(sniperModel, 0.11, 0.09, 0.34, 0, 0.03, -0.36, GM.shell);
    gAdd(sniperModel, 0.12, 0.09, 0.28, 0, -0.02, -0.53, GM.coral);
    gAdd(sniperModel, 0.10, 0.018, 0.34, 0, 0.09, -0.40, GM.ink);
    // Long heavy barrel and large muzzle brake.
    const bbl = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.020, 0.80, 12), GM.steel);
    bbl.rotation.x = Math.PI / 2;
    bbl.position.set(0, 0.02, -0.96);
    sniperModel.add(bbl);
    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.042, 0.11, 12), GM.ink);
    brake.rotation.x = Math.PI / 2;
    brake.position.set(0, 0.02, -1.36);
    sniperModel.add(brake);
    const brakeRing = new THREE.Mesh(new THREE.TorusGeometry(0.038, 0.008, 6, 14), GM.coral);
    brakeRing.position.set(0, 0.02, -1.405);
    sniperModel.add(brakeRing);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.01, 6, 16), GM.glow);
    collar.position.set(0, 0.02, -0.60);
    sniperModel.add(collar);
    // Heavy stock with butt pad and cheek rest.
    gAdd(sniperModel, 0.11, 0.16, 0.34, 0, -0.02, 0.50, GM.ink);
    gAdd(sniperModel, 0.125, 0.055, 0.30, 0, 0.068, 0.47, GM.shell);
    gAdd(sniperModel, 0.16, 0.22, 0.055, 0, -0.035, 0.70, GM.graphite);
    gAdd(sniperModel, 0.17, 0.045, 0.06, 0, 0.075, 0.71, GM.coral);
    gAdd(sniperModel, 0.09, 0.035, 0.07, 0, 0.10, 0.31, GM.ink);
    // Pistol grip, trigger guard, detachable box magazine and bolt handle.
    gAdd(sniperModel, 0.075, 0.20, 0.10, 0, -0.165, 0.17, GM.ink, 0.22, 0, 0);
    gAdd(sniperModel, 0.08, 0.03, 0.11, 0, -0.25, 0.19, GM.steel, 0.22, 0, 0);
    gAdd(sniperModel, 0.09, 0.13, 0.16, 0, -0.12, -0.09, GM.ink, -0.14, 0, 0);
    gAdd(sniperModel, 0.095, 0.03, 0.17, 0, -0.185, -0.075, GM.coral, -0.14, 0, 0);
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.15, 8), GM.steel);
    bolt.rotation.z = Math.PI / 2;
    bolt.position.set(0.11, 0.035, 0.15);
    sniperModel.add(bolt);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 6), GM.ink);
    knob.position.set(0.19, 0.035, 0.15);
    sniperModel.add(knob);
    sniperBolt = bolt;
    sniperKnob = knob;
    // Folded bipod legs under the long barrel.
    gAdd(sniperModel, 0.012, 0.012, 0.28, -0.035, -0.055, -0.64, GM.steel, 0, 0, 0.22);
    gAdd(sniperModel, 0.012, 0.012, 0.28, 0.035, -0.055, -0.64, GM.steel, 0, 0, -0.22);

    // 6x scope: large objective / ocular bells and a clear central tube. The
    // lens planes are nearly transparent (GM.glass, opacity 0.08) and the rails
    // are thin, so nothing opaque crosses the sightline.
    const SC_Y = 0.24;
    const SC_Z = -0.05;
    gAdd(sniperModel, 0.058, 0.012, 0.34, 0, SC_Y - 0.046, SC_Z, GM.ink);
    gAdd(sniperModel, 0.058, 0.012, 0.34, 0, SC_Y + 0.046, SC_Z, GM.ink);
    gAdd(sniperModel, 0.012, 0.09, 0.34, -0.036, SC_Y, SC_Z, GM.ink);
    gAdd(sniperModel, 0.012, 0.09, 0.34, 0.036, SC_Y, SC_Z, GM.ink);
    gAdd(sniperModel, 0.104, 0.012, 0.075, 0, SC_Y - 0.05, SC_Z - 0.19, GM.graphite);
    gAdd(sniperModel, 0.104, 0.012, 0.075, 0, SC_Y + 0.05, SC_Z - 0.19, GM.graphite);
    gAdd(sniperModel, 0.012, 0.10, 0.075, -0.05, SC_Y, SC_Z - 0.19, GM.graphite);
    gAdd(sniperModel, 0.012, 0.10, 0.075, 0.05, SC_Y, SC_Z - 0.19, GM.graphite);
    gAdd(sniperModel, 0.088, 0.012, 0.07, 0, SC_Y - 0.047, SC_Z + 0.17, GM.ink);
    gAdd(sniperModel, 0.088, 0.012, 0.07, 0, SC_Y + 0.047, SC_Z + 0.17, GM.ink);
    gAdd(sniperModel, 0.012, 0.094, 0.07, -0.042, SC_Y, SC_Z + 0.17, GM.ink);
    gAdd(sniperModel, 0.012, 0.094, 0.07, 0.042, SC_Y, SC_Z + 0.17, GM.ink);
    gAdd(sniperModel, 0.045, 0.05, 0.045, 0, SC_Y - 0.07, SC_Z - 0.10, GM.graphite);
    gAdd(sniperModel, 0.045, 0.05, 0.045, 0, SC_Y - 0.07, SC_Z + 0.10, GM.graphite);
    gAdd(sniperModel, 0.09, 0.09, 0.004, 0, SC_Y, SC_Z - 0.20, GM.glass);
    gAdd(sniperModel, 0.07, 0.07, 0.004, 0, SC_Y, SC_Z + 0.19, GM.glass);
    gAdd(sniperModel, 0.028, 0.03, 0.06, 0, SC_Y + 0.075, SC_Z + 0.02, GM.graphite);
    gAdd(sniperModel, 0.035, 0.03, 0.03, 0.055, SC_Y, SC_Z + 0.02, GM.graphite);
    gAdd(sniperModel, 0.035, 0.03, 0.03, -0.055, SC_Y, SC_Z + 0.02, GM.graphite);
  }

  // Muzzle flash sprite and an anchor used for world-space tracer origins.
  const flashTex = createFlashTexture();
  const flashMat = new THREE.SpriteMaterial({
    map: flashTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
  const flashSprite = new THREE.Sprite(flashMat);
  flashSprite.position.set(0, 0.018, -0.98);
  flashSprite.scale.setScalar(0.01);
  flashSprite.visible = false;
  gunRoot.add(flashSprite);
  const muzzleAnchor = new THREE.Object3D();
  muzzleAnchor.position.set(0, 0.018, -0.94);
  gunRoot.add(muzzleAnchor);

  // =========================================================================
  // ENGINE STATE
  // =========================================================================
  let mode = 'menu';
  let menuTime = 0.6;
  let width = 1;
  let height = 1;
  let dpr = 1;
  let gunVisible = false;
  let sniperActive = false;
  let bobTime = 0;
  let bobAmount = 0;
  let swayX = 0;
  let swayY = 0;
  let recoil = 0;
  let flashTimer = 0;
  let flashLife = 0;
  let flashBase = 0.42;
  let slideTarget = 0;
  let slideShown = 0;
  let adsTarget = 0;
  let adsShown = 0;
  let reloadTarget = 0;
  let reloadShown = 0;
  let elapsedArena = 0;
  const camSpaceMuzzle = new THREE.Vector3();

  function resize() {
    width = Math.max(1, canvas.clientWidth || window.innerWidth);
    height = Math.max(1, canvas.clientHeight || window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    viewCamera.aspect = width / height;
    viewCamera.updateProjectionMatrix();
  }

  function setMode(next) {
    mode = next;
    camera.fov = mode === 'menu' ? 46 : 78;
    camera.updateProjectionMatrix();
    if (mode === 'menu') {
      gunVisible = false;
    }
  }

  function updateMenuCamera(dt) {
    menuTime += dt;
    const a = 0.72 + menuTime * 0.028;
    const r = 47 + Math.sin(menuTime * 0.09) * 2.2;
    camera.position.set(Math.sin(a) * r, 22.5 + Math.sin(menuTime * 0.13) * 1.6, Math.cos(a) * r);
    camera.lookAt(-2.5, 3.6, 0);
    camera.rotation.z = -0.02;
    camera.updateMatrixWorld();
  }

  function updateArena(dt) {
    elapsedArena += dt;
    if (towerCrystal) {
      towerCrystal.rotation.y += dt * 0.3;
      towerCrystal.position.y = 6.2 + 1.9 + Math.sin(elapsedArena * 0.8) * 0.14;
    }
    if (towerSpire) towerSpire.rotation.y -= dt * 0.35;
    for (const orbit of glowRings) {
      const ring = orbit.userData.ring;
      const t = elapsedArena * orbit.userData.speed + ring.userData.phase;
      ring.rotation.z = t * 0.6;
      ring.rotation.x = Math.PI / 2 + Math.sin(t) * 0.16;
      ring.rotation.y = Math.cos(t * 0.7) * 0.12;
    }
    if (dust) {
      dust.rotation.y += dt * 0.006;
      dust.position.y = Math.sin(elapsedArena * 0.12) * 0.25;
    }
    stars.material.opacity = 0.72 + Math.sin(elapsedArena * 0.4) * 0.06;
    sunHalo.material.opacity = 0.9 + Math.sin(elapsedArena * 0.5) * 0.05;
    warmBounce.intensity = 60 + Math.sin(elapsedArena * 1.6) * 8;
  }

  function updateEffects(dt) {
    for (let i = tracers.length - 1; i >= 0; i--) {
      const tr = tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        fxGroup.remove(tr.mesh);
        tr.mat.dispose();
        tracers.splice(i, 1);
      } else {
        const k = tr.life / tr.maxLife;
        tr.mat.opacity = 0.92 * k;
        const w = tr.width * (0.45 + k * 0.55);
        tr.mesh.scale.x = w;
        tr.mesh.scale.z = w;
      }
    }
    for (let i = impacts.length - 1; i >= 0; i--) {
      const fx = impacts[i];
      fx.life += dt;
      const k = fx.life / fx.maxLife;
      if (fx.life >= fx.maxLife) {
        fxGroup.remove(fx.flash);
        fx.flashMat.dispose();
        for (const s of fx.shards) {
          fxGroup.remove(s.sp);
          s.mat.dispose();
        }
        impacts.splice(i, 1);
        continue;
      }
      fx.flashMat.opacity = Math.max(0, 1 - k) ** 1.5;
      fx.flash.scale.setScalar(fx.baseScale * (0.7 + k * (fx.big ? 1.8 : 1.5)));
      for (const s of fx.shards) {
        s.life += dt;
        s.v.y -= (fx.big ? 10 : 7) * dt;
        s.v.multiplyScalar(Math.exp(-2.4 * dt));
        s.sp.position.addScaledVector(s.v, dt);
        s.mat.opacity = Math.max(0, 1 - s.life / s.maxLife);
      }
    }
  }

  function onLocalShot(kickMul = 1, flashMul = 1) {
    recoil = Math.min(3.3, recoil + kickMul);
    flashBase = 0.4 * flashMul;
    flashTimer = 0.055;
    flashLife = 0.055;
    flashSprite.visible = true;
    flashMat.rotation = Math.random() * Math.PI * 2;
    flashMat.opacity = 1;
  }

  /**
   * anim: { visible, speedFactor, mouseDX, mouseDY, reload (0..1 or 0), dt }
   */
  function updateView(dt, anim) {
    gunVisible = !!anim.visible;
    const speed = anim.speedFactor || 0;
    bobAmount += (Math.min(1, speed) - bobAmount) * Math.min(1, dt * 9);
    bobTime += dt * (5.2 + speed * 6.2);
    const targetSwayX = Math.max(-0.03, Math.min(0.03, -(anim.mouseDX || 0) * 0.0014));
    const targetSwayY = Math.max(-0.025, Math.min(0.025, (anim.mouseDY || 0) * 0.0012));
    swayX += (targetSwayX - swayX) * Math.min(1, dt * 14);
    swayY += (targetSwayY - swayY) * Math.min(1, dt * 14);
    // Make sure sway settles back even if the mouse stops abruptly.
    swayX *= Math.exp(-4.5 * dt);
    swayY *= Math.exp(-4.5 * dt);
    reloadTarget = anim.reload || 0;
    reloadShown += (reloadTarget - reloadShown) * Math.min(1, dt * 13);
    const rd = Math.sin(Math.PI * Math.min(1, Math.max(0, reloadShown)));
    slideTarget = anim.slide || 0;
    slideShown += (slideTarget - slideShown) * Math.min(1, dt * 11);
    adsTarget = anim.ads || 0;
    adsShown += (adsTarget - adsShown) * Math.min(1, dt * 12 * Math.max(0.25, Number(anim.adsSpeed) || 1));
    const adsEase = adsShown * adsShown * (3 - 2 * adsShown);
    // At full sniper ADS the 6x scope overlay takes over the view; hide the 3D
    // viewmodel so the large scope body cannot obstruct the zoomed battlefield.
    gunVisible = !!anim.visible && !(sniperActive && adsShown > 0.68);
    recoil *= Math.exp(-13 * dt);
    if (recoil < 0.001) recoil = 0;

    const bobX = Math.sin(bobTime) * 0.011 * bobAmount;
    const bobY = Math.abs(Math.cos(bobTime)) * 0.008 * bobAmount;
    const idle = Math.sin(elapsedArena * 1.25) * 0.0035 + Math.sin(elapsedArena * 0.7) * 0.002;
    const bobRoll = Math.sin(bobTime) * 0.012 * bobAmount;

    // Reduce breathing/sway while aiming so the optic settles on the target.
    const steady = 1 - adsEase * 0.82;
    const hipX = GUN_BASE_POS.x + (bobX + swayX + slideShown * 0.025) * steady + rd * 0.06;
    const hipY = GUN_BASE_POS.y + (bobY + idle + swayY) * steady - rd * 0.18 + recoil * 0.012 - slideShown * 0.07;
    const hipZ = GUN_BASE_POS.z + recoil * 0.045 + rd * 0.035 - slideShown * 0.025;
    // ADS pose: centre the holographic lens on screen with the reticle dead ahead.
    const adsX = 0.0 + swayX * 0.15 + recoil * 0.004;
    const adsY = -0.176 + swayY * 0.12 + recoil * 0.006;
    const adsZ = -0.98 + recoil * 0.035 + rd * 0.035;
    gunRoot.position.set(
      hipX + (adsX - hipX) * adsEase,
      hipY + (adsY - hipY) * adsEase,
      hipZ + (adsZ - hipZ) * adsEase,
    );
    const hipRX = GUN_BASE_ROT_X + rd * 0.34 + recoil * 0.055 - slideShown * 0.11 - swayY * 1.8;
    const hipRY = GUN_BASE_ROT_Y + rd * 0.2 + swayX * 2.2;
    const hipRZ = GUN_BASE_ROT_Z + rd * 0.55 + slideShown * 0.2 + bobRoll + swayX * 1.2;
    gunRoot.rotation.set(
      hipRX + (0.02 + recoil * 0.04 - hipRX) * adsEase,
      hipRY + (0 - hipRY) * adsEase,
      hipRZ + (0 - hipRZ) * adsEase,
    );
    // LR-8 bolt cycle: lift the handle, pull it back, then push it home. The
    // progress value is 0 at the shot and 1 when the next round is ready.
    const boltCycle = Math.max(0, Math.min(1, Number(anim.bolt) || 0));
    if (sniperActive && sniperBolt && sniperKnob) {
      const lift = Math.sin(Math.PI * boltCycle) * 0.05;
      const pull = Math.sin(Math.PI * Math.max(0, Math.min(1, (boltCycle - 0.12) / 0.7)));
      sniperBolt.position.set(0.11, 0.035 + lift, 0.15 + pull * 0.09);
      sniperKnob.position.set(0.19, 0.035 + lift, 0.15 + pull * 0.09);
    } else if (sniperBolt && sniperKnob) {
      sniperBolt.position.set(0.11, 0.035, 0.15);
      sniperKnob.position.set(0.19, 0.035, 0.15);
    }
    // The magazine slides out and back while reloading.
    mag.position.y = MAG_BASE_Y - rd * 0.26;
    mag.position.z = -0.07 + rd * 0.05;
    mag.rotation.x = -rd * 0.45;

    if (flashTimer > 0) {
      flashTimer -= dt;
      if (flashTimer <= 0) {
        flashSprite.visible = false;
        flashMat.opacity = 0;
      } else {
        const k = flashTimer / flashLife;
        flashMat.opacity = Math.min(1, k * 1.5);
        const s = flashBase * (0.82 + Math.random() * 0.46);
        flashSprite.scale.setScalar(s);
      }
    }
  }

  function getMuzzleWorld(out = new THREE.Vector3()) {
    // viewScene coordinates are already camera-space (viewCamera sits at 0,0,0
    // with identity rotation), so transfer the muzzle point into world space.
    viewScene.updateMatrixWorld(true);
    muzzleAnchor.getWorldPosition(camSpaceMuzzle);
    camera.updateMatrixWorld();
    return out.copy(camSpaceMuzzle).applyMatrix4(camera.matrixWorld);
  }

  function setWeaponStyle(color) {
    try {
      GM.coral.color.set(color);
      GM.coralDim.color.set(color).multiplyScalar(0.62);
      gunWarm.color.set(color);
    } catch {
      /* ignore invalid colour strings */
    }
  }

  /**
   * Switches the first-person model. Slot 2 (LR-8) shows the long sniper rifle
   * with the 6x scope; the other slots keep the compact rifle model. The muzzle
   * flash / tracer origin moves to the end of the longer barrel.
   */
  function setWeaponModel(slotIndex) {
    const index = Number.isFinite(Number(slotIndex)) ? Number(slotIndex) : 0;
    const sniper = index === 2;
    sniperActive = sniper;
    rifleModel.visible = !sniper;
    sniperModel.visible = sniper;
    if (sniper) {
      flashSprite.position.set(0, 0.02, -1.45);
      muzzleAnchor.position.set(0, 0.02, -1.41);
    } else {
      flashSprite.position.set(0, 0.018, -0.98);
      muzzleAnchor.position.set(0, 0.018, -0.94);
    }
  }

  const _visionForward = new THREE.Vector3();
  const _visionRight = new THREE.Vector3();
  const _visionUp = new THREE.Vector3();
  const _visionDelta = new THREE.Vector3();

  function refreshVisionBasis() {
    camera.updateMatrixWorld();
    _visionForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    _visionRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _visionUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  }

  /** Sphere vs. vision-pyramid test in camera space. */
  function coneTestPoint(px, py, pz, radius) {
    _visionDelta.set(px - camera.position.x, py - camera.position.y, pz - camera.position.z);
    const x = _visionDelta.dot(_visionRight);
    const y = _visionDelta.dot(_visionUp);
    const z = _visionDelta.dot(_visionForward);
    const r = radius + 0.001;
    if (z + r <= 0) return false;
    return x * visionCosH - z * visionSinH <= r
      && -x * visionCosH - z * visionSinH <= r
      && y * visionCosV - z * visionSinV <= r
      && -y * visionCosV - z * visionSinV <= r;
  }

  /**
   * Used by the remote-player renderer: true when the given bounding sphere is
   * inside (or intersects) the current vision cone. Data updates continue even
   * when this returns false and the avatar/nameplate is hidden.
   */
  function isInVisionCone(px, py, pz, radius = 0.5) {
    if (mode !== 'combat') return true;
    refreshVisionBasis();
    return coneTestPoint(px, py, pz, radius);
  }

  function applyVisionCone() {
    refreshVisionBasis();
    scene.updateMatrixWorld();
    let culled = 0;
    for (const item of visionCullables) {
      const e = item.mesh.matrixWorld.elements;
      const visible = item.baseVisible && coneTestPoint(e[12], e[13], e[14], item.radius);
      item.mesh.visible = visible;
      if (!visible) culled++;
    }
    visionCullCount = culled;
  }

  function restoreVisionVisibility() {
    for (const item of visionCullables) {
      if (item.mesh.visible !== item.baseVisible) item.mesh.visible = item.baseVisible;
    }
    visionCullCount = 0;
  }

  let renderEnabled = true;

  function render() {
    if (!renderEnabled) return;
    // Sky & celestial objects are pinned to the camera so they feel infinitely far.
    sky.position.copy(camera.position);
    celestial.position.set(camera.position.x, 0, camera.position.z);
    // Combat: cull static meshes outside the visibility cone. No full-screen
    // dark overlay is drawn; inside the cone the scene renders at normal
    // brightness, and the first-person gun pass is unchanged.
    if (mode === 'combat') applyVisionCone();
    else restoreVisionVisibility();
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    if (mode === 'combat' && gunVisible) {
      renderer.clearDepth();
      renderer.render(viewScene, viewCamera);
    }
  }

  function dispose() {
    for (const tr of tracers) tr.mat.dispose();
    for (const fx of impacts) {
      fx.flashMat.dispose();
      for (const s of fx.shards) s.mat.dispose();
    }
    renderer.dispose();
  }

  resize();
  setMode('menu');
  updateMenuCamera(0);
  setWeaponModel(0);

  return {
    renderer,
    scene,
    camera,
    viewScene,
    viewCamera,
    gunRoot,
    resize,
    setMode,
    getMode: () => mode,
    setMap,
    getMapId: () => activeMap.id,
    getMap: () => activeMap,
    updateMenuCamera,
    updateArena,
    updateEffects,
    updateView,
    onLocalShot,
    spawnTracer,
    spawnImpact,
    getMuzzleWorld,
    setWeaponStyle,
    setWeaponModel,
    isInVisionCone,
    getVisionConeInfo: () => ({
      horizontalHalfAngle: VISION_CONE.horizontalHalfAngle,
      verticalHalfAngle: VISION_CONE.verticalHalfAngle,
      total: visionCullables.length,
      culled: visionCullCount,
    }),
    render,
    setRenderingEnabled: (enabled) => {
      renderEnabled = !!enabled;
      return renderEnabled;
    },
    dispose,
    setVisible: (v) => {
      gunVisible = v;
    },
  };
}
