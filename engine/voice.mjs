// Voice a lesson: speak each scene's script.md section with a speech engine (Kokoro by default: local, no key), save
// scenes/<id>/voice.wav, then lay the lesson out again so every scene fits its voice and voice.wav + timing.json are
// mixed (layout.mjs).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { section } from "../core/context.mjs";
import { layout, sceneVoice, writeWav } from "./layout.mjs";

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
