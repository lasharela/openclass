import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The scene at `at` seconds and its `## <scene-id>` section of script.md. */
export function questionContext(home, slug, lesson, at) {
  const dir = join(home, slug, "lessons", lesson);
  let scenes = [];
  try { scenes = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")).scenes ?? []; } catch {}
  const s = scenes.find((x) => at >= x.start && at < x.end) ?? scenes.at(-1);
  if (!s) return { scene: null, sceneAt: null, script: "" };
  return { scene: s.id, sceneAt: Math.round(Math.max(0, Math.min(at, s.end) - s.start) * 10) / 10, script: section(dir, s.id) };
}

/** The narration of scene `id`: its `## <id>` section of the lesson's script.md ("" when none). */
export function section(dir, id) {
  const f = join(dir, "script.md");
  if (!existsSync(f)) return "";
  const parts = readFileSync(f, "utf8").split(/^## +/m);
  const hit = parts.find((p) => p.split("\n")[0].trim() === id);
  return hit ? hit.split("\n").slice(1).join("\n").trim() : "";
}
