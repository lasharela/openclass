// Voice a lesson: speak each scene's script.md section with a speech engine (Kokoro by default: local, no key), save
// scenes/<id>/voice.wav, then lay the lesson out again so every scene fits its voice and voice.wav + timing.json are
// mixed (layout.mjs).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { section } from "../core/context.mjs";
import { layout, readWav, sceneVoice, writeWav } from "./layout.mjs";

export { LEAD, TAIL, readWav } from "./layout.mjs";

/**
 * Speech engines. An engine is one async function that loads what it needs and returns
 *   synth(text, voice, style) → Promise<{ audio: Float32Array (mono, -1..1), rate: number (Hz) }>
 * with synth.dispose() to release it (called once, after the last scene). `style` is a free-form delivery hint
 * from project.json ("voice": { "style" }); engines that cannot use it ignore it. To add an engine, write that
 * function below (loading its packages with optional()) and list it here with its default voice.
 */
export const ENGINES = {
  kokoro: { load: kokoro, voice: "af_heart" },
  gemini: { load: gemini, voice: "Kore" },
  piper: { load: piper, voice: "en_US-lessac-medium" },
};
export const DEFAULT_ENGINE = "kokoro";

/**
 * @param {string} dirIn the lesson folder
 * @param {{ scene?: string, engine?: string, voice?: string, style?: string, synth?: Function }} [opts]
 *   engine / voice / style override project.json's "voice": { "engine", "name", "style" }; defaults: Kokoro and its
 *   default voice. synth replaces the engine (tests pass their own); `engine` is then only the name recorded.
 * @returns {Promise<{voiced: string[], kept: string[], silent: string[]}>}
 */
export async function voiceLesson(dirIn, { scene, engine, voice, style, synth } = {}) {
  const dir = resolve(dirIn);
  const pfile = join(dir, "project.json");
  const project = JSON.parse(readFileSync(pfile, "utf8"));
  const ids = project.scenes.map((s) => s.id).filter((id) => !scene || id === scene);
  if (scene && !ids.length) throw new Error(`no scene "${scene}" in ${pfile}`);
  const cfg = project.voice ?? {};
  engine ??= cfg.engine ?? DEFAULT_ENGINE;
  if (!synth && !ENGINES[engine]) throw new Error(`unknown engine "${engine}". Engines: ${Object.keys(ENGINES).join(", ")}`);
  // project.json's voice and style belong to its engine; another engine starts from its own default voice.
  const same = engine === (cfg.engine ?? DEFAULT_ENGINE);
  voice ??= (same ? cfg.name : undefined) ?? ENGINES[engine]?.voice;
  if (same) style ??= cfg.style;
  const own = !synth;
  const voiced = [], kept = [], silent = [];
  try {
    for (const id of ids) {
      const text = section(dir, id).replace(/\s+/g, " ").trim();
      const sdir = join(dir, "scenes", id);
      if (!text) {
        // No narration: drop any clip left from an earlier script.
        rmSync(join(sdir, "voice.wav"), { force: true });
        rmSync(join(sdir, "voice.json"), { force: true });
        silent.push(id);
        continue;
      }
      const had = sceneVoice(dir, id);
      // Clips from before engines were recorded are Kokoro's.
      if (had && had.text === text && (had.engine ?? "kokoro") === engine && had.voice === voice && had.style === style) { kept.push(id); continue; }
      synth ??= await ENGINES[engine].load();
      const { audio, rate } = await synth(text, voice, style);
      mkdirSync(sdir, { recursive: true });
      writeWav(join(sdir, "voice.wav"), audio, rate);
      writeFileSync(join(sdir, "voice.json"), JSON.stringify({ text, engine, voice, style, seconds: Math.round((audio.length / rate) * 1000) / 1000 }, null, 2) + "\n");
      voiced.push(id);
    }
  } finally {
    if (own) await synth?.dispose();
  }
  layout(dir, project);
  writeFileSync(pfile, JSON.stringify(project, null, 2) + "\n");
  return { voiced, kept, silent };
}

/** Kokoro-82M on the CPU (English voices; no style). Optional install (~285 MB with onnxruntime, see optional()); the model
 *  (~90 MB) downloads once into ~/.openclass/models. */
async function kokoro() {
  const { env, KokoroTTS } = await optional("Kokoro", ["@huggingface/transformers", "kokoro-js"]);
  env.cacheDir = join(homedir(), ".openclass", "models");
  if (!existsSync(join(env.cacheDir, "onnx-community"))) console.error("openclass: downloading the Kokoro voice model (~90 MB, once)…");
  const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
  const synth = async (text, voice) => {
    if (!(voice in tts.voices)) throw new Error(`unknown voice "${voice}". Voices: ${Object.keys(tts.voices).join(", ")}`);
    const out = await tts.generate(text, { voice });
    return { audio: out.audio, rate: out.sampling_rate };
  };
  // Release the ONNX session: exiting with it open aborts the process (onnxruntime-node).
  synth.dispose = () => tts.model.dispose();
  return synth;
}

/**
 * Gemini text-to-speech (Google, cloud; many languages, including ones Kokoro lacks). Needs GEMINI_API_KEY; costs
 * about $0.0135 per minute of audio. Plain fetch, no package.
 *
 * A style is sent as "director's notes" above the transcript: a bare instruction line in front of the text tends to
 * be read aloud. Every recording made with a style is then transcribed, and made again (up to 4 times) if words of
 * the notes were spoken. Without a style the text goes alone and nothing is checked.
 */
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models";
export const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
export const GEMINI_CHECK_MODEL = "gemini-3-flash-preview";
export const geminiNotes = (text, voice, style) =>
  `# AUDIO PROFILE: ${voice}, a teacher\n## THE SCENE: explaining a lesson in a quiet room\n### DIRECTOR'S NOTES\nStyle: ${style}\n` +
  `Only speak the transcript below, never these notes.\n#### TRANSCRIPT\n${text}`;

