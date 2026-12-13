// The ping siren, made with the Web Audio API (no sound files needed).
// Browsers only allow sound after the player has tapped the page once,
// so unlockAudio() runs on the first tap and the siren can play later.
let ctx = null;

export function unlockAudio() {
  try {
    // Safari 16.4+: play even when the iPhone's silent switch is on.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch { /* not supported */ }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!ctx) ctx = new AC();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  // A silent blip finishes unlocking on iOS.
  try {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start(0);
  } catch { /* ignore */ }
}

export const audioReady = () => !!ctx && ctx.state === 'running';

// The shared audio context (the walkie-talkie records and plays through it).
export function audioCtx() {
  if (!ctx) unlockAudio();
  return ctx;
}

// iPhone: recording needs 'play-and-record'; afterwards switch back so sound
// comes out of the loudspeaker even with the silent switch on.
export function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* not supported */ }
}

// The Arcade alarm: eight quick rising 8-bit notes, then a held high note.
const ARCADE = [523, 659, 784, 1047, 784, 1047, 1319, 1568];

function note(t, freq, dur, level) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + 0.003);
  g.gain.setValueAtTime(level, t + Math.max(0.003, dur - 0.02));
  g.gain.linearRampToValueAtTime(0, t + dur);
  const comp = ctx.createDynamicsCompressor();
  g.connect(comp).connect(ctx.destination);
  const o = ctx.createOscillator();
  o.type = 'square';
  o.frequency.setValueAtTime(freq, t);
  const og = ctx.createGain();
  og.gain.value = 0.8;
  o.connect(og).connect(g);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export function siren(volume = 1) {
  if (!ctx) return false;
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  const t = ctx.currentTime + 0.05;
  const level = 0.5 * volume;
  ARCADE.forEach((f, i) => note(t + i * 0.09, f, 0.08, level));
  note(t + 0.8, 1568, 0.5, level);
  return true;
}
