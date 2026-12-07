// Build a lesson: run each scene's build.mjs (with the openclass module hook), then lay the scenes out back to back
// in project.json (see layout.mjs).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { layout } from "./layout.mjs";

const REGISTER = fileURLToPath(new URL("./register.mjs", import.meta.url));

function run(cwd, file) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, ["--import", REGISTER, file], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.stdout.resume();
    p.on("close", (code) => ok(code === 0 ? null : err.trim() || `exit ${code}`));
  });
}

/** @returns {Promise<{built: string[], failed: {id: string, error: string}[]}>} */
export async function buildLesson(dirIn, { scene } = {}) {
  const dir = resolve(dirIn);
  const pfile = join(dir, "project.json");
  const project = JSON.parse(readFileSync(pfile, "utf8"));
  const ids = project.scenes.map((s) => s.id).filter((id) => !scene || id === scene);
  if (scene && !ids.length) throw new Error(`no scene "${scene}" in ${pfile}`);
  const built = [], failed = [];
  for (const id of ids) {
    const file = join(dir, "scenes", id, "build.mjs");
    const error = existsSync(file) ? await run(join(dir, "scenes", id), file) : "missing build.mjs";
    if (error) failed.push({ id, error });
    else built.push(id);
  }
  layout(dir, project);
  writeFileSync(pfile, JSON.stringify(project, null, 2) + "\n");
  return { built, failed };
}
