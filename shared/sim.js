// Deterministic movement, collision and hitscan helpers shared by client and
// server. Nothing in this module touches the DOM or Node APIs.

import { ARENA, WORLD, PLAYER, clamp } from './defs.js';

export function forwardVector(yaw, pitch = 0, out = {}) {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
}

export function stepPlayer(p, cmd, dt, map = ARENA) {
  // Human input commands carry the current view angles. Bots update their own
  // yaw/pitch directly and omit cmd.pitch, so only apply what was provided.
  if (cmd.yaw !== undefined) p.yaw = cmd.yaw;
  if (cmd.pitch !== undefined) p.pitch = clamp(cmd.pitch, -1.45, 1.45);

  // Movement-tech state. Defaults keep legacy callers (and tests) working.
  if (p.crouch === undefined) p.crouch = false;
  if (p.ads === undefined) p.ads = false;
  if (p.sliding === undefined) p.sliding = false;
  if (p.slideTimer === undefined) p.slideTimer = 0;
  if (p.slideCooldown === undefined) p.slideCooldown = 0;
  if (p.slideDirX === undefined) { p.slideDirX = 0; p.slideDirZ = 0; }
  if (p.wallTouch === undefined) { p.wallTouch = false; p.wallNx = 0; p.wallNz = 0; }
  if (p.wallJumpCooldown === undefined) p.wallJumpCooldown = 0;
  if (p.lean === undefined) p.lean = 0;
  p.slideCooldown = Math.max(0, p.slideCooldown - dt);
  p.wallJumpCooldown = Math.max(0, p.wallJumpCooldown - dt);

  // Q/E peek: side-step the head/hitbox within the collision radius. Sliding
  // keeps the body low and upright.
  const leanTarget = p.sliding ? 0 : clamp(Number(cmd.lean) || 0, -1, 1);
  const leanStep = PLAYER.leanSpeed * dt;
  p.lean += clamp(leanTarget - p.lean, -leanStep, leanStep);

  // Horizontal intent in world space.
  const sin = Math.sin(cmd.yaw);
  const cos = Math.cos(cmd.yaw);
  const forward = clamp(Number(cmd.forward) || 0, -1, 1);
  const strafe = clamp(Number(cmd.strafe) || 0, -1, 1);
  let wishX = -sin * forward + cos * strafe;
  let wishZ = -cos * forward - sin * strafe;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }

  const sprinting = !!cmd.sprint && forward > 0.1 && !cmd.ads;
  const wantCrouch = !!cmd.crouch;

  // --- Slide entry: crouch while moving fast on the ground. -----------------
  if (p.onGround && wantCrouch && !p.sliding && p.slideCooldown <= 0) {
    const curSpeed = Math.hypot(p.vx, p.vz);
    if (curSpeed >= PLAYER.slideMinEntrySpeed) {
      p.sliding = true;
      p.slideTimer = PLAYER.slideDuration;
      p.slideCooldown = PLAYER.slideCooldown;
      p.slideDirX = p.vx / curSpeed;
      p.slideDirZ = p.vz / curSpeed;
      p.vx = p.slideDirX * PLAYER.slideSpeedStart;
      p.vz = p.slideDirZ * PLAYER.slideSpeedStart;
    }
  }

  // --- Slide maintenance: decays, steers with A/D, ends on release/air. -----
  if (p.sliding) {
    if (!wantCrouch || !p.onGround) {
      p.sliding = false;
      p.slideTimer = 0;
    } else {
      p.slideTimer = Math.max(0, p.slideTimer - dt);
      if (strafe !== 0) {
        const angle = strafe * PLAYER.slideSteerRate * dt;
        const cs = Math.cos(angle);
        const sn = Math.sin(angle);
        const ndx = p.slideDirX * cs - p.slideDirZ * sn;
        const ndz = p.slideDirX * sn + p.slideDirZ * cs;
        p.slideDirX = ndx;
        p.slideDirZ = ndz;
      }
      const k = 1 - p.slideTimer / PLAYER.slideDuration;
      const speed = PLAYER.slideSpeedStart + (PLAYER.slideSpeedEnd - PLAYER.slideSpeedStart) * k;
      p.vx = p.slideDirX * speed;
      p.vz = p.slideDirZ * speed;
      if (p.slideTimer <= 0) p.sliding = false;
    }
  }
  // Crouched hitbox only while grounded; slide-jumping leaves the player upright.
  p.crouch = p.onGround && wantCrouch;
  // Aim-down-sights: available in the air and on foot, but a slide keeps the
  // weapon lowered until the slide ends.
  p.ads = !!cmd.ads && !p.sliding;

  // --- Jumps: slide-jump (keeps momentum), normal jump, or wall-jump. -------
  if (cmd.jump && p.onGround) {
    if (p.sliding) {
      p.sliding = false;
      p.slideTimer = 0;
      p.crouch = false;
      p.vy = PLAYER.jumpVelocity * 1.02;
    } else {
      p.crouch = false;
      p.vy = PLAYER.jumpVelocity;
    }
    p.onGround = false;
  } else if (cmd.jump && !p.onGround && p.wallTouch && p.wallJumpCooldown <= 0) {
    p.vx = p.vx * 0.3 + p.wallNx * PLAYER.wallJumpHorizontal;
    p.vz = p.vz * 0.3 + p.wallNz * PLAYER.wallJumpHorizontal;
    p.vy = PLAYER.wallJumpUp;
    p.wallJumpCooldown = PLAYER.wallJumpCooldown;
    p.wallTouch = false;
    p.wallNx = 0;
    p.wallNz = 0;
    p.crouch = false;
    p.sliding = false;
    p.slideTimer = 0;
  }

  // --- Horizontal velocity ---------------------------------------------------
  if (!p.sliding) {
    if (p.onGround) {
      let maxSpeed = p.crouch ? PLAYER.crouchSpeed : sprinting ? PLAYER.sprintSpeed : PLAYER.speed;
      if (p.ads) maxSpeed *= clamp(Number(cmd.adsSlow) || 1, 0.35, 1);
      const blend = Math.min(1, PLAYER.groundAccel * dt);
      p.vx += (wishX * maxSpeed - p.vx) * blend;
      p.vz += (wishZ * maxSpeed - p.vz) * blend;
      if (wishLen < 0.01) {
        // Extra ground friction so releasing the keys feels crisp.
        const damp = Math.exp(-9 * dt);
        p.vx *= damp;
        p.vz *= damp;
      }
    } else if (wishLen > 0.01) {
      // Air control only accelerates along the wish direction up to sprint
      // speed. Speed above that (from a slide-jump) is preserved, which lets
      // players carry momentum and air-strafe through corners.
      const along = p.vx * wishX + p.vz * wishZ;
      const cap = Math.max(PLAYER.sprintSpeed, PLAYER.speed);
      if (along < cap) {
        const add = Math.min(cap - along, PLAYER.airAccel * dt * 3.2);
        p.vx += wishX * add;
        p.vz += wishZ * add;
      }
    }
    if (!p.onGround) {
      const drag = Math.exp(-PLAYER.airDrag * dt);
      p.vx *= drag;
      p.vz *= drag;
      const speed = Math.hypot(p.vx, p.vz);
      if (speed > 13.5) {
        p.vx *= 13.5 / speed;
        p.vz *= 13.5 / speed;
      }
    }
  }

  // Gravity and ground.
  if (!p.onGround) {
    p.vy -= PLAYER.gravity * dt;
  }
  p.y += p.vy * dt;
  if (p.y <= 0) {
    p.y = 0;
    p.vy = 0;
    p.onGround = true;
  }

  moveWithCollisions(p, p.vx * dt, p.vz * dt, map);
  return p;
}

