// Lay a lesson's scenes out back to back, and when scenes are voiced, fit each slot to its voice and mix one
// lesson track (voice.wav) with captions (timing.json). Shared by `openclass build` and `openclass voice`.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Seconds of quiet before a scene's voice starts, and after it ends before the next scene. */
export const LEAD = 0.4;
export const TAIL = 0.9;

const round = (x) => Math.round(x * 1000) / 1000;

/** The scene's voice record ({ text, voice, seconds }) when its clip exists, else null. */
export function sceneVoice(dir, id) {
  const meta = join(dir, "scenes", id, "voice.json");
  if (!existsSync(meta) || !existsSync(join(dir, "scenes", id, "voice.wav"))) return null;
  try { return JSON.parse(readFileSync(meta, "utf8")); } catch { return null; }
}

/** start/end of every scene: its lottie.json length (scenes without one keep their slot), or longer when its voice needs it. */
export function layout(dir, project) {
  let t = 0;
  for (const s of project.scenes) {
    let len = (s.end ?? 0) - (s.start ?? 0);
    try {
      const d = JSON.parse(readFileSync(join(dir, "scenes", s.id, "lottie.json"), "utf8"));
      len = (d.op - (d.ip ?? 0)) / (d.fr ?? 30);
    } catch {}
    const v = sceneVoice(dir, s.id);
    if (v) len = Math.max(len, v.seconds + LEAD + TAIL);
    s.start = round(t);
    s.end = round(t + Math.max(0, len));
    t = s.end;
  }
  project.duration = round(t);
  mix(dir, project);
}

/** Linear resampling, enough for speech. */
export function resample(audio, from, to) {
  if (from === to) return audio;
  const out = new Float32Array(Math.round((audio.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const x = (i * from) / to, j = Math.floor(x), f = x - j;
    out[i] = (audio[j] ?? 0) * (1 - f) + (audio[j + 1] ?? audio[j] ?? 0) * f;
  }
  return out;
}

/** One track for the lesson: each scene's clip at its start + LEAD. Captions split each scene's text into sentences. */
function mix(dir, project) {
  const voiced = project.scenes.map((s) => ({ s, v: sceneVoice(dir, s.id) })).filter((x) => x.v);
  if (!voiced.length) {
    // Only undo what voicing made; a lesson with its own audio keeps it.
    if (project.audio === "voice.wav") {
      project.audio = null;
      rmSync(join(dir, "voice.wav"), { force: true });
      rmSync(join(dir, "timing.json"), { force: true });
    }
    return;
  }
  const clips = voiced.map(({ s, v }) => ({ s, v, wav: readWav(join(dir, "scenes", s.id, "voice.wav")) }));
  const rate = clips[0].wav.rate;
  const out = new Float32Array(Math.round(project.duration * rate));
  const lines = [];
  for (const { s, v, wav } of clips) {
    // Engines record at different rates (Kokoro and Gemini 24 kHz, Piper 22.05 kHz): bring each clip to the first one's.
    const audio = resample(wav.audio, wav.rate, rate);
    const at = s.start + LEAD;
    out.set(audio.subarray(0, Math.max(0, out.length - Math.round(at * rate))), Math.round(at * rate));
    const sentences = v.text.split(/(?<=[.!?])\s+/).filter(Boolean);
    const chars = sentences.reduce((n, x) => n + x.length, 0);
    let t = at;
    for (const text of sentences) {
      const len = (text.length / chars) * v.seconds;
      lines.push({ text, start: round(t), end: round(Math.min(t + len, s.end)) });
      t += len;
    }
  }
  writeWav(join(dir, "voice.wav"), out, rate);
  writeFileSync(join(dir, "timing.json"), JSON.stringify({ lines }, null, 2) + "\n");
  project.audio = "voice.wav";
}

/** Mono 16-bit PCM WAV. */
export function writeWav(file, audio, rate) {
  const b = Buffer.alloc(44 + audio.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + audio.length * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(audio.length * 2, 40);
  for (let i = 0; i < audio.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, audio[i])) * 32767), 44 + i * 2);
  writeFileSync(file, b);
}

/** Read a WAV written by writeWav. */
export function readWav(file) {
  const b = readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.readUInt16LE(20) !== 1 || b.readUInt16LE(22) !== 1 || b.readUInt16LE(34) !== 16) {
    throw new Error(`${file}: not a mono 16-bit WAV`);
  }
  const n = b.readUInt32LE(40) / 2, audio = new Float32Array(n);
  for (let i = 0; i < n; i++) audio[i] = b.readInt16LE(44 + i * 2) / 32767;
  return { audio, rate: b.readUInt32LE(24) };
}
