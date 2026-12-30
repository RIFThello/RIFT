import * as THREE from '/vendor/three.module.min.js';
import { PLAYER } from '/shared/defs.js';

const HIP_Y = 0.82;
const smooth = (t) => t * t * (3 - 2 * t);

function mat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0.12,
    ...opts,
  });
}

/**
 * A stylised low-poly combatant assembled from primitives. Built facing -Z so
 * the root's Y rotation can be set directly from the network yaw.
 */
export class Avatar {
  constructor(scene, palette) {
    this.scene = scene;
    this.palette = palette;
    this.root = new THREE.Group();
    this.root.rotation.order = 'YXZ';
    this.rig = new THREE.Group();
    this.root.add(this.rig);
    this.leanSmooth = 0;
    scene.add(this.root);

    const accent = palette?.body || '#ff6b4a';
    const soft = palette?.soft || '#ffb199';
    this.materials = {
      jacket: mat(accent, { roughness: 0.58, metalness: 0.14, emissive: accent, emissiveIntensity: 0 }),
      soft: mat(soft, { roughness: 0.45, metalness: 0.2, emissive: soft, emissiveIntensity: 0.25 }),
      ink: mat('#0e1422', { roughness: 0.62, metalness: 0.36 }),
      slate: mat('#1b2437', { roughness: 0.68, metalness: 0.32 }),
      steel: mat('#39445a', { roughness: 0.42, metalness: 0.65 }),
      shell: mat('#ede2d1', { roughness: 0.5, metalness: 0.16, emissive: '#ffffff', emissiveIntensity: 0 }),
      visor: mat('#0a0d16', { roughness: 0.2, metalness: 0.7, emissive: soft, emissiveIntensity: 0.75 }),
      glow: new THREE.MeshBasicMaterial({ color: soft }),
      lamp: new THREE.MeshBasicMaterial({ color: accent }),
    };

    const addBox = (parent, w, h, d, x, y, z, material, rx = 0, ry = 0, rz = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, rz);
      parent.add(mesh);
      return mesh;
    };

    // ----- Legs -----
    this.legL = new THREE.Group();
    this.legR = new THREE.Group();
    this.legL.position.set(-0.17, HIP_Y, 0);
    this.legR.position.set(0.17, HIP_Y, 0);
    this.rig.add(this.legL, this.legR);

    for (const [leg, side] of [
      [this.legL, -1],
      [this.legR, 1],
    ]) {
      addBox(leg, 0.235, 0.66, 0.27, 0, -0.34, 0, this.materials.slate);
      // Thigh armour plate.
      addBox(leg, 0.2, 0.2, 0.08, 0, -0.22, -0.15, this.materials.ink);
      // Knee pad.
      addBox(leg, 0.23, 0.15, 0.12, 0, -0.53, -0.1, this.materials.ink);
      // Boot.
      addBox(leg, 0.25, 0.18, 0.39, 0, -0.72, -0.045, this.materials.ink);
      addBox(leg, 0.255, 0.055, 0.4, 0, -0.785, -0.045, this.materials.soft);
      // Outer accent strip.
      addBox(leg, 0.02, 0.28, 0.13, side * 0.125, -0.33, 0.01, this.materials.jacket);
    }

    // ----- Torso -----
    this.torso = new THREE.Group();
    this.rig.add(this.torso);
    addBox(this.torso, 0.64, 0.64, 0.36, 0, 1.08, 0, this.materials.jacket);
    addBox(this.torso, 0.58, 0.11, 0.39, 0, 0.79, 0, this.materials.ink);
    // Chest rig.
    addBox(this.torso, 0.43, 0.39, 0.08, 0, 1.075, -0.2, this.materials.ink);
    addBox(this.torso, 0.3, 0.09, 0.035, 0, 1.19, -0.247, this.materials.ink);
    addBox(this.torso, 0.16, 0.035, 0.04, 0, 1.23, -0.25, this.materials.glow);
    addBox(this.torso, 0.14, 0.14, 0.045, -0.125, 1.035, -0.248, this.materials.steel);
    addBox(this.torso, 0.14, 0.14, 0.045, 0.125, 1.035, -0.248, this.materials.steel);
    // Backpack.
    addBox(this.torso, 0.42, 0.45, 0.2, 0, 1.13, 0.27, this.materials.ink);
    addBox(this.torso, 0.22, 0.045, 0.03, 0, 1.23, 0.38, this.materials.glow);
    addBox(this.torso, 0.075, 0.24, 0.06, -0.15, 1.1, 0.39, this.materials.slate);
    addBox(this.torso, 0.075, 0.24, 0.06, 0.15, 1.1, 0.39, this.materials.slate);
    // Shoulders.
    addBox(this.torso, 0.22, 0.14, 0.32, -0.4, 1.32, 0, this.materials.ink);
    addBox(this.torso, 0.22, 0.14, 0.32, 0.4, 1.32, 0, this.materials.ink);
    addBox(this.torso, 0.23, 0.035, 0.24, -0.4, 1.4, 0, this.materials.soft);
    addBox(this.torso, 0.23, 0.035, 0.24, 0.4, 1.4, 0, this.materials.soft);

