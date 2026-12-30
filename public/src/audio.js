// Fully synthesised sound effects (Web Audio API), so there are no audio files
// to download or fail to load. The context starts on the first user gesture.

export class SoundSystem {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.ambientNodes = [];
    this.muted = false;
    try {
      this.muted = localStorage.getItem('rift.muted') === '1';
    } catch {
      /* private mode */
    }
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
      } catch {
        return;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.52;
      this.master.connect(this.ctx.destination);
      this.noiseBuffer = this.makeNoise(2.5);
      this.startAmbient();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  makeNoise(seconds) {
    const length = Math.floor(this.ctx.sampleRate * seconds);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  startAmbient() {
    if (!this.ctx || this.ambientNodes.length) return;
    const ctx = this.ctx;
    // Low wind bed.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 240;
    windFilter.Q.value = 0.6;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.055;
    wind.connect(windFilter).connect(windGain).connect(this.master);
    wind.start();
    this.ambientNodes.push(wind);

    // Quiet D-minor-ish pad.
    const padGain = ctx.createGain();
    padGain.gain.value = 0.028;
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 420;
    padFilter.Q.value = 0.8;
    padFilter.connect(padGain).connect(this.master);
    for (const [freq, type, gainValue] of [
      [55, 'sine', 0.55],
      [82.41, 'sine', 0.3],
      [110.4, 'triangle', 0.16],
      [164.81, 'sine', 0.08],
    ]) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = gainValue;
      osc.connect(g).connect(padFilter);
      osc.start();
      this.ambientNodes.push(osc);
    }
    // Slow swell on the pad.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.012;
    lfo.connect(lfoGain).connect(padGain.gain);
    lfo.start();
    this.ambientNodes.push(lfo);
  }

  setMuted(muted) {
    this.muted = !!muted;
    try {
      localStorage.setItem('rift.muted', this.muted ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.ctx && this.master) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.52, this.ctx.currentTime, 0.04);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    if (!this.muted) this.unlock();
    return this.muted;
  }

  // ---- low-level helpers ------------------------------------------------
  noiseBurst({ duration = 0.12, gain = 0.4, type = 'lowpass', freq = 1400, q = 0.8, delay = 0, sweepTo = null, attack = 0.002 }) {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, t0);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(Math.max(30, sweepTo), t0 + duration);
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t0, Math.random() * 1.5, duration + 0.05);
  }

  tone({ freq = 440, to = null, duration = 0.1, gain = 0.15, type = 'sine', delay = 0, attack = 0.003 }) {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.04);
  }

  // ---- game sounds ------------------------------------------------------
  shoot(own = false, volume = 1, weaponId = 'vk7') {
    if (!this.ctx || this.muted) return;
    const v = volume * (own ? 1 : 0.72);
    if (v < 0.03) return;
    if (weaponId === 'c9') {
      this.noiseBurst({ duration: own ? 0.1 : 0.09, gain: 0.34 * v, type: 'bandpass', freq: 2300, q: 0.8, sweepTo: 900 });
      this.tone({ freq: 240, to: 95, duration: 0.075, gain: 0.18 * v, type: 'triangle' });
      this.tone({ freq: 1100, to: 520, duration: 0.04, gain: 0.055 * v, type: 'square' });
    } else if (weaponId === 'lr8') {
      this.noiseBurst({ duration: own ? 0.26 : 0.2, gain: 0.58 * v, type: 'bandpass', freq: 1800, q: 0.55, sweepTo: 380 });
      this.noiseBurst({ duration: 0.06, gain: 0.4 * v, type: 'highpass', freq: 3400, q: 0.7 });
      this.tone({ freq: 130, to: 36, duration: 0.24, gain: 0.46 * v, type: 'triangle' });
      this.tone({ freq: 740, to: 190, duration: 0.09, gain: 0.075 * v, type: 'square' });
    } else if (weaponId === 'kv12') {
      this.noiseBurst({ duration: own ? 0.34 : 0.26, gain: 0.66 * v, type: 'lowpass', freq: 1900, q: 0.55, sweepTo: 220 });
      this.noiseBurst({ duration: 0.07, gain: 0.34 * v, type: 'highpass', freq: 2600, q: 0.6 });
      this.tone({ freq: 105, to: 32, duration: 0.28, gain: 0.5 * v, type: 'triangle' });
    } else {
      this.noiseBurst({ duration: own ? 0.15 : 0.13, gain: 0.4 * v, type: 'bandpass', freq: own ? 1600 : 1150, q: 0.65, sweepTo: 560 });
      this.noiseBurst({ duration: 0.035, gain: 0.25 * v, type: 'highpass', freq: 3000, q: 0.7 });
      this.tone({ freq: own ? 172 : 145, to: 52, duration: 0.12, gain: 0.3 * v, type: 'triangle' });
      this.tone({ freq: 900, to: 340, duration: 0.05, gain: 0.05 * v, type: 'square' });
    }
  }

  slide() {
    if (!this.ctx || this.muted) return;
    this.noiseBurst({ duration: 0.38, gain: 0.14, type: 'bandpass', freq: 520, q: 0.8, sweepTo: 1600, attack: 0.04 });
    this.tone({ freq: 92, to: 55, duration: 0.2, gain: 0.06, type: 'sine' });
  }

  bolt() {
    if (!this.ctx || this.muted) return;
    // Lightweight mechanical cycle: unlock, pull, chamber, lock.
    this.noiseBurst({ duration: 0.05, gain: 0.2, type: 'bandpass', freq: 2300, q: 2.2 });
    this.tone({ freq: 280, to: 150, duration: 0.055, gain: 0.07, type: 'square' });
    this.noiseBurst({ duration: 0.055, gain: 0.24, type: 'bandpass', freq: 1550, q: 2.4, delay: 0.12 });
    this.noiseBurst({ duration: 0.045, gain: 0.18, type: 'bandpass', freq: 2700, q: 2.6, delay: 0.23 });
  }

  land() {
    if (!this.ctx || this.muted) return;
    this.noiseBurst({ duration: 0.09, gain: 0.13, type: 'lowpass', freq: 380, q: 0.7 });
    this.tone({ freq: 86, to: 48, duration: 0.09, gain: 0.08, type: 'sine' });
  }

  hit(head = false, kill = false) {
    if (!this.ctx || this.muted) return;
    this.tone({ freq: head ? 2400 : 1500, to: head ? 2000 : 1300, duration: 0.045, gain: 0.12, type: 'triangle' });
    if (head) this.tone({ freq: 3150, to: 2750, duration: 0.08, gain: 0.09, type: 'sine', delay: 0.025 });
    if (kill) {
      this.tone({ freq: 920, to: 1380, duration: 0.11, gain: 0.12, type: 'triangle', delay: 0.04 });
      this.tone({ freq: 180, to: 70, duration: 0.16, gain: 0.22, type: 'triangle', delay: 0.01 });
    }
  }

  hurt(dmg = 20) {
    if (!this.ctx || this.muted) return;
    const v = Math.min(1, 0.45 + dmg / 80);
    this.tone({ freq: 150, to: 56, duration: 0.2, gain: 0.28 * v, type: 'sawtooth' });
    this.noiseBurst({ duration: 0.15, gain: 0.2 * v, type: 'lowpass', freq: 500, q: 0.6 });
  }

  empty() {
    if (!this.ctx || this.muted) return;
    this.noiseBurst({ duration: 0.035, gain: 0.18, type: 'highpass', freq: 2500 });
    this.tone({ freq: 420, to: 220, duration: 0.035, gain: 0.06, type: 'square' });
  }

  reload() {
    if (!this.ctx || this.muted) return;
    // Mag release, fresh mag seat, bolt rack.
    this.noiseBurst({ duration: 0.055, gain: 0.18, type: 'bandpass', freq: 2100, q: 2.2 });
    this.tone({ freq: 310, to: 180, duration: 0.05, gain: 0.07, type: 'square' });
    this.noiseBurst({ duration: 0.07, gain: 0.22, type: 'bandpass', freq: 1200, q: 2.8, delay: 0.72 });
    this.tone({ freq: 220, to: 130, duration: 0.06, gain: 0.08, type: 'triangle', delay: 0.72 });
    this.noiseBurst({ duration: 0.05, gain: 0.24, type: 'bandpass', freq: 2600, q: 2.4, delay: 1.2 });
    this.noiseBurst({ duration: 0.09, gain: 0.2, type: 'bandpass', freq: 1700, q: 2.1, delay: 1.32 });
  }

  reloadDone() {
    if (!this.ctx || this.muted) return;
    this.noiseBurst({ duration: 0.05, gain: 0.15, type: 'bandpass', freq: 2300, q: 2.2 });
  }

  respawn() {
    if (!this.ctx || this.muted) return;
    this.noiseBurst({ duration: 0.35, gain: 0.12, type: 'bandpass', freq: 380, q: 0.8, sweepTo: 1900 });
    this.tone({ freq: 330, to: 660, duration: 0.24, gain: 0.07, type: 'sine' });
    this.tone({ freq: 495, to: 990, duration: 0.28, gain: 0.05, type: 'triangle', delay: 0.04 });
  }

  eliminate() {
    if (!this.ctx || this.muted) return;
    this.tone({ freq: 120, to: 42, duration: 0.35, gain: 0.28, type: 'triangle' });
    this.noiseBurst({ duration: 0.3, gain: 0.3, type: 'lowpass', freq: 1200, sweepTo: 180, q: 0.6 });
  }

  ui() {
    if (!this.ctx || this.muted) return;
    this.tone({ freq: 740, to: 960, duration: 0.055, gain: 0.07, type: 'triangle' });
  }

  uiBack() {
    if (!this.ctx || this.muted) return;
    this.tone({ freq: 520, to: 380, duration: 0.07, gain: 0.06, type: 'triangle' });
  }

  countTick() {
    if (!this.ctx || this.muted) return;
    this.tone({ freq: 540, duration: 0.045, gain: 0.05, type: 'triangle' });
  }
}