export function moveWithCollisions(p, dx, dz, map = ARENA) {
  const r = PLAYER.radius;
  const bound = WORLD.playableHalf;
  const boxes = map.boxes;
  p.wallTouch = false;
  p.wallNx = 0;
  p.wallNz = 0;

  // X axis first.
  let nx = clamp(p.x + dx, -bound, bound);
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (p.z > b.minZ - r && p.z < b.maxZ + r) {
      if (dx > 0 && p.x <= b.minX - r + 0.0001 && nx > b.minX - r) {
        nx = b.minX - r;
        p.vx = 0;
        if (!p.onGround) { p.wallTouch = true; p.wallNx = -1; p.wallNz = 0; }
      } else if (dx < 0 && p.x >= b.maxX + r - 0.0001 && nx < b.maxX + r) {
        nx = b.maxX + r;
        p.vx = 0;
        if (!p.onGround) { p.wallTouch = true; p.wallNx = 1; p.wallNz = 0; }
      }
    }
  }
  p.x = nx;

  // Then Z axis; using the resolved X allows smooth sliding along walls.
  let nz = clamp(p.z + dz, -bound, bound);
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (p.x > b.minX - r && p.x < b.maxX + r) {
      if (dz > 0 && p.z <= b.minZ - r + 0.0001 && nz > b.minZ - r) {
        nz = b.minZ - r;
        p.vz = 0;
        if (!p.onGround) { p.wallTouch = true; p.wallNx = 0; p.wallNz = -1; }
      } else if (dz < 0 && p.z >= b.maxZ + r - 0.0001 && nz < b.maxZ + r) {
        nz = b.maxZ + r;
        p.vz = 0;
        if (!p.onGround) { p.wallTouch = true; p.wallNx = 0; p.wallNz = 1; }
      }
    }
  }
  p.z = nz;

  if (nx === -bound || nx === bound) p.vx = 0;
  if (nz === -bound || nz === bound) p.vz = 0;
}

