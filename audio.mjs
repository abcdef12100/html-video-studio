import fs from "node:fs";

const sampleRate = 48000;
const channels = 2;
const duration = Math.max(0.5, Number(process.env.DURATION) || 15);
const outPath = process.env.OUT || "audio.wav";
const totalSamples = Math.round(duration * sampleRate);

const CHORDS = [
  // Dm9
  { root: 146.83, notes: [146.83, 220.0, 261.63, 329.63, 349.23] },
  // Bbmaj7
  { root: 116.54, notes: [116.54, 174.61, 220.0, 293.66, 349.23] },
  // Fmaj7
  { root: 174.61, notes: [174.61, 220.0, 261.63, 329.63, 392.0] },
  // Csus2
  { root: 130.81, notes: [130.81, 196.0, 261.63, 293.66, 392.0] },
  // Dm9 bright finale
  { root: 146.83, notes: [146.83, 220.0, 293.66, 349.23, 440.0] },
];

const ACT_MARKS_NORM = [0.0, 2.8, 6.0, 9.4, 12.4];
const actMarks = ACT_MARKS_NORM.map((m) => (m * duration) / 15.0);
const BELL_FREQS = [587.33, 659.25, 880.0, 1046.5, 1174.66]; // D5, E5, A5, C6, D6

// Deterministic PRNG for clean reproducible hi-hat & whoosh texture
let seed = 0x13572468;
function nextNoise() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
}

const dataBytes = totalSamples * channels * 2;
const buf = Buffer.allocUnsafe(44 + dataBytes);

// RIFF/WAVE Header
buf.write("RIFF", 0);
buf.writeUInt32LE(36 + dataBytes, 4);
buf.write("WAVE", 8);
buf.write("fmt ", 12);
buf.writeUInt32LE(16, 16); // PCM chunk size
buf.writeUInt16LE(1, 20);  // PCM format
buf.writeUInt16LE(channels, 22);
buf.writeUInt32LE(sampleRate, 24);
buf.writeUInt32LE(sampleRate * channels * 2, 28);
buf.writeUInt16LE(channels * 2, 32);
buf.writeUInt16LE(16, 34); // bits per sample
buf.write("data", 36);
buf.writeUInt32LE(dataBytes, 40);

const TWO_PI = Math.PI * 2;
const tStart = Date.now();

let prevNoiseL = 0;
let prevNoiseR = 0;

for (let i = 0; i < totalSamples; i++) {
  const t = i / sampleRate;

  // Determine current act & crossfade chord weights
  let act = 0;
  for (let a = actMarks.length - 1; a >= 0; a--) {
    if (t >= actMarks[a]) {
      act = a;
      break;
    }
  }

  const chord = CHORDS[act];
  const prevChord = CHORDS[Math.max(0, act - 1)];
  const sinceMark = t - actMarks[act];
  const xfade = act > 0 && sinceMark < 0.09 ? sinceMark / 0.09 : 1.0;

  // 120 BPM = 2 beats/sec (0.5s period)
  const beatLocal = (t * 2.0) % 1.0; // 0..1 inside each 0.5s beat
  const beatSec = beatLocal * 0.5;
  const subLocal = (t * 4.0) % 1.0; // 8th-note groove

  // Sidechain ducking curve
  const sidechain = 0.36 + 0.64 * (1 - Math.exp(-beatSec * 8.5));

  // 1. Warm Stereo Pad + Chorus
  let padL = 0;
  let padR = 0;
  for (let n = 0; n < chord.notes.length; n++) {
    const f = chord.notes[n];
    const fPrev = prevChord.notes[n];
    const freq = fPrev + (f - fPrev) * xfade;
    const detL = freq * 0.9975;
    const detR = freq * 1.0025;
    const amp = 0.075 / (1 + n * 0.18);
    // Fundamental sine + warm soft 2nd harmonic
    const sL = Math.sin(TWO_PI * detL * t) + 0.22 * Math.sin(TWO_PI * detL * 2 * t);
    const sR = Math.sin(TWO_PI * detR * t) + 0.22 * Math.sin(TWO_PI * detR * 2 * t);
    padL += sL * amp;
    padR += sR * amp;
  }
  padL *= sidechain;
  padR *= sidechain;

  // 2. Sub-bass 8th-note pulse
  const subEnv = Math.exp(-subLocal * 3.8);
  const subFreq = (prevChord.root + (chord.root - prevChord.root) * xfade) * 0.5;
  const sub = Math.sin(TWO_PI * subFreq * t) * subEnv * 0.22;

  // 3. Punchy Kick on every beat (0.5s)
  let kick = 0;
  if (beatSec < 0.16) {
    const kEnv = Math.exp(-beatSec * 28.0);
    // Analytic integral of f(u) = 44 + 86 * exp(-36*u)
    const phase = TWO_PI * (44 * beatSec + (86 / 36) * (1 - Math.exp(-36 * beatSec)));
    kick = Math.sin(phase) * kEnv * 0.42;
  }

  // 4. Crisp off-beat Hi-Hat (at 0.25s, 0.75s...)
  const offLocal = ((t * 2.0 + 0.5) % 1.0) * 0.5;
  const noiseRaw = nextNoise();
  const hpNoiseL = noiseRaw - prevNoiseL;
  prevNoiseL = noiseRaw;
  const noiseRaw2 = nextNoise();
  const hpNoiseR = noiseRaw2 - prevNoiseR;
  prevNoiseR = noiseRaw2;

  let hatL = 0;
  let hatR = 0;
  if (offLocal < 0.045) {
    const hEnv = Math.exp(-offLocal * 115.0);
    hatL = hpNoiseL * hEnv * 0.065;
    hatR = hpNoiseR * hEnv * 0.075;
  }

  // 5. Act transition whoosh + pentatonic crystal chime
  let chimeL = 0;
  let chimeR = 0;
  for (let a = 0; a < actMarks.length; a++) {
    const dt = t - actMarks[a];
    if (dt >= 0 && dt < 1.35) {
      const bf = BELL_FREQS[a % BELL_FREQS.length];
      const bellEnv = Math.exp(-dt * 4.2) * (1 - Math.exp(-dt * 180));
      const chime =
        (Math.sin(TWO_PI * bf * dt) + 0.35 * Math.sin(TWO_PI * bf * 2.0 * dt)) *
        bellEnv *
        0.14;
      const pan = a % 2 === 0 ? 0.62 : 0.38;
      chimeL += chime * (1 - pan);
      chimeR += chime * pan;

      if (dt < 0.35) {
        const wEnv = Math.sin((dt / 0.35) * Math.PI) * 0.07;
        chimeL += hpNoiseL * wEnv;
        chimeR += hpNoiseR * wEnv;
      }
    }
  }

  // Master envelope (clean 0.15s fade-in, 0.6s fade-out)
  const fadeIn = Math.min(1, t / 0.15);
  const fadeOut = Math.min(1, Math.max(0, (duration - t) / 0.6));
  const master = fadeIn * fadeOut;

  const mixL = Math.tanh((padL + sub + kick + hatL + chimeL) * master * 1.15);
  const mixR = Math.tanh((padR + sub + kick + hatR + chimeR) * master * 1.15);

  const off = 44 + i * 4;
  buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(mixL * 32000))), off);
  buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(mixR * 32000))), off + 2);
}

fs.writeFileSync(outPath, buf);
const ms = Date.now() - tStart;
console.log(`Generated ${outPath}: ${duration}s stereo 48kHz (${buf.length} bytes) in ${ms}ms`);
