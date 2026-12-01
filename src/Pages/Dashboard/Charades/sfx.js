/*
 * Stage bleeps synthesised with WebAudio, no audio files. A silent no-op
 * when AudioContext is missing (jsdom, old browsers) or when muted.
 */

const MUTE_KEY = "charades-muted";
let ctx = null;
let muted = (() => {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
})();

const audio = () => {
  if (muted || typeof window === "undefined") return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    if (!ctx) ctx = new AC();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  } catch {
    return null;
  }
};

function tone(ac, { freq, to, start, dur, type = "sine", gain = 0.12 }) {
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, start + dur);
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(gain, start + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(g).connect(ac.destination);
  osc.start(start);
  osc.stop(start + dur + 0.03);
}

const SOUNDS = {
  start: (ac, t) => [523, 784].forEach((f, i) => tone(ac, { freq: f, start: t + i * 0.1, dur: 0.18, type: "triangle" })),
  got: (ac, t) => [659, 988].forEach((f, i) => tone(ac, { freq: f, start: t + i * 0.07, dur: 0.16, type: "triangle" })),
  skip: (ac, t) => tone(ac, { freq: 420, to: 260, start: t, dur: 0.16, type: "square", gain: 0.05 }),
  tick: (ac, t) => tone(ac, { freq: 1400, start: t, dur: 0.05, type: "square", gain: 0.03 }),
  timesUp: (ac, t) =>
    [392, 330, 262].forEach((f, i) => tone(ac, { freq: f, start: t + i * 0.16, dur: 0.3, type: "square", gain: 0.05 })),
};

export function play(name) {
  const ac = audio();
  const sound = SOUNDS[name];
  if (!ac || !sound) return;
  try {
    sound(ac, ac.currentTime + 0.01);
  } catch {
    /* a sound is never worth an error */
  }
}

export const isMuted = () => muted;

export function setMuted(next) {
  muted = Boolean(next);
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    /* private mode: the setting just won't stick */
  }
}
