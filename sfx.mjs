import fs from "node:fs";

const sampleRate = 48000;
const channels = 2;
const timelinePath = process.env.TIMELINE_FILE || "timeline.json";
const outPath = process.env.OUT || "bgm_sfx.wav";

const timeline = JSON.parse(fs.readFileSync(timelinePath, "utf8"));
const duration = Math.max(1.0, Number(timeline.totalDuration) || 52.0);
const sfxCues = Array.isArray(timeline.sfxCues) ? timeline.sfxCues : [];
const totalSamples = Math.round(duration * sampleRate);

const TWO_PI = Math.PI * 2;
const mixL = new Float32Array(totalSamples);
const mixR = new Float32Array(totalSamples);

// Deterministic PRNG for noise sweeps/clicks
let rngSeed = 0x51a932f7;
function nextNoise() {
  rngSeed = (rngSeed + 0x6d2b79f5) | 0;
  let t = Math.imul(rngSeed ^ (rngSeed >>> 15), 1 | rngSeed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
}

// 1. Cozy low-volume lo-fi ambient bed (-20 dB beneath voice)
const CHORDS = [
  [146.83, 220.0, 261.63, 329.63], // Dm9
  [130.81, 196.0, 246.94, 293.66], // Cmaj9
  [174.61, 220.0, 261.63, 329.63], // Fmaj7
  [116.54, 174.61, 220.0, 293.66], // Bbmaj7
];

const barDur = 2.0; // 120 BPM 4-beat bar
for (let i = 0; i < totalSamples; i++) {
  const t = i / sampleRate;
  const barIdx = Math.floor(t / barDur) % CHORDS.length;
  const chord = CHORDS[barIdx];
  const barLocal = (t % barDur) / barDur;
  const swell = 0.65 + 0.35 * Math.sin(barLocal * Math.PI);

  let padL = 0;
  let padR = 0;
  for (let n = 0; n < chord.length; n++) {
    const f = chord[n];
    const amp = 0.015 / (1 + n * 0.25);
    padL += Math.sin(TWO_PI * (f * 0.998) * t) * amp;
    padR += Math.sin(TWO_PI * (f * 1.002) * t) * amp;
  }

  // Soft 120 BPM warm tick pulse
  const beatLocal = (t * 2.0) % 1.0;
  const beatSec = beatLocal * 0.5;
  const pulse = beatSec < 0.12 ? Math.sin(TWO_PI * (52 + 40 * Math.exp(-beatSec * 30)) * beatSec) * Math.exp(-beatSec * 24) * 0.032 : 0;

  const fadeIn = Math.min(1, t / 0.4);
  const fadeOut = Math.min(1, Math.max(0, (duration - t) / 0.8));
  const env = swell * fadeIn * fadeOut;

  mixL[i] += padL * env + pulse;
  mixR[i] += padR * env + pulse;
}

// 2. Crisp Synthesized SFX Cues
function addSample(idx, l, r) {
  if (idx >= 0 && idx < totalSamples) {
    mixL[idx] += l;
    mixR[idx] += r;
  }
}

function addTone(startSec, durSec, f0, f1, amp, pan = 0.5, decay = 8.0) {
  const startIdx = Math.round(startSec * sampleRate);
  const len = Math.round(durSec * sampleRate);
  let phase = 0;
  for (let k = 0; k < len; k++) {
    const u = k / sampleRate;
    const p = k / Math.max(1, len);
    const freq = f0 + (f1 - f0) * p;
    phase += TWO_PI * freq / sampleRate;
    const env = Math.exp(-u * decay) * Math.min(1, u / 0.005) * Math.min(1, (durSec - u) / 0.015);
    const val = Math.sin(phase) * env * amp;
    addSample(startIdx + k, val * (1 - pan) * 1.4, val * pan * 1.4);
  }
}

function addNoiseBurst(startSec, durSec, amp, pan = 0.5, mode = "band") {
  const startIdx = Math.round(startSec * sampleRate);
  const len = Math.round(durSec * sampleRate);
  let prev = 0;
  for (let k = 0; k < len; k++) {
    const u = k / sampleRate;
    const raw = nextNoise();
    const hp = raw - prev;
    prev = raw;
    const s = mode === "hp" ? hp : raw * 0.6 + hp * 0.4;
    const env = Math.sin((k / Math.max(1, len)) * Math.PI);
    const val = s * env * amp;
    addSample(startIdx + k, val * (1 - pan) * 1.3, val * pan * 1.3);
  }
}

for (const cue of sfxCues) {
  const t0 = Number(cue.time) || 0;
  switch (cue.type) {
    case "switch_click":
      addNoiseBurst(t0, 0.025, 0.14, 0.5, "hp");
      addTone(t0, 0.04, 2400, 900, 0.14, 0.5, 45);
      break;
    case "low_battery":
      addTone(t0, 0.12, 520, 440, 0.09, 0.45, 14);
      addTone(t0 + 0.14, 0.16, 390, 310, 0.09, 0.55, 12);
      break;
    case "whoosh":
      addNoiseBurst(t0, 0.28, 0.075, 0.5, "band");
      addTone(t0, 0.28, 180, 520, 0.05, 0.5, 8);
      break;
    case "beam_pulse":
      addTone(t0, 0.35, 880, 1320, 0.07, 0.5, 9);
      addTone(t0 + 0.05, 0.3, 1320, 1760, 0.04, 0.6, 10);
      break;
    case "ping_triple":
      addTone(t0, 0.16, 1046.5, 1046.5, 0.06, 0.35, 16);
      addTone(t0 + 0.26, 0.16, 1174.66, 1174.66, 0.06, 0.5, 16);
      addTone(t0 + 0.52, 0.18, 1318.5, 1318.5, 0.065, 0.65, 14);
      break;
    case "warn_drop":
      addTone(t0, 0.32, 480, 175, 0.09, 0.5, 8);
      break;
    case "chime_pop":
      addTone(t0, 0.32, 523.25, 523.25, 0.055, 0.4, 9);
      addTone(t0 + 0.06, 0.32, 659.25, 659.25, 0.055, 0.5, 9);
      addTone(t0 + 0.12, 0.36, 783.99, 783.99, 0.06, 0.6, 8);
      break;
    case "crunch_warn":
      addTone(t0, 0.22, 165, 72, 0.13, 0.5, 12);
      addNoiseBurst(t0, 0.09, 0.06, 0.5, "band");
      break;
    case "sparkle":
      addTone(t0, 0.22, 784, 784, 0.045, 0.35, 12);
      addTone(t0 + 0.07, 0.22, 987.77, 987.77, 0.045, 0.45, 12);
      addTone(t0 + 0.14, 0.25, 1174.66, 1174.66, 0.05, 0.55, 11);
      addTone(t0 + 0.21, 0.32, 1567.98, 1567.98, 0.055, 0.65, 9);
      break;
    case "shield_ding":
      addTone(t0, 0.45, 659.25, 659.25, 0.07, 0.45, 7);
      addTone(t0 + 0.02, 0.45, 987.77, 987.77, 0.05, 0.55, 7);
      break;
    case "success_fanfare":
      addTone(t0, 0.45, 523.25, 523.25, 0.05, 0.38, 6);
      addTone(t0 + 0.08, 0.45, 659.25, 659.25, 0.05, 0.46, 6);
      addTone(t0 + 0.16, 0.50, 783.99, 783.99, 0.055, 0.54, 6);
      addTone(t0 + 0.24, 0.60, 1046.5, 1046.5, 0.065, 0.62, 5);
      break;
    case "cart_pop":
      addTone(t0, 0.14, 587.33, 1174.66, 0.11, 0.5, 16);
      addTone(t0 + 0.09, 0.26, 1318.5, 1318.5, 0.065, 0.6, 10);
      break;
    default:
      addTone(t0, 0.15, 880, 880, 0.05, 0.5, 14);
  }
}

// Write 48kHz 16-bit Stereo RIFF/WAVE
const dataBytes = totalSamples * channels * 2;
const outBuf = Buffer.allocUnsafe(44 + dataBytes);
outBuf.write("RIFF", 0);
outBuf.writeUInt32LE(36 + dataBytes, 4);
outBuf.write("WAVE", 8);
outBuf.write("fmt ", 12);
outBuf.writeUInt32LE(16, 16);
outBuf.writeUInt16LE(1, 20);
outBuf.writeUInt16LE(channels, 22);
outBuf.writeUInt32LE(sampleRate, 24);
outBuf.writeUInt32LE(sampleRate * channels * 2, 28);
outBuf.writeUInt16LE(channels * 2, 32);
outBuf.writeUInt16LE(16, 34);
outBuf.write("data", 36);
outBuf.writeUInt32LE(dataBytes, 40);

for (let i = 0; i < totalSamples; i++) {
  const l = Math.tanh(mixL[i]);
  const r = Math.tanh(mixR[i]);
  const off = 44 + i * 4;
  outBuf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(l * 32000))), off);
  outBuf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(r * 32000))), off + 2);
}

fs.writeFileSync(outPath, outBuf);
console.log(`Generated SFX+BGM ${outPath}: ${duration.toFixed(2)}s (${sfxCues.length} cues)`);
