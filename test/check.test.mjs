import { describe, it, expect } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLesson } from "../engine/check.mjs";
import { buildLesson } from "../engine/build.mjs";
import { stills } from "../engine/still.mjs";

const fresh = () => {
  const tmp = mkdtempSync(join(tmpdir(), "oc-chk-"));
  cpSync("examples/lora-math", tmp, { recursive: true });
  return join(tmp, "lessons/01-math-tour");
};
const pngSize = (f) => { const b = readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

describe("check and still", () => {
  it("the built example passes", async () => {
    const r = await checkLesson(fresh());
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  }, 60_000);

  it("a missing project font is a problem", async () => {
    const dir = fresh();
    const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
    p.fonts = p.fonts.filter((f) => f !== "Geist.ttf");
    writeFileSync(join(dir, "project.json"), JSON.stringify(p));
    const r = await checkLesson(dir, "formula");
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/font/);
  }, 60_000);

  it("a missing lottie.json is a problem, not a crash", async () => {
    const dir = fresh();
    const { rmSync } = await import("node:fs");
    rmSync(join(dir, "scenes/grid/lottie.json"));
    const r = await checkLesson(dir);
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/grid: missing lottie.json/);
  }, 60_000);

  it("stills writes 1920×1080 PNGs", async () => {
    const dir = fresh();
    const files = await stills(dir, "grid", [0, 120], { scale: 1 });
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(existsSync(f)).toBe(true);
      expect(pngSize(f)).toEqual([1920, 1080]);
    }
  }, 60_000);

  it("text its font can't draw is a problem; useSans picks a family that can, and the scene lists only that font", async () => {
    const dir = fresh();
    const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
    p.scenes.push({ id: "ka", start: 0, end: 0 });
    p.fonts.push("FiraGO-SemiBold.ttf");
    writeFileSync(join(dir, "project.json"), JSON.stringify(p));
    const scene = (sans) => {
      mkdirSync(join(dir, "scenes/ka"), { recursive: true });
      writeFileSync(join(dir, "scenes/ka/build.mjs"), `import { doc, write, fonts, text, useSans } from "openclass/kit";
await fonts();
${sans ? `useSans("${sans}");` : ""}
write(doc({ name: "ka", frames: 30, layers: [text({ name: "Title", str: "ნდობის ჯაჭვი", weight: 600 })] }), import.meta.url);
`);
    };
    scene(null);
    await buildLesson(dir, { scene: "ka" });
    let r = await checkLesson(dir, "ka");
    expect(r.problems.join("\n")).toMatch(/text "Title" uses characters Geist SemiBold doesn't have: ნ/);

    scene("FiraGO");
    await buildLesson(dir, { scene: "ka" });
    r = await checkLesson(dir, "ka");
    expect(r.problems).toEqual([]);
    const doc = JSON.parse(readFileSync(join(dir, "scenes/ka/lottie.json"), "utf8"));
    expect(doc.fonts.list.map((f) => f.fName)).toEqual(["FiraGO-SemiBold"]);
  }, 60_000);
});
