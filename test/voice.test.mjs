import { describe, it, expect, vi, afterEach } from "vitest";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLesson } from "../engine/build.mjs";
import { section } from "../core/context.mjs";
import { readWav, voiceLesson, ENGINES, LEAD, TAIL, GEMINI_TTS_MODEL, GEMINI_CHECK_MODEL } from "../engine/voice.mjs";

const RATE = 24000;
/** A fake voice: one second of tone per 10 characters, so lengths are predictable. */
const fakeSynth = () => {
  const calls = [];
  const synth = async (text) => {
    calls.push(text);
    const n = Math.round((text.length / 10) * RATE);
    return { audio: Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 10)), rate: RATE };
  };
  return { synth, calls };
};

const fresh = () => {
  const tmp = mkdtempSync(join(tmpdir(), "oc-voice-"));
  cpSync("examples/lora-math", tmp, { recursive: true });
  return join(tmp, "lessons/01-math-tour");
};
const project = (dir) => JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
const script = (dir) => readFileSync(join(dir, "script.md"), "utf8");

describe("voice", () => {
  it("voices every scene, mixes one lesson track and writes captions", async () => {
    const dir = fresh();
    await buildLesson(dir);
    const { synth, calls } = fakeSynth();
    const r = await voiceLesson(dir, { synth });
    const p = project(dir);

    expect(r.voiced).toEqual(["formula", "spectrum", "grid", "landscape", "outer"]);
    expect(calls).toHaveLength(5);
    expect(p.audio).toBe("voice.wav");
    for (const s of p.scenes) expect(existsSync(join(dir, "scenes", s.id, "voice.wav"))).toBe(true);

    const track = readWav(join(dir, "voice.wav"));
    expect(track.rate).toBe(RATE);
    expect(track.audio.length / RATE).toBeCloseTo(p.duration, 1);

    const { lines } = JSON.parse(readFileSync(join(dir, "timing.json"), "utf8"));
    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const l of lines) {
      const s = p.scenes.find((x) => l.start >= x.start && l.start < x.end);
      expect(s, l.text).toBeTruthy();
      expect(l.end).toBeLessThanOrEqual(s.end);
      expect(l.end).toBeGreaterThan(l.start);
    }
    expect(lines[0].start).toBeCloseTo(LEAD, 3);
  }, 120_000);

  it("lengthens a scene whose voice outlasts its animation, and build keeps it", async () => {
    const dir = fresh();
    await buildLesson(dir);
    const long = "This narration is far too long for the formula scene. ".repeat(4).trim();
    writeFileSync(join(dir, "script.md"), script(dir).replace(/## formula\n[^\n]+/, `## formula\n${long}`));
    const { synth } = fakeSynth();
    await voiceLesson(dir, { synth });
    const want = long.length / 10 + LEAD + TAIL;
    const f = project(dir).scenes.find((s) => s.id === "formula");
    expect(f.end - f.start).toBeCloseTo(want, 2);

    await buildLesson(dir, { scene: "formula" });
    const again = project(dir).scenes.find((s) => s.id === "formula");
    expect(again.end - again.start).toBeCloseTo(want, 2);
    expect(project(dir).audio).toBe("voice.wav");
  }, 120_000);

  it("re-voices only scenes whose text or voice changed", async () => {
    const dir = fresh();
    await buildLesson(dir);
    await voiceLesson(dir, fakeSynth());
    const second = fakeSynth();
    expect((await voiceLesson(dir, second)).voiced).toEqual([]);
    expect(second.calls).toEqual([]);

    writeFileSync(join(dir, "script.md"), script(dir).replace(/## grid\n[^\n]+/, "## grid\nA new line for the grid."));
    const third = fakeSynth();
    expect((await voiceLesson(dir, third)).voiced).toEqual(["grid"]);
    expect(third.calls).toEqual(["A new line for the grid."]);

    const fourth = fakeSynth();
    expect((await voiceLesson(dir, { ...fourth, voice: "am_michael" })).voiced).toHaveLength(5);
  }, 120_000);

  it("voices one scene when asked, and skips scenes with no narration", async () => {
    const dir = fresh();
    await buildLesson(dir);
    writeFileSync(join(dir, "script.md"), script(dir).replace(/## outer\n[^\n]+\n?/, ""));
    const { synth } = fakeSynth();
    expect((await voiceLesson(dir, { synth, scene: "spectrum" })).voiced).toEqual(["spectrum"]);
    const all = await voiceLesson(dir, { synth });
    expect(all.voiced).toEqual(["formula", "grid", "landscape"]);
    expect(all.silent).toEqual(["outer"]);
    await expect(voiceLesson(dir, { synth, scene: "nope" })).rejects.toThrow(/no scene "nope"/);
  }, 120_000);
  it("re-voices when the engine or style changes, and takes them from project.json", async () => {
    const dir = fresh();
    await buildLesson(dir);
    await voiceLesson(dir, fakeSynth());
    const meta = JSON.parse(readFileSync(join(dir, "scenes/grid/voice.json"), "utf8"));
    expect(meta).toMatchObject({ engine: "kokoro", voice: ENGINES.kokoro.voice });
    expect(meta).not.toHaveProperty("style");

    const styled = fakeSynth();
    expect((await voiceLesson(dir, { ...styled, style: "calm" })).voiced).toHaveLength(5);
    expect(JSON.parse(readFileSync(join(dir, "scenes/grid/voice.json"), "utf8")).style).toBe("calm");

    writeFileSync(join(dir, "project.json"), JSON.stringify({ ...project(dir), voice: { engine: "other", name: "Kira", style: "calm" } }));
    const seen = [];
    const synth = async (text, voice, style) => { seen.push([voice, style]); return fakeSynth().synth(text); };
    expect((await voiceLesson(dir, { synth })).voiced).toHaveLength(5);
    expect(seen[0]).toEqual(["Kira", "calm"]);
    expect(JSON.parse(readFileSync(join(dir, "scenes/grid/voice.json"), "utf8"))).toMatchObject({ engine: "other", voice: "Kira", style: "calm" });
    expect((await voiceLesson(dir, fakeSynth())).voiced).toEqual([]);

    // Clips recorded before engines were named count as Kokoro's.
    const f = join(dir, "scenes/grid/voice.json");
    const { engine, style, ...old } = JSON.parse(readFileSync(f, "utf8"));
    writeFileSync(f, JSON.stringify({ ...old, voice: ENGINES.kokoro.voice }));
    writeFileSync(join(dir, "project.json"), JSON.stringify({ ...project(dir), voice: undefined }));
    expect((await voiceLesson(dir, { ...fakeSynth(), scene: "grid" })).kept).toEqual(["grid"]);
  }, 120_000);

  it("refuses an unknown engine before touching the lesson", async () => {
    const dir = fresh();
    await buildLesson(dir);
    const before = readFileSync(join(dir, "project.json"), "utf8");
    await expect(voiceLesson(dir, { engine: "nope" })).rejects.toThrow(/unknown engine "nope"\. Engines: kokoro/);
    writeFileSync(join(dir, "project.json"), JSON.stringify({ ...JSON.parse(before), voice: { engine: "nope" } }));
    await expect(voiceLesson(dir)).rejects.toThrow(/unknown engine "nope"/);
    expect(existsSync(join(dir, "scenes/grid/voice.wav"))).toBe(false);
  }, 120_000);
});

describe("mixing", () => {
  it("mixes scenes recorded at different rates into one track", async () => {
    const dir = fresh();
    await buildLesson(dir);
    await voiceLesson(dir, fakeSynth());
    // Re-record one scene at 22.05 kHz, as Piper does.
    const slow = async (text) => ({ audio: new Float32Array(Math.round((text.length / 10) * 22050)).fill(0.25), rate: 22050 });
    slow.dispose = () => {};
    writeFileSync(join(dir, "script.md"), script(dir).replace(/## grid\n([^\n]+)/, "## grid\n$1 Again."));
    await voiceLesson(dir, { synth: slow, scene: "grid" });
    const p = project(dir), track = readWav(join(dir, "voice.wav"));
    expect(track.rate).toBe(RATE);
    expect(track.audio.length / RATE).toBeCloseTo(p.duration, 1);
    const g = p.scenes.find((s) => s.id === "grid");
    expect(track.audio[Math.round((g.start + LEAD + 0.5) * RATE)]).toBeCloseTo(0.25, 2);
  }, 120_000);
});

/** A fake Gemini API: TTS answers with `seconds` of tone, the check model answers with `heard`. Records each call. */
const fakeGemini = ({ seconds = 1, heard = () => "ok" } = {}) => {
  const calls = [];
  const pcm = Buffer.alloc(Math.round(seconds * RATE) * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 10)), i * 2);
  const fetch = vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, key: init.headers["x-goog-api-key"], body });
    const json = url.includes(GEMINI_TTS_MODEL)
      ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: `audio/L16;codec=pcm;rate=${RATE}`, data: pcm.toString("base64") } }] } }] }
      : { candidates: [{ content: { parts: [{ text: heard(calls.filter((c) => c.url.includes(GEMINI_CHECK_MODEL)).length) }] } }] };
    return { ok: true, status: 200, json: async () => json };
  });
  return { fetch, calls };
};

