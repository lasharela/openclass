// Validate a lesson's scenes against the player contract: lottie.json exists and parses, Skottie builds it,
// fr/ip/op/w/h match project.json and the scene's slot, fonts are bundled ones and have every character their text
// uses, layers are named and unique.
// The whole lesson (no scene given) also checks quiz.json when there is one.
import { canvasKit, loadLesson, loadScene } from "./lib.mjs";
import { readQuiz } from "../core/quiz.mjs";

/** @returns {Promise<{ok: boolean, problems: string[]}>} problems are "<scene>: <what>" */
export async function checkLesson(dir, only) {
  const ck = await canvasKit();
  const { project, fonts } = loadLesson(dir);
  const [W, H] = project.size ?? [1920, 1080];
  const fps = project.fps ?? 30;
  const families = new Set(Object.values(fonts).map((buf) => familyName(buf)).filter(Boolean));
  // One typeface per family, to ask which characters it can draw (Skottie draws boxes for the others).
  const faces = new Map();
  for (const buf of Object.values(fonts)) {
    const fam = familyName(buf);
    if (fam && !faces.has(fam)) faces.set(fam, ck.Typeface.MakeTypefaceFromData(buf));
  }
  const problems = [];
  const scenes = (project.scenes ?? []).filter((s) => !only || s.id === only);
  if (only && !scenes.length) problems.push(`${only}: no such scene in project.json`);
  for (const def of scenes) {
    const p = (m) => problems.push(`${def.id}: ${m}`);
    const frames = Math.round((def.end - def.start) * fps);
    const { doc, anim, error } = loadScene(ck, dir, def.id, fonts);
    if (error) p(error);
    if (doc) {
      if (doc.fr !== fps) p(`fr is ${doc.fr}, must be ${fps}`);
      if ((doc.ip ?? 0) !== 0) p(`ip is ${doc.ip}, must be 0`);
      if (doc.op !== frames) p(`op is ${doc.op}, must be ${frames} (the scene's slot; run openclass build)`);
      if (doc.w !== W || doc.h !== H) p(`size is ${doc.w}×${doc.h}, must be ${W}×${H}`);
      for (const f of doc.fonts?.list ?? []) if (!families.has(f.fFamily)) p(`font "${f.fFamily}" is not one of the lesson fonts (${[...families].join(", ")})`);
      const familyOf = new Map((doc.fonts?.list ?? []).map((f) => [f.fName, f.fFamily]));
      for (const l of doc.layers ?? []) {
        for (const k of l.ty === 5 ? l.t?.d?.k ?? [] : []) {
          const face = faces.get(familyOf.get(k.s?.f));
          if (!face || !k.s?.t) continue;
          const chars = [...new Set([...k.s.t].filter((c) => c.trim()))];
          const missing = chars.filter((c) => face.getGlyphIDs(c)[0] === 0);
          if (missing.length) p(`text "${l.nm}" uses characters ${familyOf.get(k.s.f)} doesn't have: ${missing.join(" ")} (they show as boxes; draw them, or use useSans("FiraGO") for other scripts)`);
        }
      }
      const names = new Map();
      for (const l of doc.layers ?? []) if (l.nm) names.set(l.nm, (names.get(l.nm) ?? 0) + 1);
      const unnamed = (doc.layers ?? []).filter((l) => !l.nm && l.ty !== 3).length;
      if (unnamed) p(`${unnamed} top-level layer(s) without a name`);
      const dupes = [...names].filter(([, n]) => n > 1).map(([n]) => n);
      if (dupes.length) p(`duplicate layer names: ${dupes.join(", ")}`);
    }
    anim?.delete();
  }
  for (const face of faces.values()) face?.delete();
  if (!only) problems.push(...readQuiz(dir).problems);
  return { ok: problems.length === 0, problems };
}

/** Family name from a TTF's name table: the typographic family (nameID 16) when the font has one, else nameID 1.
 *  (A bold file of a family can call itself "FiraGO SemiBold" in nameID 1 and "FiraGO" in nameID 16.) */
export function familyName(buf) {
  const v = new DataView(buf);
  const numTables = v.getUint16(4);
  const found = {};
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(v.getUint8(rec), v.getUint8(rec + 1), v.getUint8(rec + 2), v.getUint8(rec + 3));
    if (tag !== "name") continue;
    const off = v.getUint32(rec + 8), count = v.getUint16(off + 2), strings = off + v.getUint16(off + 4);
    for (let j = 0; j < count; j++) {
      const r = off + 6 + j * 12;
      const [platform, , , nameId, len, sOff] = [0, 2, 4, 6, 8, 10].map((k) => v.getUint16(r + k));
      if ((nameId !== 1 && nameId !== 16) || found[nameId]) continue;
      const bytes = new Uint8Array(buf, strings + sOff, len);
      if (platform === 3 || platform === 0) {
        let s = "";
        for (let k = 0; k < len; k += 2) s += String.fromCharCode((bytes[k] << 8) | bytes[k + 1]);
        found[nameId] = s;
      } else found[nameId] = new TextDecoder().decode(bytes);
    }
  }
  return found[16] ?? found[1] ?? null;
}
