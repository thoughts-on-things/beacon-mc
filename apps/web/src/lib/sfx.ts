"use client";

// Tiny synthesized UI sound kit for the onboarding ticket: no audio assets,
// no network. Every cue is a sub-250ms blip built from oscillators and a
// noise burst, so the bundle stays asset-free and the sounds stay tasteful.
//
// The AudioContext is created lazily and resumed on use; browsers keep it
// suspended until a user gesture, so the first cue only ever fires from a
// click or keypress anyway.

let ctx: AudioContext | null = null;
let muted = false;

export function setSfxMuted(value: boolean): void {
  muted = value;
}

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

type ToneOpts = {
  freq: number;
  /** Optional glide target: frequency ramps here over the duration. */
  to?: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
};

function tone({
  freq,
  to,
  dur,
  type = "triangle",
  gain = 0.08,
  delay = 0,
}: ToneOpts): void {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to != null) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  // Quick attack, exponential decay: a soft "blip" rather than a beep.
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
}

function noiseBurst(
  dur: number,
  gain = 0.05,
  delay = 0,
  freq = 1500,
): void {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const frames = Math.max(1, Math.floor(ac.sampleRate * dur));
  const buf = ac.createBuffer(1, frames, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frames; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = freq;
  const amp = ac.createGain();
  amp.gain.value = gain;
  src.connect(filter).connect(amp).connect(ac.destination);
  src.start(t0);
  src.stop(t0 + dur + 0.03);
}

export const sfx = {
  /** Advancing a step: a short rising blip. */
  step(): void {
    if (muted) return;
    tone({ freq: 430, to: 700, dur: 0.1, gain: 0.07 });
  },
  /** Stepping back: the rising blip, reversed. */
  back(): void {
    if (muted) return;
    tone({ freq: 560, to: 360, dur: 0.1, gain: 0.05 });
  },
  /** Minecraft identity confirmed: a friendly two-note chime. */
  match(): void {
    if (muted) return;
    tone({ freq: 660, dur: 0.12, gain: 0.06 });
    tone({ freq: 988, dur: 0.18, gain: 0.06, delay: 0.085 });
  },
  /** Cashing in: the ticket ripping along its perforation. */
  tear(): void {
    if (muted) return;
    // Staggered, brightening noise bursts read as a crackly paper rip,
    // a low tone gives it body, and two faint tails are the bits fluttering.
    noiseBurst(0.46, 0.078, 0, 2600);
    noiseBurst(0.16, 0.06, 0.05, 3200);
    noiseBurst(0.11, 0.05, 0.18, 3000);
    noiseBurst(0.09, 0.042, 0.3, 2800);
    noiseBurst(0.07, 0.024, 0.52, 3400);
    noiseBurst(0.06, 0.018, 0.74, 3400);
    tone({ freq: 150, to: 68, dur: 0.32, type: "sine", gain: 0.07, delay: 0.04 });
  },
  /** The ticket coming alive: a soft upward whoosh. */
  reveal(): void {
    if (muted) return;
    tone({ freq: 220, to: 540, dur: 0.55, type: "sine", gain: 0.045 });
  },
  /** Pass presented at the gate: a firm rubber-stamp thunk. Used for the
   *  handoff scan and the arrival "redeemed" stamp. */
  stamp(): void {
    if (muted) return;
    tone({ freq: 190, to: 62, dur: 0.16, type: "sine", gain: 0.09 });
    noiseBurst(0.05, 0.05, 0, 1200);
  },
  /** Admission: a bright three-note rise for the "you're in" reveal. */
  fanfare(): void {
    if (muted) return;
    tone({ freq: 523, dur: 0.14, gain: 0.06 });
    tone({ freq: 659, dur: 0.14, gain: 0.06, delay: 0.1 });
    tone({ freq: 880, dur: 0.26, gain: 0.07, delay: 0.2 });
  },
};