describe("voice engines", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("gemini: plain text without a style, key in a header, no check", async () => {
    const dir = fresh();
    await buildLesson(dir);
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const g = fakeGemini({ seconds: 2 });
    vi.stubGlobal("fetch", g.fetch);
    await voiceLesson(dir, { scene: "formula", engine: "gemini", voice: "Kira" });
    expect(g.calls).toHaveLength(1);
    const [c] = g.calls;
    expect(c.url).toContain(`${GEMINI_TTS_MODEL}:generateContent`);
    expect(c.url).not.toContain("test-key");
    expect(c.key).toBe("test-key");
    expect(c.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Kira");
    expect(c.body.contents[0].parts[0].text).toBe(section(dir, "formula"));
    const v = JSON.parse(readFileSync(join(dir, "scenes/formula/voice.json"), "utf8"));
    expect(v).toMatchObject({ engine: "gemini", voice: "Kira", seconds: 2 });
    expect(readWav(join(dir, "scenes/formula/voice.wav")).rate).toBe(RATE);
  }, 120_000);

  it("gemini: a style goes in as director's notes, and a recording that speaks them is made again", async () => {
    const dir = fresh();
    await buildLesson(dir);
    vi.stubEnv("GEMINI_API_KEY", "k");
    // The first recording "reads the notes aloud", the second does not.
    const g = fakeGemini({ heard: (n) => (n === 1 ? "Style: read calmly. Only speak the transcript." : "the narration") });
    vi.stubGlobal("fetch", g.fetch);
    await voiceLesson(dir, { scene: "formula", engine: "gemini", voice: "Kira", style: "Read calmly and clearly." });
    const tts = g.calls.filter((c) => c.url.includes(GEMINI_TTS_MODEL));
    expect(tts).toHaveLength(2);
    expect(g.calls.filter((c) => c.url.includes(GEMINI_CHECK_MODEL))).toHaveLength(2);
    const prompt = tts[0].body.contents[0].parts[0].text;
    expect(prompt).toMatch(/### DIRECTOR'S NOTES\nStyle: Read calmly and clearly\./);
    expect(prompt.endsWith(`#### TRANSCRIPT\n${section(dir, "formula")}`)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "scenes/formula/voice.json"), "utf8")).style).toBe("Read calmly and clearly.");
  }, 120_000);

  it("gemini: no key, or a quota error, stops with a clear message", async () => {
    const dir = fresh();
    await buildLesson(dir);
    vi.stubEnv("GEMINI_API_KEY", "");
    await expect(voiceLesson(dir, { scene: "formula", engine: "gemini" })).rejects.toThrow(/needs GEMINI_API_KEY/);
    vi.stubEnv("GEMINI_API_KEY", "k");
    const fetch = vi.fn(async () => ({ ok: false, status: 429, statusText: "Too Many Requests", json: async () => ({ error: { message: "Quota exceeded" } }) }));
    vi.stubGlobal("fetch", fetch);
    await expect(voiceLesson(dir, { scene: "formula", engine: "gemini" })).rejects.toThrow(/429 Quota exceeded/);
    expect(fetch).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("piper: runs the piper program with the text on stdin and a voice by name", async () => {
    const dir = fresh();
    await buildLesson(dir);
    const home = mkdtempSync(join(tmpdir(), "oc-piper-test-"));
    // A fake piper: reads stdin, writes one second of silence per 10 characters to -f, records its arguments.
    const bin = join(home, "piper");
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require("fs"), a = process.argv.slice(2);
if (a[0] === "--help") process.exit(0);
const text = fs.readFileSync(0, "utf8"), n = Math.round(text.length / 10 * 22050), b = Buffer.alloc(44 + n * 2);
b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28);
b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
fs.writeFileSync(a[a.indexOf("-f") + 1], b);
fs.writeFileSync(${JSON.stringify(join(home, "args.json"))}, JSON.stringify({ a, text }));
`);
    chmodSync(bin, 0o755);
    const model = join(home, "voices", "xx_test.onnx");
    mkdirSync(join(home, "voices"));
    writeFileSync(model, "fake");
    vi.stubEnv("OPENCLASS_PIPER", bin);
    await voiceLesson(dir, { scene: "formula", engine: "piper", voice: model });
    const { a, text } = JSON.parse(readFileSync(join(home, "args.json"), "utf8"));
    expect(a.slice(0, 2)).toEqual(["-m", model]);
    expect(text).toBe(section(dir, "formula"));
    const v = JSON.parse(readFileSync(join(dir, "scenes/formula/voice.json"), "utf8"));
    expect(v).toMatchObject({ engine: "piper", voice: model });
    expect(v.seconds).toBeCloseTo(text.length / 10, 1);
    await expect(voiceLesson(dir, { scene: "formula", engine: "piper", voice: "no_such-voice" })).rejects.toThrow(/no Piper voice "no_such-voice"/);
  }, 120_000);

  it("piper: a missing program says how to install it", async () => {
    const dir = fresh();
    await buildLesson(dir);
    vi.stubEnv("OPENCLASS_PIPER", "/nonexistent/piper");
    await expect(voiceLesson(dir, { scene: "formula", engine: "piper" })).rejects.toThrow(/pipx install piper-tts/);
  }, 120_000);
});

describe("narration timing", () => {
  const SAID = "First the root signs. Then the issuing CA signs. Last the device gets its certificate.";
  /** A scene that times itself with narration() and writes its numbers next to its lottie.json. */
  const timedLesson = (phrase = "Last the device") => {
    const dir = fresh();
    const p = project(dir);
    p.scenes.push({ id: "timed", start: 0, end: 0 });
    writeFileSync(join(dir, "project.json"), JSON.stringify(p));
    writeFileSync(join(dir, "script.md"), `${script(dir)}\n## timed\n${SAID}\n`);
    mkdirSync(join(dir, "scenes/timed"), { recursive: true });
    writeFileSync(join(dir, "scenes/timed/build.mjs"), `import { doc, write, fonts, text, pop, narration } from "openclass/kit";
import { writeFileSync } from "node:fs";
await fonts();
const { at, frames, voiced } = narration(import.meta.url);
const beat = at(${JSON.stringify(phrase)});
write(doc({ name: "timed", frames, layers: [text({ name: "Device", str: "Device", motion: [pop(beat)] })] }), import.meta.url);
writeFileSync(new URL("beats.json", import.meta.url), JSON.stringify({ frames, beat, voiced }));
`);
    return dir;
  };
  const beats = (dir) => JSON.parse(readFileSync(join(dir, "scenes/timed/beats.json"), "utf8"));
  const fps = 30, i = SAID.indexOf("Last the device");

  it("estimates before voicing, then follows the recording after voice + build", async () => {
    const dir = timedLesson();
    expect((await buildLesson(dir)).failed).toEqual([]);
    let b = beats(dir);
    expect(b.voiced).toBe(false);
    expect(b.frames).toBe(Math.ceil((LEAD + SAID.length / 15 + TAIL) * fps));

    await voiceLesson(dir, fakeSynth());          // the fake speaks 10 characters a second
    expect((await buildLesson(dir)).failed).toEqual([]);
    b = beats(dir);
    expect(b.voiced).toBe(true);
    const secs = SAID.length / 10;
    expect(b.frames).toBe(Math.ceil((LEAD + secs + TAIL) * fps));
    expect(b.beat).toBe(Math.round((LEAD + (secs * i) / SAID.length) * fps));
    const slot = project(dir).scenes.find((s) => s.id === "timed");
    expect(slot.end - slot.start).toBeCloseTo(b.frames / fps, 2);   // the scene's slot is its own length
  }, 120_000);

  it("a phrase that is not in the narration fails the build", async () => {
    const dir = timedLesson("Lsat the device");
    const r = await buildLesson(dir, { scene: "timed" });
    expect(r.failed.map((f) => f.id)).toEqual(["timed"]);
    expect(r.failed[0].error).toMatch(/"Lsat the device" is not in the narration of scene "timed"/);
  }, 120_000);
});
