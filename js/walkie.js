// Seeker walkie-talkie. Hold to talk; the clip goes to the other seekers only.
// Voice is recorded at 8 kHz and squeezed to 8 bits per sample (mu-law, like an
// old phone line), so a few seconds fit straight into the database with no
// audio files or extra servers. As a bonus it sounds like a real radio.
import { audioCtx, setAudioSession } from './audio.js';

const RATE = 8000;
const MU = 255;
export const MAX_MS = 8000;
const MIN_MS = 300;

let rec = null;

export const isRecording = () => !!rec;

// Starts the mic. Resolves once it is really listening. onLimit fires at MAX_MS.
export async function startTalk(onLimit) {
  if (rec) return;
  const ctx = audioCtx();
  if (!ctx || !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No microphone here'), { name: 'NotSupportedError' });
  setAudioSession('play-and-record');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (e) {
    setAudioSession('playback');
    throw e;
  }
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const chunks = [];
  node.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  src.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  rec = { stream, src, node, mute, chunks, inRate: ctx.sampleRate, at: performance.now() };
  rec.timer = setTimeout(() => onLimit?.(), MAX_MS);
}

// Stops the mic. Returns { d, ms } ready to send, or null if it was too short.
export function stopTalk() {
  if (!rec) return null;
  const r = rec;
  rec = null;
  clearTimeout(r.timer);
  try { r.node.disconnect(); r.src.disconnect(); r.mute.disconnect(); } catch { /* already gone */ }
  r.node.onaudioprocess = null;
  r.stream.getTracks().forEach((t) => t.stop());
  setAudioSession('playback');
  let n = 0;
  for (const c of r.chunks) n += c.length;
  const all = new Float32Array(n);
  let o = 0;
  for (const c of r.chunks) { all.set(c, o); o += c.length; }
  let pcm = downsample(all, r.inRate);
  if (pcm.length > (RATE * MAX_MS) / 1000) pcm = pcm.subarray(0, (RATE * MAX_MS) / 1000);
  if (pcm.length < (RATE * MIN_MS) / 1000) return null;
  return { d: encode(pcm), ms: Math.round((pcm.length / RATE) * 1000) };
}

export function cancelTalk() { stopTalk(); }

// Average blocks of samples down to 8 kHz, remove hum, and level the volume.
function downsample(input, inRate) {
  const ratio = inRate / RATE;
  const n = Math.floor(input.length / ratio);
  const out = new Float32Array(n);
  let prevIn = 0;
  let prevOut = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += input[j] || 0;
    const x = sum / (b - a);
    const y = x - prevIn + 0.995 * prevOut; // high-pass: removes DC and rumble
    prevIn = x;
    prevOut = y;
    out[i] = y;
    peak = Math.max(peak, Math.abs(y));
  }
  const gain = peak > 0.001 ? Math.min(6, 0.9 / peak) : 1;
  for (let i = 0; i < n; i++) out[i] *= gain;
  return out;
}

function encode(pcm) {
  const bytes = new Uint8Array(pcm.length);
  const k = Math.log1p(MU);
  for (let i = 0; i < pcm.length; i++) {
    const x = Math.max(-1, Math.min(1, pcm[i]));
    const y = Math.sign(x) * (Math.log1p(MU * Math.abs(x)) / k);
    bytes[i] = Math.round((y + 1) * 127.5);
  }
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function decode(b64) {
  const s = atob(b64);
  const out = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const y = s.charCodeAt(i) / 127.5 - 1;
    out[i] = (Math.sign(y) * (Math.pow(1 + MU, Math.abs(y)) - 1)) / MU;
  }
  return out;
}

function noiseBuffer(ctx, sec) {
  const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * sec), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// Radio static: a short hiss before and after the voice, like a real walkie.
function squelch(ctx, out, t, dur, level) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx, dur);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2200;
  bp.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(level, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(bp).connect(g).connect(out);
  src.start(t);
  src.stop(t + dur + 0.02);
}

// Plays a clip through a radio-style filter. Resolves when it has finished.
export function playClip(d, volume = 1) {
  const ctx = audioCtx();
  if (!ctx || !d) return Promise.resolve(false);
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  const pcm = decode(d);
  const sr = ctx.sampleRate;
  const ratio = sr / RATE;
  const n = Math.floor(pcm.length * ratio);
  const buf = ctx.createBuffer(1, n, sr);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < n; i++) {
    const x = i / ratio;
    const j = Math.floor(x);
    const a = pcm[j] || 0;
    const b = j + 1 < pcm.length ? pcm[j + 1] : a;
    ch[i] = a + (b - a) * (x - j);
  }
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 320;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3200;
  const drive = ctx.createWaveShaper();
  const curve = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; curve[i] = Math.tanh(2.2 * x) / Math.tanh(2.2); }
  drive.curve = curve;
  const out = ctx.createGain();
  out.gain.value = 0.85 * volume;
  out.connect(ctx.destination);
  hp.connect(lp).connect(drive).connect(out);
  const t = ctx.currentTime + 0.05;
  squelch(ctx, out, t, 0.14, 0.35);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(hp);
  src.start(t + 0.12);
  const end = t + 0.12 + buf.duration;
  squelch(ctx, out, end + 0.02, 0.22, 0.3);
  return new Promise((res) => setTimeout(() => res(true), (end - ctx.currentTime + 0.3) * 1000));
}
