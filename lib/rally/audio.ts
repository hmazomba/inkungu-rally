import { SurfaceType } from './types';

/**
 * 100% procedural Web Audio API engine & gravel/tyre synth + rally co-driver intercom cues.
 */
export class RallyAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private noiseFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;

  private muted = false;
  private coDriverMuted = false;
  private started = false;
  private lastNoteId = '';

  init() {
    if (this.started || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.42;
    this.masterGain.connect(this.ctx.destination);

    // Dual-oscillator rally exhaust
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 320;
    this.engineFilter.Q.value = 2.4;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.oscPrimary = this.ctx.createOscillator();
    this.oscPrimary.type = 'sawtooth';
    this.oscPrimary.frequency.value = 55;

    this.oscSub = this.ctx.createOscillator();
    this.oscSub.type = 'triangle';
    this.oscSub.frequency.value = 27.5;

    this.oscPrimary.connect(this.engineFilter);
    this.oscSub.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.oscPrimary.start();
    this.oscSub.start();

    // Procedural gravel/clay spray & tyre slip noise buffer
    const bufSize = this.ctx.sampleRate * 2;
    const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    this.noiseFilter = this.ctx.createBiquadFilter();
    this.noiseFilter.type = 'bandpass';
    this.noiseFilter.frequency.value = 1100;
    this.noiseFilter.Q.value = 0.9;

    this.noiseGain = this.ctx.createGain();
    this.noiseGain.gain.value = 0;

    noiseSrc.connect(this.noiseFilter);
    this.noiseFilter.connect(this.noiseGain);
    this.noiseGain.connect(this.masterGain);
    noiseSrc.start();

    this.started = true;
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.05);
    }
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  setCoDriverMuted(muted: boolean) {
    this.coDriverMuted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  isMuted() {
    return this.muted;
  }

  update(
    rpm: number,
    throttle: number,
    speedMs: number,
    slipFactor: number,
    surface: SurfaceType,
    active: boolean,
    redlineRpm = 7500
  ) {
    if (!this.started || !this.ctx || !this.oscPrimary || !this.oscSub || !this.engineFilter || !this.engineGain || !this.noiseGain || !this.noiseFilter) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.noiseGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const rpmNorm = Math.min(1.08, Math.max(0, rpm / Math.max(5000, redlineRpm)));
    const pitchBoost = redlineRpm > 9000 ? 1.18 : 1.0;
    const baseHz = (42 + rpmNorm * 155) * pitchBoost;
    this.oscPrimary.frequency.setTargetAtTime(baseHz, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.03);
    this.engineFilter.frequency.setTargetAtTime(240 + throttle * 560 + rpmNorm * 460 * pitchBoost, now, 0.04);
    this.engineGain.gain.setTargetAtTime(0.16 + throttle * 0.14, now, 0.04);

    // Surface spray volume
    const speedRatio = Math.min(1, speedMs / 32);
    const gravelLevel = speedRatio * 0.08 + slipFactor * 0.22;
    const centerFreq =
      surface === 'water_drift' ? 1850 : surface === 'pine_needles' ? 780 : 1220;
    this.noiseFilter.frequency.setTargetAtTime(centerFreq, now, 0.08);
    this.noiseGain.gain.setTargetAtTime(gravelLevel, now, 0.05);
  }

  triggerImpact(intensity: number) {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    g.gain.setValueAtTime(Math.min(0.45, intensity * 0.45), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  triggerPaceNoteCue(noteId: string, callText: string) {
    if (noteId === this.lastNoteId) return;
    this.lastNoteId = noteId;
    if (this.muted || this.coDriverMuted) return;

    // Subtle crisp rally intercom chime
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

    // Optional co-driver spoken callout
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

  triggerCountdownBeep(isGo: boolean) {
    if (this.muted || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isGo ? 'triangle' : 'sine';
    const freq = isGo ? 880 : 440;
    const dur = isGo ? 0.34 : 0.16;
    osc.frequency.setValueAtTime(freq, now);
    if (isGo) {
      osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.08);
    }
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(isGo ? 0.14 : 0.095, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  resetNotes() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    this.lastNoteId = '';
  }

  dispose() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.oscPrimary?.stop();
    this.oscSub?.stop();
    this.ctx?.close().catch(() => {});
  }
}
