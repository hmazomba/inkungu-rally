import type { SurfaceType, VehicleId } from '../types.ts';
import type { BiomeProfile } from '../rendering/BiomeProfiles.ts';

const ENGINE_WORKLET_CODE = `
class RallyCombustionProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 1150, minValue: 600, maxValue: 11500 },
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'cylinders', defaultValue: 4, minValue: 4, maxValue: 8 },
      { name: 'speedMs', defaultValue: 0, minValue: 0, maxValue: 90 },
      { name: 'slip', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'popEnergy', defaultValue: 0, minValue: 0, maxValue: 1 }
    ];
  }
  constructor() {
    super();
    this.phase = 0;
    this.rng = 1234567;
    this.lastRpm = 1150;
  }
  nextNoise() {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return (this.rng / 2147483648) - 1;
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    const rpmArr = parameters.rpm;
    const thrArr = parameters.throttle;
    const cylArr = parameters.cylinders;
    const spdArr = parameters.speedMs;
    const popArr = parameters.popEnergy;
    const sr = sampleRate;
    for (let i = 0; i < out.length; i++) {
      const rpm = rpmArr.length > 1 ? rpmArr[i] : rpmArr[0];
      const thr = thrArr.length > 1 ? thrArr[i] : thrArr[0];
      const cyl = cylArr.length > 1 ? cylArr[i] : cylArr[0];
      const spd = spdArr.length > 1 ? spdArr[i] : spdArr[0];
      const pop = popArr.length > 1 ? popArr[i] : popArr[0];

      // Fundamental firing frequency = (RPM / 60) * (cylinders / 2)
      const fireHz = (rpm / 60) * (cyl * 0.5);
      this.phase += (2 * Math.PI * fireHz) / sr;
      if (this.phase > 6.28318530718) this.phase -= 6.28318530718;

      // Multi-harmonic asymmetric combustion pulse
      const p1 = Math.sin(this.phase);
      const p2 = Math.sin(this.phase * 2.0 + 0.35) * 0.48;
      const p3 = Math.sin(this.phase * 3.0 - 0.15) * (0.22 + thr * 0.18);
      const sub = Math.sin(this.phase * 0.5) * 0.32;
      let eng = (p1 + p2 + p3 + sub) * (0.26 + thr * 0.36);

      // Soft asymmetric exhaust waveshaper saturation
      const drive = 1.45 + thr * 1.1;
      eng = Math.tanh(eng * drive + 0.08 * eng * eng);

      // Subtle shift pop / crackle impulse on lift
      const n = this.nextNoise();
      const crackle = pop > 0.05 && Math.abs(n) > 0.94 ? n * pop * 0.55 : 0;

      // Subtle Poisson gravel pebble-patter scaled by speed
      const rate = Math.min(0.004, spd * 0.00012);
      const patter = Math.abs(n) > 1 - rate ? n * 0.24 : 0;

      out[i] = Math.max(-0.95, Math.min(0.95, eng * 0.48 + crackle + patter));
      this.lastRpm = rpm;
    }
    return true;
  }
}
registerProcessor('rally-combustion-processor', RallyCombustionProcessor);
`;

export type AudioBackendType = 'AudioWorklet' | 'FallbackNodes';

/**
 * Pure-math Web Audio API engine:
 * - AudioWorkletProcessor combustion synth (automatic OscillatorNode + WaveShaperNode fallback)
 * - Cylinder-count matched per car (4-cyl Boxer BRZ, V6 Alfa 155, V8 Twin-Turbo Hoonicorn)
 * - Surface-matched tire slip, gravel pebble-patter, wet mud/water swoosh, tarmac squeal
 * - Aerodynamic wind rush (speed^2), damped spring-mass thuds, biome ambient bed, crisp UI chimes
 * - Preserves co-driver window.speechSynthesis pace notes with cancellation queue & mute toggle
 */