// Slab test. Returns entry distance in [0, maxDist] or -1.
export function rayAabb(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ, maxDist) {
  let tmin = 0;
  let tmax = maxDist;
  let axis = -1;
  let sign = 0;

  for (let i = 0; i < 3; i++) {
    const o = i === 0 ? ox : i === 1 ? oy : oz;
    const d = i === 0 ? dx : i === 1 ? dy : dz;
    const lo = i === 0 ? minX : i === 1 ? minY : minZ;
    const hi = i === 0 ? maxX : i === 1 ? maxY : maxZ;
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return -1;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      axis = i;
      sign = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (axis === -1) return -1; // origin inside the box
  return { dist: tmin, axis, sign };
}

// Ray against the arena, the floor and the outer walls. Returns the closest hit.
export function raycastWorld(ox, oy, oz, dx, dy, dz, maxDist = WEAPON_RANGE, map = ARENA) {
  let best = maxDist;
  let hit = null;
  const boxes = map.boxes;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const r = rayAabb(ox, oy, oz, dx, dy, dz, b.minX, 0, b.minZ, b.maxX, b.h, b.maxZ, best);
    if (r && r.dist >= 0 && r.dist < best) {
      best = r.dist;
      hit = { dist: best, nx: r.axis === 0 ? -r.sign : 0, ny: r.axis === 1 ? -r.sign : 0, nz: r.axis === 2 ? -r.sign : 0, box: b };
    }
  }

  // Floor.
  if (dy < -1e-6) {
    const t = -oy / dy;
    if (t >= 0 && t < best) {
      best = t;
      hit = { dist: t, nx: 0, ny: 1, nz: 0, box: null };
    }
  }

  // Outer walls (inner faces at +-half).
  const wallHits = [];
  if (dx > 1e-6) wallHits.push([(WORLD.half - ox) / dx, -1, 0, 0]);
  if (dx < -1e-6) wallHits.push([(-WORLD.half - ox) / dx, 1, 0, 0]);
  if (dz > 1e-6) wallHits.push([(WORLD.half - oz) / dz, 0, 0, -1]);
  if (dz < -1e-6) wallHits.push([(-WORLD.half - oz) / dz, 0, 0, 1]);
  for (const [t, nx, ny, nz] of wallHits) {
    if (t >= 0 && t < best) {
      best = t;
      hit = { dist: t, nx, ny, nz, box: null, wall: true };
    }
  }

  return hit;
}