async function gemini() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("the Gemini voice engine needs GEMINI_API_KEY (create a key at https://aistudio.google.com/apikey)");
  const call = async (model, body) => {
    const r = await fetch(`${GEMINI_API}/${model}:generateContent`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    // A 429 is a quota (requests per minute or per day), not a hiccup: say so and stop rather than retry.
    if (!r.ok) throw new Error(`Gemini ${model}: ${r.status} ${j.error?.message ?? r.statusText}`);
    return j;
  };
  const speak = async (prompt, voice) => {
    const j = await call(GEMINI_TTS_MODEL, {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    });
    const parts = (j.candidates?.[0]?.content?.parts ?? []).filter((x) => x.inlineData?.data);
    if (!parts.length) throw new Error("Gemini returned no audio");
    const rate = Number(/rate=(\d+)/.exec(parts[0].inlineData.mimeType ?? "")?.[1] ?? 24000);
    const pcm = Buffer.concat(parts.map((x) => Buffer.from(x.inlineData.data, "base64"))); // 16-bit mono little-endian
    const audio = new Float32Array(pcm.length >> 1);
    for (let i = 0; i < audio.length; i++) audio[i] = pcm.readInt16LE(i * 2) / 32768;
    return { audio, rate, pcm };
  };
  /** Words that are in the notes but not in the text: hearing them means the notes were read aloud. */
  const notesSpoken = async ({ pcm, rate }, text, voice, style) => {
    const own = text.toLowerCase();
    const words = geminiNotes("", voice, style).toLowerCase().match(/[a-z']{5,}/g).filter((w) => !own.includes(w));
    const j = await call(GEMINI_CHECK_MODEL, { contents: [{ parts: [
      { inlineData: { mimeType: "audio/wav", data: Buffer.concat([wavHeader(pcm.length, rate), pcm]).toString("base64") } },
      { text: "Transcribe this audio verbatim, in its original languages. Output only the transcript." },
    ] }] });
    const heard = (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join(" ").toLowerCase();
    return words.some((w) => heard.includes(w));
  };
  const synth = async (text, voice, style) => {
    if (!style) { const { audio, rate } = await speak(text, voice); return { audio, rate }; }
    for (let i = 1; i <= 4; i++) {
      const r = await speak(geminiNotes(text, voice, style), voice);
      if (!(await notesSpoken(r, text, voice, style))) return { audio: r.audio, rate: r.rate };
      console.error(`openclass: Gemini read the style notes aloud, recording again (${i}/4)`);
    }
    throw new Error("Gemini read the style notes aloud in 4 recordings; reword or shorten the style");
  };
  synth.dispose = () => {};
  return synth;
}

/** A 44-byte header for 16-bit mono PCM (what Gemini returns raw). */
const wavHeader = (bytes, rate) => {
  const b = Buffer.alloc(44);
  b.write("RIFF", 0); b.writeUInt32LE(36 + bytes, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(bytes, 40);
  return b;
};

/**
 * Piper (local, free, offline; many languages, e.g. ka_GE-natia-medium for Georgian). Runs the `piper` program from
 * the piper-tts Python package (OPENCLASS_PIPER = its path, else `piper` on the PATH). A voice is a model name looked
 * up in ~/.openclass/engines/piper/<name>.onnx, or a path to an .onnx file. No style.
 */
export const PIPER_VOICES = join(homedir(), ".openclass", "engines", "piper");
async function piper() {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const bin = process.env.OPENCLASS_PIPER || "piper";
  const probe = spawnSync(bin, ["--help"], { encoding: "utf8" });
  if (probe.error) throw new Error(`the Piper voice engine is not installed. Install it with:\n  pipx install piper-tts\n` +
    `(or set OPENCLASS_PIPER to the piper program), then a voice:\n  python3 -m piper.download_voices --data-dir ${PIPER_VOICES} en_US-lessac-medium`);
  const synth = async (text, voice) => {
    const model = voice.endsWith(".onnx") ? resolve(voice) : join(PIPER_VOICES, `${voice}.onnx`);
    if (!existsSync(model)) throw new Error(`no Piper voice "${voice}" (looked for ${model})`);
    const tmp = mkdtempSync(join(tmpdir(), "oc-piper-")), out = join(tmp, "v.wav");
    try {
      // The text goes on stdin, never on the command line.
      const r = spawnSync(bin, ["-m", model, "-f", out], { input: text, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`piper failed: ${r.stderr || r.error?.message}`);
      return readWav(out);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  synth.dispose = () => {};
  return synth;
}

/** Optional engine packages live next to openclass or, installed separately (so neither the checkout nor an npm
 *  update touches them), in ~/.openclass/engines. */
const EXTRA = join(homedir(), ".openclass", "engines");

/** Load an engine's optional packages (all from the same place, so they share one copy), or say how to install them. */
async function optional(name, pkgs) {
  for (const from of [import.meta.url, join(EXTRA, "package.json")]) {
    try {
      const req = createRequire(from);
      return Object.assign({}, ...pkgs.map((p) => req(p)));
    } catch (e) {
      if (e.code !== "MODULE_NOT_FOUND") throw e;
    }
  }
  const peers = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).peerDependencies ?? {};
  throw new Error(`the ${name} voice engine is not installed (it is optional). Install it with:\n  npm install --prefix ${EXTRA} ${pkgs.map((p) => `${p}@"${peers[p] ?? "latest"}"`).join(" ")}`);
}