export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;

  // Fallback node graph
  private oscPrimary: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private shaper: WaveShaperNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  // Shared surface & wind & ambient noise buses
  private noiseFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private ambientFilter: BiquadFilterNode | null = null;
  private ambientGain: GainNode | null = null;

  private muted = false;
  private coDriverMuted = false;
  private started = false;
  private backend: AudioBackendType = 'FallbackNodes';
  private cylinders = 4;
  private lastNoteId = '';
  private prevThrottle = 0;
  private prevGear = 1;
  private popEnergy = 0;

  init(): void {
    if (this.started || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.42;
    this.masterGain.connect(this.ctx.destination);

    // Engine low-pass filter & gain bus
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 2.1;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    // Asymmetric waveshaper curve for fallback exhaust tone
    this.shaper = this.ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 127.5) - 1;
      curve[i] = Math.tanh(x * 1.9 + 0.14 * x * x);
    }
    this.shaper.curve = curve;

    // Start immediate fallback oscillators (seamlessly muted if AudioWorklet loads)
    this.oscPrimary = this.ctx.createOscillator();
    this.oscPrimary.type = 'sawtooth';
    this.oscPrimary.frequency.value = 55;
    this.oscSub = this.ctx.createOscillator();
    this.oscSub.type = 'triangle';
    this.oscSub.frequency.value = 27.5;
    this.oscPrimary.connect(this.shaper);
    this.oscSub.connect(this.shaper);
    this.shaper.connect(this.engineFilter);
    this.oscPrimary.start();
    this.oscSub.start();

    // Try upgrading to AudioWorkletProcessor via inline Blob URL
    if ('audioWorklet' in this.ctx && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        const blob = new Blob([ENGINE_WORKLET_CODE], { type: 'application/javascript' });
        this.workletUrl = URL.createObjectURL(blob);
        this.ctx.audioWorklet
          .addModule(this.workletUrl)
          .then(() => {
            if (!this.ctx || !this.engineFilter) return;
            const node = new AudioWorkletNode(this.ctx, 'rally-combustion-processor');
            node.connect(this.engineFilter);
            this.workletNode = node;
            this.backend = 'AudioWorklet';
            // Silence fallback oscillators cleanly
            this.oscPrimary?.disconnect();
            this.oscSub?.disconnect();
          })
          .catch(() => {
            this.backend = 'FallbackNodes';
          });
      } catch {
        this.backend = 'FallbackNodes';
      }
    }

    // Shared 2-second procedural pink-ish noise buffer for tires, gravel, wind & ambient bed
    const bufSize = this.ctx.sampleRate * 2;
    const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < bufSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.06;
      b1 = 0.985 * b1 + white * 0.14;
      data[i] = Math.max(-1, Math.min(1, b0 + b1 + white * 0.45));
    }

    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    this.noiseFilter = this.ctx.createBiquadFilter();
    this.noiseFilter.type = 'bandpass';
    this.noiseFilter.frequency.value = 1150;
    this.noiseFilter.Q.value = 0.85;
    this.noiseGain = this.ctx.createGain();
    this.noiseGain.gain.value = 0;
    noiseSrc.connect(this.noiseFilter);
    this.noiseFilter.connect(this.noiseGain);
    this.noiseGain.connect(this.masterGain);

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 460;
    this.windFilter.Q.value = 0.6;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    noiseSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);

    this.ambientFilter = this.ctx.createBiquadFilter();
    this.ambientFilter.type = 'lowpass';
    this.ambientFilter.frequency.value = 380;
    this.ambientFilter.Q.value = 0.9;
    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = 0.03;
    noiseSrc.connect(this.ambientFilter);
    this.ambientFilter.connect(this.ambientGain);
    this.ambientGain.connect(this.masterGain);

    noiseSrc.start();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    this.started = true;
  }

  private onVisibilityChange = () => {
    if (!this.ctx) return;
    if (document.hidden) {
      this.ctx.suspend().catch(() => {});
    } else if (!this.muted) {
      this.ctx.resume().catch(() => {});
    }
  };

  getBackendType(): AudioBackendType {
    return this.backend;
  }

  setVehicleCylinders(vehicleId: VehicleId): void {
    this.cylinders = vehicleId === 'alfa155' ? 6 : vehicleId === 'hoonicorn' ? 8 : 4;
  }

  setBiomeAmbient(biome: BiomeProfile): void {
    if (!this.ctx || !this.ambientFilter || !this.ambientGain) return;
    const now = this.ctx.currentTime;
    this.ambientFilter.frequency.setTargetAtTime(biome.ambientAudio.windCenterHz, now, 0.25);
    this.ambientGain.gain.setTargetAtTime(biome.ambientAudio.windGain + biome.ambientAudio.forestWhisperGain * 0.5, now, 0.35);
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.05);
    }
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  setCoDriverMuted(muted: boolean): void {
    this.coDriverMuted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  update(
    rpm: number,
    throttle: number,
    speedMs: number,
    slipFactor: number,
    surface: SurfaceType,
    active: boolean,
    redlineRpm = 7500,
    gear = 1,
    waterDepth = 0
  ): void {
    if (!this.started || !this.ctx || !this.engineFilter || !this.engineGain || !this.noiseGain || !this.noiseFilter || !this.windGain || !this.windFilter) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.noiseGain.gain.setTargetAtTime(0, now, 0.08);
      this.windGain.gain.setTargetAtTime(0, now, 0.1);
      return;
    }

    // Trigger subtle turbo flutter / exhaust pop on throttle lift or upshift
    if ((this.prevThrottle > 0.65 && throttle < 0.2) || (gear > this.prevGear && rpm > 4200)) {
      this.popEnergy = Math.min(1, this.popEnergy + 0.72);
    }
    this.popEnergy *= 0.88;
    this.prevThrottle = throttle;
    this.prevGear = gear;

    const rpmNorm = Math.min(1.08, Math.max(0, rpm / Math.max(5000, redlineRpm)));
    const pitchBoost = this.cylinders === 6 ? 1.2 : this.cylinders === 8 ? 0.92 : 1.0;

    if (this.workletNode) {
      const p = this.workletNode.parameters;
      p.get('rpm')?.setTargetAtTime(rpm, now, 0.025);
      p.get('throttle')?.setTargetAtTime(throttle, now, 0.03);
      p.get('cylinders')?.setTargetAtTime(this.cylinders, now, 0.01);
      p.get('speedMs')?.setTargetAtTime(speedMs, now, 0.05);
      p.get('slip')?.setTargetAtTime(slipFactor, now, 0.04);
      p.get('popEnergy')?.setTargetAtTime(this.popEnergy, now, 0.02);
    } else if (this.oscPrimary && this.oscSub) {
      const baseHz = (rpm / 60) * (this.cylinders * 0.5) * 0.5 * pitchBoost;
      this.oscPrimary.frequency.setTargetAtTime(Math.max(36, baseHz), now, 0.03);
      this.oscSub.frequency.setTargetAtTime(Math.max(18, baseHz * 0.5), now, 0.03);
    }

    this.engineFilter.frequency.setTargetAtTime(240 + throttle * 620 + rpmNorm * 520 * pitchBoost, now, 0.04);
    this.engineGain.gain.setTargetAtTime(0.18 + throttle * 0.16, now, 0.04);

    // Surface-matched tire slip, gravel & continuous depth-scaled ford splash acoustics
    const speedRatio = Math.min(1, speedMs / 34);
    const inWater = waterDepth > 0.015 || surface === 'water_drift';
    const depthNorm = waterDepth > 0.015 ? Math.min(1.4, Math.max(0.25, waterDepth / 0.18)) : surface === 'water_drift' ? 0.65 : 0;
    const gravelLevel = speedRatio * 0.08 + slipFactor * 0.24;
    const waterSwoosh = inWater && speedMs > 1.2 ? Math.min(0.42, (0.14 + speedRatio * 0.26) * depthNorm) : 0;
    const totalNoise = Math.max(gravelLevel, waterSwoosh);
    const centerFreq = inWater
      ? 1120 + speedRatio * 1050 + depthNorm * 220
      : surface === 'pine_needles'
        ? 760
        : surface === 'mossy_stone'
          ? 1380
          : 1180;
    this.noiseFilter.frequency.setTargetAtTime(centerFreq, now, 0.06);
    this.noiseFilter.Q.setTargetAtTime(inWater ? 0.48 : 0.95, now, 0.06);
    this.noiseGain.gain.setTargetAtTime(totalNoise, now, 0.04);

    // Aerodynamic wind rush scaling ~ speed^2 (+ subtle bow-wave low rush when wading deep)
    const windAmt = Math.min(0.22, (speedMs * speedMs) / 28000 + (inWater ? speedRatio * depthNorm * 0.06 : 0));
    this.windFilter.frequency.setTargetAtTime(inWater ? 260 + speedRatio * 480 : 340 + speedRatio * 560, now, 0.08);
    this.windGain.gain.setTargetAtTime(windAmt, now, 0.07);
  }

  /** Damped spring-mass low-frequency thud + optional metallic ring modal partial. */
  triggerImpact(intensity: number, metallic = false): void {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const amp = Math.min(0.45, Math.max(0.05, intensity * 0.45));

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(118, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.17);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);

    if (metallic) {
      const ring = this.ctx.createOscillator();
      const rg = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(620, now);
      rg.gain.setValueAtTime(amp * 0.25, now);
      rg.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      ring.connect(rg);
      rg.connect(this.masterGain);
      ring.start(now);
      ring.stop(now + 0.25);
    }
  }

  triggerSplitChime(faster: boolean): void {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(faster ? 880 : 520, now);
    osc.frequency.setValueAtTime(faster ? 1320 : 420, now + 0.08);
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.23);
  }

  triggerPaceNoteCue(noteId: string, callText: string): void {
    if (noteId === this.lastNoteId) return;
    this.lastNoteId = noteId;
    if (this.muted || this.coDriverMuted) return;

    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.07);
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.2);
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) return;
        const utter = new SpeechSynthesisUtterance(callText.replace(/·/g, ', '));
        utter.rate = 1.12;
        utter.pitch = 0.94;
        utter.volume = 0.65;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis restrictions
      }
    }
  }

  triggerCountdownBeep(isGo: boolean): void {
    if (this.muted || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isGo ? 'triangle' : 'sine';
    const freq = isGo ? 880 : 440;
    const dur = isGo ? 0.34 : 0.16;
    osc.frequency.setValueAtTime(freq, now);
    if (isGo) osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.08);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(isGo ? 0.14 : 0.095, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  resetNotes(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    this.lastNoteId = '';
  }

  dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    try { this.oscPrimary?.stop(); } catch { /* ignore */ }
    try { this.oscSub?.stop(); } catch { /* ignore */ }
    try { this.workletNode?.disconnect(); } catch { /* ignore */ }
    if (this.workletUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
    this.ctx?.close().catch(() => {});
  }
}
