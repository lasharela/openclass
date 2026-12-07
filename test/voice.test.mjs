import { describe, it, expect } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLesson } from "../engine/build.mjs";
import { readWav, voiceLesson, ENGINES, LEAD, TAIL } from "../engine/voice.mjs";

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