const WEAPON_RANGE = 110;

// Tests a ray against a player's hitboxes: a small head sphere and a body box.
export function raycastPlayer(ox, oy, oz, dx, dy, dz, p, maxDist) {
  if (!p.alive) return null;
  const low = !!(p.crouch || p.sliding);
  const lean = Number(p.lean) || 0;
  const yaw = Number(p.yaw) || 0;
  const px = p.x + Math.cos(yaw) * lean * PLAYER.leanOffset;
  const pz = p.z - Math.sin(yaw) * lean * PLAYER.leanOffset;

  // Head sphere. Crouching/sliding lowers the whole silhouette, so high shots
  // can pass safely over a sliding target while low shots still connect.
  const headRadius = low ? 0.23 : 0.25;
  const hy = p.y + (low ? 1.03 : 1.61);
  const rx = ox - px;
  const ry = oy - hy;
  const rz = oz - pz;
  const b = rx * dx + ry * dy + rz * dz;
  const c = rx * rx + ry * ry + rz * rz - headRadius * headRadius;
  const disc = b * b - c;
  let headDist = Infinity;
  if (disc >= 0) {
    const t = -b - Math.sqrt(disc);
    if (t >= 0 && t < maxDist) headDist = t;
  }

  // Body box.
  const bodyTop = p.y + (low ? 0.86 : 1.4);
  const body = rayAabb(ox, oy, oz, dx, dy, dz, px - 0.38, p.y, pz - 0.38, px + 0.38, bodyTop, pz + 0.38, maxDist);
  let bodyDist = Infinity;
  if (body && body.dist < headDist) bodyDist = body.dist;

  if (headDist <= bodyDist && headDist < maxDist) {
    return { dist: headDist, head: true, x: ox + dx * headDist, y: oy + dy * headDist, z: oz + dz * headDist };
  }
  if (bodyDist < maxDist) {
    return { dist: bodyDist, head: false, x: ox + dx * bodyDist, y: oy + dy * bodyDist, z: oz + dz * bodyDist };
  }
  return null;
}

// True when nothing in the world blocks the segment from A to B.
export function hasLineOfSight(ax, ay, az, bx, by, bz, map = ARENA) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-5) return true;
  const hit = raycastWorld(ax, ay, az, dx / len, dy / len, dz / len, len - 0.05, map);
  return !hit;
}

// True when a straight walk at foot height between A and B clears all boxes.
export function clearWalkPath(ax, az, bx, bz, radius = PLAYER.radius + 0.08, map = ARENA) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 1e-4) return true;
  const steps = Math.ceil(len / 0.2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (isBlockedAt(ax + (bx - ax) * t, az + (bz - az) * t, radius, map)) return false;
  }
  return true;
}

export function isBlockedAt(x, z, radius = PLAYER.radius, map = ARENA) {
  // Use the true inner face of the perimeter wall here. Movement has its own
  // slightly tighter playable clamp, so players resting against that clamp must
  // not be reported as being inside geometry by navigation checks.
  if (Math.abs(x) > WORLD.half - radius || Math.abs(z) > WORLD.half - radius) return true;
  for (let i = 0; i < map.boxes.length; i++) {
    const b = map.boxes[i];
    if (x > b.minX - radius && x < b.maxX + radius && z > b.minZ - radius && z < b.maxZ + radius) return true;
  }
  return false;
}