    // ----- Head & helmet -----
    this.head = new THREE.Group();
    this.head.position.set(0, 1.6, 0);
    this.rig.add(this.head);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.13, 0.16, 10), this.materials.ink);
    neck.position.y = -0.16;
    this.head.add(neck);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 11), this.materials.shell);
    helmet.scale.set(1, 1.02, 1.05);
    this.head.add(helmet);
    // Jaw guard / lower helmet.
    addBox(this.head, 0.32, 0.13, 0.26, 0, -0.13, -0.1, this.materials.ink);
    // Visor.
    addBox(this.head, 0.34, 0.115, 0.1, 0, 0.005, -0.195, this.materials.visor);
    addBox(this.head, 0.23, 0.028, 0.02, 0, 0.008, -0.249, this.materials.glow);
    // Ear modules and crest.
    addBox(this.head, 0.075, 0.15, 0.16, -0.238, 0, 0.01, this.materials.ink);
    addBox(this.head, 0.075, 0.15, 0.16, 0.238, 0, 0.01, this.materials.ink);
    addBox(this.head, 0.045, 0.14, 0.28, 0, 0.2, 0.02, this.materials.jacket);
    addBox(this.head, 0.025, 0.06, 0.22, 0.215, 0.13, 0.02, this.materials.ink);

    // ----- Arms and rifle -----
    // Directly posed boxes read cleanly as compact, trooper-style arms.
    addBox(this.torso, 0.155, 0.56, 0.17, 0.345, 1.075, -0.23, this.materials.slate, 1.02, 0, 0.26);
    addBox(this.torso, 0.15, 0.56, 0.17, -0.325, 1.085, -0.25, this.materials.slate, 1.06, 0, -0.34);
    addBox(this.torso, 0.14, 0.14, 0.17, 0.18, 1.0, -0.43, this.materials.ink);
    addBox(this.torso, 0.14, 0.13, 0.17, -0.035, 1.04, -0.5, this.materials.ink);
    addBox(this.torso, 0.16, 0.06, 0.17, 0.18, 1.07, -0.43, this.materials.soft);
    addBox(this.torso, 0.16, 0.055, 0.17, -0.035, 1.105, -0.5, this.materials.soft);

    this.gun = new THREE.Group();
    this.gun.position.set(0.075, 1.06, -0.43);
    this.torso.add(this.gun);
    // Compact rifle (VK-7 / C-9 / KV-12) in its own group so the LR-8 sniper
    // can be swapped in based on the weapon index sent in snapshots.
    this.rifle = new THREE.Group();
    this.gun.add(this.rifle);
    addBox(this.rifle, 0.105, 0.135, 0.52, 0, 0, 0, this.materials.ink);
    addBox(this.rifle, 0.105, 0.105, 0.27, 0, 0.0, -0.31, this.materials.jacket);
    addBox(this.rifle, 0.085, 0.075, 0.28, 0, 0.085, -0.06, this.materials.shell);
    addBox(this.rifle, 0.075, 0.115, 0.24, 0, -0.005, 0.33, this.materials.slate);
    addBox(this.rifle, 0.085, 0.145, 0.045, 0, -0.005, 0.46, this.materials.soft);
    addBox(this.rifle, 0.075, 0.2, 0.105, 0, -0.145, -0.02, this.materials.slate, -0.2, 0, 0);
    addBox(this.rifle, 0.055, 0.08, 0.075, 0, 0.14, -0.06, this.materials.ink);
    addBox(this.rifle, 0.045, 0.035, 0.015, 0, 0.15, -0.1, this.materials.glow);
    addBox(this.rifle, 0.012, 0.025, 0.3, 0.057, 0.045, -0.14, this.materials.glow);
    addBox(this.rifle, 0.012, 0.025, 0.3, -0.057, 0.045, -0.14, this.materials.glow);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 8), this.materials.steel);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.01, -0.59);
    this.rifle.add(barrel);
    const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.042, 0.09, 8), this.materials.ink);
    muzzle.rotation.x = Math.PI / 2;
    muzzle.position.set(0, 0.01, -0.76);
    this.rifle.add(muzzle);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.043, 0.011, 6, 14), this.materials.lamp);
    ring.position.set(0, 0.01, -0.79);
    this.rifle.add(ring);

    // Long sniper rifle for the LR-8: longer barrel, heavy stock and big scope.
    this.sniper = new THREE.Group();
    this.sniper.visible = false;
    this.gun.add(this.sniper);
    addBox(this.sniper, 0.085, 0.105, 0.62, 0, 0, 0.02, this.materials.ink);
    addBox(this.sniper, 0.08, 0.07, 0.34, 0, 0.05, -0.3, this.materials.shell);
    addBox(this.sniper, 0.09, 0.075, 0.28, 0, -0.01, -0.5, this.materials.jacket);
    addBox(this.sniper, 0.08, 0.115, 0.34, 0, -0.01, 0.44, this.materials.slate);
    addBox(this.sniper, 0.09, 0.15, 0.045, 0, -0.02, 0.63, this.materials.soft);
    addBox(this.sniper, 0.06, 0.16, 0.09, 0, -0.12, 0.16, this.materials.slate, 0.2, 0, 0);
    addBox(this.sniper, 0.07, 0.1, 0.12, 0, -0.1, -0.05, this.materials.ink, -0.15, 0, 0);
    addBox(this.sniper, 0.075, 0.025, 0.115, 0, -0.155, -0.04, this.materials.glow, -0.15, 0, 0);
    const longBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.017, 0.72, 8), this.materials.steel);
    longBarrel.rotation.x = Math.PI / 2;
    longBarrel.position.set(0, 0.01, -0.91);
    this.sniper.add(longBarrel);
    const longMuzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.032, 0.09, 8), this.materials.ink);
    longMuzzle.rotation.x = Math.PI / 2;
    longMuzzle.position.set(0, 0.01, -1.27);
    this.sniper.add(longMuzzle);
    // Big scope tube and bells above the receiver.
    addBox(this.sniper, 0.048, 0.048, 0.36, 0, 0.14, -0.03, this.materials.steel);
    addBox(this.sniper, 0.072, 0.072, 0.055, 0, 0.14, -0.22, this.materials.ink);
    addBox(this.sniper, 0.062, 0.062, 0.05, 0, 0.14, 0.16, this.materials.ink);
    addBox(this.sniper, 0.036, 0.04, 0.03, 0, 0.096, -0.12, this.materials.slate);
    addBox(this.sniper, 0.036, 0.04, 0.03, 0, 0.096, 0.07, this.materials.slate);
    addBox(this.sniper, 0.03, 0.022, 0.014, 0, 0.14, -0.252, this.materials.glow);
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.13, 6), this.materials.steel);
    bolt.rotation.z = Math.PI / 2;
    bolt.position.set(0.08, 0.025, 0.15);
    this.sniper.add(bolt);
    const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.018, 6, 5), this.materials.ink);
    boltKnob.position.set(0.145, 0.025, 0.15);
    this.sniper.add(boltKnob);

    // Shadow flags.
    this.root.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = false;
      }
    });

    // Runtime animation state.
    this.walkPhase = Math.random() * Math.PI * 2;
    this.flashTime = 0;
    this.deathTime = 0;
    this.wasAlive = true;
    this.prevHp = 100;
    this.prevShield = 75;
    this.crouchSmooth = 0;
    this.slideSmooth = 0;
    this.spawnTime = 1;
    this.speedSmooth = 0;
    this.lastX = 0;
    this.lastZ = 0;
    this.gunPitch = 0;
    this.visibleDeadFor = 0;
    this.weaponIndex = 0;
  }

  /**
   * state: {x,y,z,yaw,pitch,alive,hp}; dt in seconds.
   * Returns true while the death collapse is still visible.
   */
  update(state, dt) {
    const alive = !!state.alive;
    if (alive) {
      if (!this.wasAlive) {
        // Respawn reset.
        this.rig.rotation.x = 0;
        this.rig.rotation.z = 0;
        this.rig.position.x = 0;
        this.rig.position.z = 0;
        this.leanSmooth = 0;
        this.deathTime = 0;
        this.spawnTime = 0;
        this.visibleDeadFor = 0;
        this.flashTime = 0;
      }
      this.wasAlive = true;
      this.root.visible = true;
      this.root.position.set(state.x, state.y, state.z);
      this.root.rotation.y = state.yaw;
      this.root.rotation.x = 0;
      this.leanSmooth += ((Number(state.ln) || 0) - this.leanSmooth) * Math.min(1, dt * 16);
      this.rig.position.x = this.leanSmooth * PLAYER.leanOffset;
      this.rig.rotation.z = -this.leanSmooth * 0.18;
      this.spawnTime = Math.min(1, this.spawnTime + dt * 4.5);
      const s = 0.9 + 0.1 * smooth(this.spawnTime);
      this.rig.scale.setScalar(s);
      this.crouchSmooth += ((state.c || state.sl ? 1 : 0) - this.crouchSmooth) * Math.min(1, dt * 14);
      this.slideSmooth += ((state.sl ? 1 : 0) - this.slideSmooth) * Math.min(1, dt * 12);

      // Detect damage for hit flash.
      if (state.hp < this.prevHp - 0.5 || (state.sh !== undefined && state.sh < this.prevShield - 0.5)) this.flashTime = 0.14;
      this.prevHp = state.hp;
      this.prevShield = state.sh ?? 0;
      this.flashTime = Math.max(0, this.flashTime - dt);
      const flash = this.flashTime > 0 ? (this.flashTime / 0.14) * 1.5 : 0;
      this.materials.jacket.emissiveIntensity = flash;
      this.materials.shell.emissiveIntensity = flash * 0.8;

      // Estimate ground speed from consecutive interpolation samples.
      const instSpeed = dt > 1e-4 ? Math.hypot(state.x - this.lastX, state.z - this.lastZ) / dt : 0;
      this.lastX = state.x;
      this.lastZ = state.z;
      const speedFactor = Math.min(1, instSpeed / 5.5);
      this.speedSmooth += (speedFactor - this.speedSmooth) * Math.min(1, dt * 12);
      const moving = this.speedSmooth > 0.04;
      this.walkPhase += dt * (4.5 + this.speedSmooth * 6.5);
      const swing = moving ? Math.sin(this.walkPhase) * 0.62 * this.speedSmooth * (1 - this.slideSmooth * 0.85) : 0;
      this.legL.rotation.x = swing + this.slideSmooth * 0.9;
      this.legR.rotation.x = -swing + this.slideSmooth * 0.42;
      const bob = moving ? Math.abs(Math.sin(this.walkPhase)) * 0.045 * this.speedSmooth : Math.sin(this.walkPhase * 0.35) * 0.008;
      this.rig.position.y = bob - this.crouchSmooth * 0.48;
      this.rig.position.z = this.slideSmooth * 0.1;
      this.rig.rotation.x = this.slideSmooth * 0.25;
      this.torso.rotation.x = (moving ? 0.055 : 0) * this.speedSmooth - this.slideSmooth * 0.1;
      this.torso.rotation.z = Math.sin(this.walkPhase) * 0.025 * this.speedSmooth;
      this.head.rotation.x = -state.pitch * 0.45;
      this.gunPitch += (state.pitch - this.gunPitch) * Math.min(1, dt * 16);
      this.gun.rotation.x = this.gunPitch;
      const weaponIndex = Number.isFinite(Number(state.w)) ? Number(state.w) : 0;
      if (weaponIndex !== this.weaponIndex) {
        this.weaponIndex = weaponIndex;
        const sniper = weaponIndex === 2;
        this.rifle.visible = !sniper;
        this.sniper.visible = sniper;
      }
      return true;
    }

    // Dead: collapse backward/sideways, then disappear until respawn.
    if (this.wasAlive) {
      this.wasAlive = false;
      this.deathTime = 0;
      this.root.visible = true;
    }
    this.prevHp = 0;
    this.prevShield = 0;
    this.flashTime = 0;
    this.materials.jacket.emissiveIntensity = 0;
    this.materials.shell.emissiveIntensity = 0;
    this.deathTime += dt;
    const t = Math.min(1, this.deathTime / 0.34);
    const e = 1 - Math.pow(1 - t, 3);
    this.rig.rotation.x = -e * (Math.PI / 2 - 0.06);
    this.rig.position.y = Math.sin(e * Math.PI) * 0.16;
    this.rig.position.z = e * 0.35;
    this.legL.rotation.x = Math.sin(e * Math.PI) * 0.4;
    this.legR.rotation.x = -Math.sin(e * Math.PI) * 0.25;
    this.visibleDeadFor += dt;
    if (this.visibleDeadFor > 2.6) this.root.visible = false;
    return this.visibleDeadFor <= 2.6;
  }

  dispose() {
    this.scene.remove(this.root);
    this.root.traverse((obj) => {
      if (obj.isMesh) obj.geometry?.dispose();
    });
    for (const m of Object.values(this.materials)) m.dispose?.();
  }
}
