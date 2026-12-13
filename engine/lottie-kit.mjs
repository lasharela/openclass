// lottie-kit — small helpers that emit Lottie JSON for OpenClass lesson scenes (Skottie player).
// Ported from Ribbler Studio's kit (social-video parts removed).
//
// A scene build script (<course>/lessons/<lesson>/scenes/<id>/build.mjs) looks like:
//
//   import { doc, write, fonts, text, shapeLayer, enter, pop } from "openclass/kit";
//   await fonts();                                         // loads fonts for text measuring
//   write(doc({ name: "intro", frames: 300, layers: [ ...layers in PAINT ORDER (back → front)... ] }), import.meta.url);
//
// Conventions (all helpers):
//   - Coordinates are absolute canvas pixels (1920×1080). Frames are LOCAL scene frames.
//   - Layer and shape lists are given in PAINT ORDER (first = back). The kit reverses them for Lottie.
//   - Motion is a list of "effects" (enter, exit, float, breathe, pop, move, …). Each is a function
//     frame → {x, y, s, r, o} (offsets px, scale ×, rotation °, opacity ×). The kit adds offsets,
//     multiplies scale/opacity and BAKES the result into keyframes (sampled per frame, then simplified),
//     so any effects compose on one layer. ip/op are trimmed automatically to where opacity > 0.
//   - Colours are Lottie 0–1 RGB arrays (C.ink, C.violet, …).
//
// Skottie gotchas this kit works around (verified in canvaskit-wasm 0.41.1):
//   - The text document's `tr` (tracking) is IGNORED by Skottie → letter-spacing is a text animator
//     (`a.t`, in PIXELS per character, not 1/1000 em).
//   - Per-word colour / reveal = text animators with a range selector on words (b:3, r:2 index).
//     Word indices count across `\r` line breaks.
//   - Parenting does not pass opacity down → rig() bakes the group's opacity into every child.
//   - Drop Shadow layer effect (ef ty 25) renders → used for card / button shadows.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { LEAD, TAIL, sceneVoice } from "./layout.mjs";
import { section } from "../core/context.mjs";

const FONT_DIR = fileURLToPath(new URL("../fonts", import.meta.url));

/* ───────────────────────────── constants ───────────────────────────── */

/** Lesson canvas: 1920×1080 at 30 fps. Keep content inside SAFE (title-safe margins). */
export const W = 1920, H = 1080, FPS = 30;
export const SAFE = { x0: 120, x1: 1800, y0: 80, y1: 1000 };
export const CX = W / 2, CY = H / 2;

/** "#RRGGBB" → Lottie [r,g,b] in 0–1. */
export function hex(h) {
  const n = parseInt(h.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => +v.toFixed(4));
}

/** Default palette as Lottie colours (scenes usually define their own, see engine/math.mjs K). */
export const C = {
  canvas: hex("#FBFAF7"), paper: hex("#FFFFFF"), hairline: hex("#E4E0D6"), shadow: hex("#2A1F55"),
  ink: hex("#1B1726"), secondary: hex("#57526A"), muted: hex("#6C677A"), quiet: hex("#F2F0EA"), line: hex("#D6D0C4"),
  violet: hex("#5B34D6"), pen: hex("#E5484D"), marker: hex("#FFE14D"), good: hex("#1F7A4A"),
};

/** Type scale from the house style: title 92 ExtraBold, body 52 SemiBold, small 34. */
export const TYPE = {
  title: { size: 92, weight: 800, ls: -0.04, lh: 1.1 },
  body: { size: 52, weight: 600, ls: -0.02, lh: 1.2 },
  small: { size: 34, weight: 400, ls: 0, lh: 1.3 },
};

const FONTS = [
  { fName: "Geist", fFamily: "Geist", fStyle: "Regular", ascent: 75, weight: 400, sans: "Geist", file: "Geist.ttf" },
  { fName: "Geist-SemiBold", fFamily: "Geist SemiBold", fStyle: "Regular", ascent: 75, weight: 600, sans: "Geist", file: "Geist-SemiBold.ttf" },
  { fName: "Geist-ExtraBold", fFamily: "Geist ExtraBold", fStyle: "Regular", ascent: 75, weight: 800, sans: "Geist", file: "Geist-ExtraBold.ttf" },
  // FiraGO (SIL OFL): the same three weights for scripts Geist lacks (Cyrillic, Greek, Georgian, Arabic, Hebrew, Devanagari,
  // Thai…). Pick it with useSans("FiraGO"). Its files share one family name, so measuring passes the weight too (ck).
  { fName: "FiraGO-Regular", fFamily: "FiraGO", fStyle: "Regular", ascent: 75, weight: 400, sans: "FiraGO", ck: 400, file: "FiraGO-Regular.ttf" },
  { fName: "FiraGO-SemiBold", fFamily: "FiraGO", fStyle: "SemiBold", ascent: 75, weight: 600, sans: "FiraGO", ck: 600, file: "FiraGO-SemiBold.ttf" },
  { fName: "FiraGO-ExtraBold", fFamily: "FiraGO", fStyle: "ExtraBold", ascent: 75, weight: 800, sans: "FiraGO", ck: 800, file: "FiraGO-ExtraBold.ttf" },
  // Display numerals (the founder's pick): weight "serif" in text()/measure(). Needs the file in the project's fonts/.
  { fName: "DMSerifDisplay-Regular", fFamily: "DM Serif Display", fStyle: "Regular", ascent: 75, weight: "serif", file: "DMSerifDisplay-Regular.ttf" },
  // Handwriting (founder 2026-10-16, 0041): weight "hand" in text()/measure(); pair it with a trim-path write-on. Caveat Bold (OFL).
  { fName: "Caveat-Bold", fFamily: "Caveat", fStyle: "Bold", ascent: 75, weight: "hand", file: "Caveat-Bold.ttf" },
  // Code (2026-12-03): weight "mono" in text()/measure(). JetBrains Mono NL Regular (OFL; NL = no ligatures, so -> != :: show as typed). List "JetBrainsMonoNL-Regular.ttf" in project.json fonts.
  { fName: "JetBrainsMonoNL-Regular", fFamily: "JetBrains Mono NL", fStyle: "Regular", ascent: 75, weight: "mono", file: "JetBrainsMonoNL-Regular.ttf" },
];
let SANS = "Geist";
/** The family for numeric weights (400 / 600 / 800) in text(), measure() and the helpers built on them, such as heading().
 *  Call it at the top of a scene's build.mjs: useSans("FiraGO") for text Geist cannot show. "serif", "hand" and "mono" are unaffected. */
export function useSans(name) {
  if (!FONTS.some((f) => f.sans === name)) throw new Error(`useSans: no family "${name}" (${[...new Set(FONTS.map((f) => f.sans).filter(Boolean))].join(", ")})`);
  SANS = name;
}
const fontFor = (weight = 400) => (weight === "serif" || weight === "hand" || weight === "mono") ? FONTS.find((f) => f.weight === weight)
  : FONTS.filter((f) => f.sans === SANS).reduce((a, b) => (Math.abs(b.weight - weight) < Math.abs(a.weight - weight) ? b : a));
/** Geist cap height as a fraction of the font size (used to centre text optically). */
export const CAP = 0.72;

/* ───────────────────────────── easing & keyframes ───────────────────────────── */

/** Easing presets as cubic-bezier [x1,y1,x2,y2]: strong ease-out (entrances), in-out (travel), in (exits), linear. */
export const EASE = {
  out: [0.22, 1, 0.36, 1],
  inOut: [0.65, 0, 0.35, 1],
  in: [0.55, 0, 0.9, 0.4],
  linear: [0, 0, 1, 1],
};

/** Evaluate a cubic-bezier easing at progress t ∈ [0,1] (same curve Lottie uses). */
export function ease(curve = EASE.out, t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = curve;
  const bz = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 40; i++) {
    u = (lo + hi) / 2;
    if (bz(x1, x2, u) < t) lo = u; else hi = u;
  }
  return bz(y1, y2, u);
}

/** Clamp-and-ramp: 0 before `from`, 1 after `from+dur`, eased in between. */
export const ramp = (f, from, dur, curve = EASE.out) => ease(curve, (f - from) / Math.max(1e-6, dur));

const arr = (v) => (Array.isArray(v) ? v : [v]);

/** A static Lottie property {a:0,k}. */
export const val = (v) => ({ a: 0, k: v });

/**
 * Animated Lottie property from keys [[frame, value], …] with bezier easing per segment
 * (`curve` = one EASE preset for all segments, or an array of presets, one per segment).
 * Scalars are wrapped as Lottie expects. `keys([[0,0],[12,100]])` → opacity 0→100 with ease-out.
 */
export function keys(list, curve = EASE.out) {
  if (list.length === 1) return val(list[0][1]);
  const spatial = Array.isArray(list[0][1]) && list[0][1].length > 1;
  return {
    a: 1,
    k: list.map(([t, v], i) => {
      const k = { t, s: arr(v) };
      if (i < list.length - 1) {
        const c = Array.isArray(curve[0]) ? curve[i] : curve;
        k.o = spatial ? { x: c[0], y: c[1] } : { x: [c[0]], y: [c[1]] };
        k.i = spatial ? { x: c[2], y: c[3] } : { x: [c[2]], y: [c[3]] };
      }
      return k;
    }),
  };
}

/**
 * Bake any function frame → value (number or array) into a linear-keyframe property over [from, to],
 * dropping samples a straight line already explains. Constant → static property.
 */
export function bake(fn, from, to, eps = 0.02) {
  const pts = [];
  for (let f = from; f <= to; f++) pts.push([f, arr(fn(f)).map((x) => +x.toFixed(3))]);
  const same = pts.every(([, v]) => v.every((x, j) => Math.abs(x - pts[0][1][j]) < eps));
  const unwrap = (v) => (v.length === 1 ? v[0] : v);
  if (same) return val(unwrap(pts[0][1]));
  const kept = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = kept[kept.length - 1], b = pts[i + 1], p = pts[i];
    const u = (p[0] - a[0]) / (b[0] - a[0]);
    if (p[1].some((x, j) => Math.abs(a[1][j] + (b[1][j] - a[1][j]) * u - x) > eps)) kept.push(p);
  }
  kept.push(pts[pts.length - 1]);
  const spatial = pts[0][1].length > 1;
  const lin = spatial ? { o: { x: 0, y: 0 }, i: { x: 1, y: 1 } } : { o: { x: [0], y: [0] }, i: { x: [1], y: [1] } };
  return { a: 1, k: kept.map(([t, s], i) => (i < kept.length - 1 ? { t, s, ...lin } : { t, s })) };
}

/**
 * Damped spring progress (0 → 1, may overshoot) `t` frames after its start.
 * Defaults ≈ a gentle settle with a small overshoot (~6 %).
 */
export function springAt(t, { stiffness = 140, damping = 13, mass = 1 } = {}) {
  if (t <= 0) return 0;
  const s = t / FPS, w0 = Math.sqrt(stiffness / mass), z = damping / (2 * Math.sqrt(stiffness * mass));
  if (z >= 1) return 1 - Math.exp(-w0 * s) * (1 + w0 * s);
  const wd = w0 * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w0 * s) * (Math.cos(wd * s) + ((z * w0) / wd) * Math.sin(wd * s));
}

/** Spring settle from → to starting at frame `at`, baked into sampled keyframes (a Lottie property). */
export function spring(at, from, to, opts = {}, until = at + 45) {
  const F = arr(from), T = arr(to);
  return bake((f) => F.map((a, j) => a + (T[j] - a) * springAt(f - at, opts)), at, until);
}

/* ───────────────────────────── motion effects ───────────────────────────── */
// Each returns frame → {x?, y?, s?, r?, o?}. Pass them in a layer's `motion: [...]`.

/** Rise `dy` px + fade in over `dur` frames from frame `at` (strong ease-out). Before `at`: hidden. */
export const enter = (at, { dy = 40, dx = 0, dur = 12, curve = EASE.out, scale = 1 } = {}) => (f) => {
  const p = ramp(f, at, dur, curve);
  return { x: dx * (1 - p), y: dy * (1 - p), o: ramp(f, at, Math.max(4, dur * 0.7), EASE.out), s: scale + (1 - scale) * p };
};

/** Lift away `dy` px (negative = up) + fade out over `dur` frames from frame `at`. After: hidden. */
export const exit = (at, { dy = -50, dx = 0, dur = 10, curve = EASE.in, scale = 1 } = {}) => (f) => {
  const p = ramp(f, at, dur, curve);
  return { x: dx * p, y: dy * p, o: 1 - ramp(f, at, dur, EASE.linear), s: 1 + (scale - 1) * p };
};

/** Spring "pop" in at frame `at`: scale from `from` → 1 with overshoot, quick fade in. */
export const pop = (at, { from = 0.6, fade = 6, ...spr } = {}) => (f) => ({
  s: from + (1 - from) * springAt(f - at, spr),
  o: ramp(f, at, fade, EASE.out),
});

/** Slow vertical float ±amp px (period in frames) — keeps held things alive. */
export const float = ({ amp = 6, period = 110, phase = 0 } = {}) => (f) => ({ y: amp * Math.sin((2 * Math.PI * f) / period + phase) });

/** Breathe: scale 100 % → 100+amt % and back, period in frames, starting from rest at `from`. */
export const breathe = ({ amt = 0.02, period = 150, from = 0 } = {}) => (f) => ({
  s: 1 + amt * (0.5 - 0.5 * Math.cos((2 * Math.PI * Math.max(0, f - from)) / period)),
});

/** Gentle rotation sway ±deg (period in frames). */
export const sway = ({ deg = 3, period = 160, phase = 0 } = {}) => (f) => ({ r: deg * Math.sin((2 * Math.PI * f) / period + phase) });

/** Travel by [dx, dy] px and/or to scale `s` between `at` and `at+dur` (default ease in-out). */
export const move = (at, { dx = 0, dy = 0, s = 1, r = 0, dur = 16, curve = EASE.inOut } = {}) => (f) => {
  const p = ramp(f, at, dur, curve);
  return { x: dx * p, y: dy * p, s: 1 + (s - 1) * p, r: r * p };
};

/** Show only within [from, to) (hard cut). Prefer enter/exit for visible changes. */
export const between = (from, to) => (f) => ({ o: f >= from && f < to ? 1 : 0 });

function sampleMotion(effects, f) {
  const m = { x: 0, y: 0, s: 1, r: 0, o: 1 };
  for (const e of effects) {
    const d = e(f);
    m.x += d.x ?? 0; m.y += d.y ?? 0; m.r += d.r ?? 0;
    m.s *= d.s ?? 1; m.o *= d.o ?? 1;
  }
  return m;
}

/** Deterministic pseudo-random in [-1, 1] from integers (same seed + pose = same wobble, so renders are reproducible). */
export function rand(seed, k, salt = 0) {
  let h = (seed * 374761393 + k * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

/**
 * Stop-motion: wrap a paper piece's motion effects so the pose changes only every `hold` frames (3 = "on threes" at 30 fps,
 * Laws look) and each new pose "boils": a seeded nudge of ±`jitter` px and ±`deg`° (the piece was touched between shots).
 * Opacity stays smooth. `motion: [stepped([drop(...), wobble(...), leave(...)], { seed: 3 })]`.
 */
export function stepped(effects, { hold = 3, jitter = 2, deg = 0.5, seed = 1 } = {}) {
  const list = effects.flat();
  return (f) => {
    const k = Math.floor(f / hold), m = sampleMotion(list, k * hold);
    return {
      x: m.x + jitter * rand(seed, k, 1), y: m.y + jitter * rand(seed, k, 2), r: m.r + deg * rand(seed, k, 3),
      s: m.s, o: sampleMotion(list, f).o,
    };
  };
}

/* ───────────────────────────── layers & document ───────────────────────────── */

let IND = 0;
function baseLayer(ty, name, { at = [0, 0], anchor = [0, 0], motion = [], ks } = {}) {
  if (!name) throw new Error("every layer needs a human name (nm)");
  return { ddd: 0, ind: ++IND, ty, nm: name, sr: 1, ao: 0, ip: 0, op: 1, st: 0, bm: 0, _at: at, _anchor: anchor, _motion: [...motion], _ks: ks };
}

function finalize(l, frames) {
  const at = l._at, par = l._parentAt ?? [0, 0];
  const last = frames - 1;
  const sm = (f) => sampleMotion(l._motion, f);
  let ip = 0, op = frames;
  if (l._motion.length) {
    while (ip < last && sm(ip).o <= 0.001) ip++;
    while (op > ip + 1 && sm(op - 1).o <= 0.001) op--;
  }
  const ks = {
    o: bake((f) => 100 * Math.max(0, Math.min(1, sm(f).o)), 0, last, 0.2),
    r: bake((f) => sm(f).r, 0, last, 0.01),
    p: bake((f) => { const m = sm(f); return [at[0] - par[0] + m.x, at[1] - par[1] + m.y, 0]; }, 0, last, 0.05),
    a: val([...l._anchor, 0]),
    s: bake((f) => { const s = 100 * sm(f).s; return [s, s, 100]; }, 0, last, 0.02),
    ...(l._ks ?? {}),
  };
  const out = { ...l, ip, op, ks };
  for (const k of Object.keys(out)) if (k.startsWith("_")) delete out[k];
  return out;
}

/**
 * Shape layer. `shapes` = shape items/groups (see rect, ellipse, path, group …) in paint order,
 * drawn in local coordinates around `at`. Options: motion, shadow (true | dropShadow opts), ks override.
 */
export function shapeLayer({ name, at = [CX, CY], shapes = [], motion = [], shadow, ks }) {
  const l = baseLayer(4, name, { at, motion, ks });
  l.shapes = [...shapes].reverse();
  if (shadow) l.ef = [dropShadow(shadow === true ? {} : shadow)];
  return l;
}

/**
 * Image layer (a PNG next to the scene's lottie.json, e.g. a magazine cut-out). `file` = file name in the scene folder
 * (or a path relative to it); drawn at its pixel size, centred on `at`, so `scale` (or motion s) sets its size.
 * Read the size with imageSize(path). Options: motion, shadow (true | dropShadow opts).
 */
export function image({ name, file, size: [w, h], at = [CX, CY], scale = 1, motion = [], shadow }) {
  const id = "img_" + file.replace(/[^\w]/g, "_");
  const l = baseLayer(2, name, { at, anchor: [w / 2, h / 2], motion: [...(scale !== 1 ? [() => ({ s: scale })] : []), ...motion] });
  l.refId = id;
  l._asset = { id, w, h, u: "", p: file, e: 0 };
  if (shadow) l.ef = [dropShadow(shadow === true ? {} : shadow)];
  return l;
}
/** [width, height] of a PNG file (reads its IHDR). */
export function imageSize(file) {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

/** Null layer (invisible handle). Used by rig(); position/scale/rotation pass to children, opacity does not. */
export function nullLayer({ name, at = [CX, CY], motion = [] }) {
  return baseLayer(3, name, { at, motion });
}

/**
 * Group several layers so they move together: returns [null, ...children]. The null carries the
 * position/scale/rotation of `motion` (pivot = `at`); every child also gets the group's opacity baked in.
 * Children keep their own absolute `at` and their own motion.
 */
export function rig({ name, at = [CX, CY], motion = [] }, children) {
  const n = nullLayer({ name, at, motion: motion.map((e) => (f) => ({ ...e(f), o: 1 })) });
  const opacity = (f) => ({ o: sampleMotion(motion, f).o });
  for (const c of children.flat()) {
    c.parent = n.ind;
    c._parentAt = at;
    c._motion.push(opacity);
  }
  return [n, ...children.flat()];
}

/** Full-frame canvas-colour rectangle named "Background". doc() adds it automatically. */
export function background(color = C.canvas, [w, h] = [W, H]) {
  return shapeLayer({ name: "Background", at: [w / 2, h / 2], shapes: [group([rect({ w, h, r: 0 }), fill(color)])] });
}


/**
 * The scene document: fr 30, ip 0, op `frames`, 1920×1080 (or `size`), the bundled fonts, the Background
 * at the bottom, then `layers` in paint order (back → front; arrays are flattened).
 */
export function doc({ name, frames, layers = [], bg = C.canvas, size = [W, H] }) {
  const flat = layers.flat(Infinity);
  const assets = [...new Map(flat.filter((l) => l._asset).map((l) => [l._asset.id, l._asset])).values()];
  const all = [background(bg, size), ...flat].map((l) => finalize(l, frames));
  const names = all.filter((l) => l.ty !== 3).map((l) => l.nm);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) throw new Error(`duplicate layer names: ${[...new Set(dup)].join(", ")}`);
  return {
    v: "5.12.0", fr: FPS, ip: 0, op: frames, w: size[0], h: size[1], nm: name, ddd: 0, assets,
    // Only the fonts this scene's text uses, so a lesson lists just those in project.json.
    fonts: { list: FONTS.filter((f) => usedFonts(all).has(f.fName)).map(({ fName, fFamily, fStyle, ascent }) => ({ fName, fFamily, fStyle, ascent })) },
    layers: all.reverse(),
  };
}

/** fNames referenced by text layers (ty 5), including text inside precomp-free nested groups of the flat list. */
const usedFonts = (layers) => new Set(layers.filter((l) => l.ty === 5).flatMap((l) => (l.t?.d?.k ?? []).map((k) => k.s?.f)).filter(Boolean));

/** Speaking rate assumed before a scene is voiced (characters per second). */
const CHARS_PER_SECOND = 15;

/**
 * Time a scene to its narration: `const { at, frames } = narration(import.meta.url)` in a scene's build.mjs.
 * - `at(phrase, offset = 0)`: the frame where `phrase` (words of this scene's script.md section) is spoken, estimated
 *   from its position in the text × the recording's length, as the captions are. An unknown phrase throws, so a beat
 *   can't silently drift when the script changes.
 * - `frames`: the scene's length for doc(): lead + voice + tail, as `openclass voice` lays it out.
 * Before the scene is voiced (or after its text changed), the length is estimated from the text; run `openclass build`
 * again after `openclass voice` and every beat moves to its words.
 */
export function narration(buildUrl) {
  const sceneDir = dirname(fileURLToPath(buildUrl)), id = basename(sceneDir), lessonDir = join(sceneDir, "..", "..");
  const said = section(lessonDir, id).replace(/\s+/g, " ").trim();
  if (!said) throw new Error(`narration: script.md has no "## ${id}" section`);
  const voice = sceneVoice(lessonDir, id);
  const voiced = voice?.text === said;
  const seconds = voiced ? voice.seconds : said.length / CHARS_PER_SECOND;
  const at = (phrase, offset = 0) => {
    const i = said.indexOf(phrase);
    if (i < 0) throw new Error(`narration: "${phrase}" is not in the narration of scene "${id}"`);
    return Math.round((LEAD + (seconds * i) / said.length) * FPS) + offset;
  };
  return { at, frames: Math.ceil((LEAD + seconds + TAIL) * FPS), seconds, voiced };
}

/** Write the doc as lottie.json next to the calling build script (`write(json, import.meta.url)`). */
export function write(json, buildUrl) {
  const dir = dirname(fileURLToPath(buildUrl));
  const file = join(dir, "lottie.json");
  writeFileSync(file, JSON.stringify(json));
  console.log(`wrote ${file} — ${json.layers.length} layers, ${json.op} frames`);
  return file;
}


/* ───────────────────────────── shapes ───────────────────────────── */

const tr = ({ p = [0, 0], a = [0, 0], s = 100, r = 0, o = 100 } = {}) => ({
  ty: "tr", p: p.a !== undefined ? p : val(p), a: val(a), s: typeof s === "object" && s.a !== undefined ? s : val([s, s]),
  r: typeof r === "object" ? r : val(r), o: typeof o === "object" ? o : val(o), sk: val(0), sa: val(0),
});

/** Group of shape items in paint order (back → front) with an optional transform {p, a, s(%), r(°), o(%)}. */
export function group(items, transform = {}, name) {
  return { ty: "gr", nm: name ?? "group", it: [...items.flat()].reverse().concat(tr(transform)) };
}
/**
 * Paths + their styles as one drawable unit, e.g. styled(rect(...), stroke(C.hairline, 2), fill(C.paper)).
 * Kept in Lottie order (paths, then modifiers like drawOn/merge, then styles) — group() only reorders
 * whole units, so always wrap path+fill pairs in styled(). Stroke listed before fill = stroke on top.
 */
export function styled(paths, ...styles) {
  return { ty: "gr", nm: "styled", it: [...arr(paths), ...styles, tr()] };
}

/** Rounded rectangle centred at [x,y], size w×h, radius r (props may be animated Lottie props). */
export const rect = ({ w, h, x = 0, y = 0, r = 0, size, pos }) => ({
  ty: "rc", d: 1, nm: "rect", s: size ?? val([w, h]), p: pos ?? val([x, y]), r: typeof r === "object" ? r : val(r),
});

/** Ellipse centred at [x,y] (w×h; `d` = diameter for a circle). */
export const ellipse = ({ d, w = d, h = d, x = 0, y = 0 }) => ({ ty: "el", d: 1, nm: "ellipse", s: val([w, h]), p: val([x, y]) });

/** Solid fill (opacity 0–100). */
export const fill = (color, opacity = 100) => ({ ty: "fl", nm: "fill", c: val([...color, 1]), o: val(opacity), r: 1 });

/** Stroke (round caps/joins by default). */
export const stroke = (color, width = 4, { opacity = 100, cap = 2, join = 2 } = {}) => ({
  ty: "st", nm: "stroke", c: val([...color, 1]), o: val(opacity), w: val(width), lc: cap, lj: join, ml: 4,
});

/** Trim paths ("draw on"): end % animated 0→100 from `at` over `dur` frames (the red-pen strike). */
export const drawOn = (at, dur = 12, curve = EASE.out) => ({
  ty: "tm", nm: "trim", s: val(0), e: keys([[at, 0], [at + dur, 100]], curve), o: val(0), m: 1,
});

/** Merge paths (mode: 1 merge, 2 add, 3 subtract, 4 intersect, 5 exclude). */
export const merge = (mode = 3) => ({ ty: "mm", nm: "merge", mm: mode });

/**
 * Path from points: [[x,y], …] straight segments, or vertices {v:[x,y], i:[dx,dy], o:[dx,dy]} with
 * bezier tangents relative to the vertex. `closed` closes it.
 */
export function path(points, closed = false) {
  const vs = points.map((p) => (Array.isArray(p) ? { v: p, i: [0, 0], o: [0, 0] } : { i: [0, 0], o: [0, 0], ...p }));
  return { ty: "sh", nm: "path", ks: val({ c: closed, v: vs.map((p) => p.v), i: vs.map((p) => p.i), o: vs.map((p) => p.o) }) };
}

/** SVG path data (M L H V Q C Z, absolute or relative; no arcs) → one or more Lottie paths. */
export function svgPath(d) {
  const toks = d.match(/[MLHVQCZmlhvqcz]|-?\d*\.?\d+(?:e-?\d+)?/g);
  const out = [];
  let cur = null, x = 0, y = 0, i = 0, cmd = "";
  const num = () => Number(toks[i++]);
  const start = (px, py) => { cur = [{ v: [px, py], i: [0, 0], o: [0, 0] }]; out.push(cur); };
  const lineTo = (px, py) => cur.push({ v: [px, py], i: [0, 0], o: [0, 0] });
  const cubic = (c1, c2, p) => {
    const prev = cur[cur.length - 1];
    prev.o = [c1[0] - prev.v[0], c1[1] - prev.v[1]];
    cur.push({ v: p, i: [c2[0] - p[0], c2[1] - p[1]], o: [0, 0] });
  };
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    const rel = cmd === cmd.toLowerCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    switch (cmd.toUpperCase()) {
      case "M": x = ox + num(); y = oy + num(); start(x, y); cmd = rel ? "l" : "L"; break;
      case "L": x = ox + num(); y = oy + num(); lineTo(x, y); break;
      case "H": x = ox + num(); lineTo(x, y); break;
      case "V": y = oy + num(); lineTo(x, y); break;
      case "Q": {
        const q = [ox + num(), oy + num()], p = [ox + num(), oy + num()];
        cubic([x + (2 / 3) * (q[0] - x), y + (2 / 3) * (q[1] - y)], [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])], p);
        [x, y] = p; break;
      }
      case "C": {
        const c1 = [ox + num(), oy + num()], c2 = [ox + num(), oy + num()], p = [ox + num(), oy + num()];
        cubic(c1, c2, p); [x, y] = p; break;
      }
      case "Z": {
        const first = cur[0], lastV = cur[cur.length - 1];
        if (cur.length > 1 && Math.hypot(lastV.v[0] - first.v[0], lastV.v[1] - first.v[1]) < 0.01) { first.i = lastV.i; cur.pop(); }
        cur.closed = true; x = first.v[0]; y = first.v[1]; break;
      }
      default: throw new Error(`svgPath: unsupported command ${cmd}`);
    }
  }
  return out.map((p) => path(p, !!p.closed));
}

/** Drop Shadow layer effect (Skottie renders ty 25). Defaults: soft violet-tinted card shadow. */
export function dropShadow({ color = C.shadow, opacity = 14, angle = 180, distance = 18, softness = 70 } = {}) {
  const v = (ty, nm, k) => ({ ty, nm, v: val(k) });
  return { ty: 25, nm: "Drop Shadow", en: 1, ef: [v(2, "Shadow Color", [...color, 1]), v(0, "Opacity", (opacity / 100) * 255), v(0, "Direction", angle), v(0, "Distance", distance), v(0, "Softness", softness), v(7, "Shadow Only", 0)] };
}

/* ───────────────────────────── text ───────────────────────────── */

let MEASURE = null;
async function initMeasure() {
  if (MEASURE) return MEASURE;
  const require = createRequire(import.meta.url);
  const ck = await require("canvaskit-wasm/full")({ locateFile: (f) => join(dirname(require.resolve("canvaskit-wasm/full")), f) });
  const dirs = [FONT_DIR];
  if (!existsSync(join(dirs[0], "Geist.ttf"))) throw new Error(`lottie-kit: no Geist.ttf in ${FONT_DIR}`);
  const bufs = FONTS.map((f) => dirs.find((d) => existsSync(join(d, f.file)))).map((d, i) => d && readFileSync(join(d, FONTS[i].file)))
    .filter(Boolean).map((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const mgr = ck.FontMgr.FromData(...bufs);
  const cache = new Map();
  MEASURE = (str, { size, weight = 400, ls = 0 }) => {
    const f = fontFor(weight), key = `${str}|${size}|${f.fName}|${ls}`;
    if (cache.has(key)) return cache.get(key);
    const pb = ck.ParagraphBuilder.Make(new ck.ParagraphStyle({ textStyle: { fontFamilies: [f.fFamily], fontStyle: { weight: { value: f.ck ?? 400 } }, fontSize: size, letterSpacing: ls * size } }), mgr);
    pb.addText(str);
    const p = pb.build();
    p.layout(100000);
    const w = p.getMaxIntrinsicWidth();
    p.delete(); pb.delete();
    cache.set(key, w);
    return w;
  };
  return MEASURE;
}

/** Width in px of a one-line string as Skottie will set it (shaped, incl. letter-spacing `ls` in em). */
export function measure(str, { size = 52, weight = 400, ls = 0 } = {}) {
  if (!MEASURE) throw new Error("lottie-kit: call `await project(slug)` (or `await fonts()`) before measuring text");
  return MEASURE(str, { size, weight, ls });
}
/** Load the fonts for measure()/text() without a project (project() does this for you). */
export const fonts = () => initMeasure();

/** Split `str` into balanced lines no wider than `maxWidth` (like CSS text-wrap: balance). Keeps explicit "\n". */
export function wrap(str, maxWidth, style) {
  return str.split("\n").flatMap((para) => {
    const words = para.split(/\s+/).filter(Boolean);
    const greedy = (limit) => {
      const lines = [];
      for (const w of words) {
        const last = lines[lines.length - 1];
        if (last && measure(`${last} ${w}`, style) <= limit) lines[lines.length - 1] = `${last} ${w}`;
        else lines.push(w);
      }
      return lines;
    };
    const n = greedy(maxWidth).length;
    let lo = 0, hi = maxWidth;
    for (let k = 0; k < 20; k++) { const mid = (lo + hi) / 2; if (greedy(mid).length > n) lo = mid; else hi = mid; }
    return greedy(hi);
  });
}

const sel = (s, e, { units = 2, basedOn = 3 } = {}) => ({
  t: 0, xe: val(0), ne: val(0), a: val(100), b: basedOn, rn: 0, sh: 1, s: val(s), e: val(e), o: val(0), r: units, sm: val(100),
});

/** Word indices [start, end) of `phrase` inside `str` (last occurrence), for accents and reveals. */
export function wordRange(str, phrase) {
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const ws = str.split(/\s+/).filter(Boolean).map(norm), ps = phrase.split(/\s+/).filter(Boolean).map(norm);
  for (let i = ws.length - ps.length; i >= 0; i--) if (ps.every((p, j) => ws[i + j] === p)) return [i, i + ps.length];
  throw new Error(`wordRange: "${phrase}" not found in "${str}"`);
}

/**
 * Native text layer (point text, centred by default), positioned by the optical centre of the block.
 *   str      the copy; long copy wraps (balanced) to `maxWidth` (default: safe-area width)
 *   at       [x, y] = centre of the block (x is the left/right edge for align "left"/"right")
 *   size, weight (400|600|800), color, ls (letter-spacing in em, e.g. -0.04), lh (line-height ×)
 *   style    a TYPE preset to start from (TYPE.title / TYPE.body / TYPE.small)
 *   accent   phrase (string) or [startWord, endWord) shown in `accentColor` (default violet)
 *   reveal   per-word frames (numbers, one per word) — each word rises + fades in at its frame
 *   revealOpts {dur=10, dy=28, lead=2, ghost=0} (ghost = opacity % of not-yet-spoken words)
 *   motion   effects for the whole layer (enter, exit, breathe, …)
 */
export function text({ name, str, at = [CX, CY], style = {}, size, weight, color = C.ink, ls, lh, maxWidth = SAFE.x1 - SAFE.x0, align = "center", accent, accentColor = C.violet, reveal, revealOpts = {}, motion = [] }) {
  const st = { size: size ?? style.size ?? 52, weight: weight ?? style.weight ?? 600, ls: ls ?? style.ls ?? 0, lh: lh ?? style.lh ?? 1.2 };
  const lines = wrap(str, maxWidth, st);
  const lhPx = Math.round(st.size * st.lh);
  const flat = lines.join(" ");
  const cyLocal = ((lines.length - 1) * lhPx) / 2 - (CAP * st.size) / 2;
  const widest = Math.max(...lines.map((l) => measure(l, st)));
  const ax = align === "left" ? widest / 2 : align === "right" ? -widest / 2 : 0;
  const l = baseLayer(5, name, { at: [at[0] + ax, at[1]], anchor: [ax, cyLocal], motion });
  const anims = [];
  if (st.ls) anims.push({ nm: "letter-spacing", s: sel(0, 100, { units: 1, basedOn: 1 }), a: { t: val(+(st.ls * st.size).toFixed(2)) } });
  if (accent) {
    const [s, e] = Array.isArray(accent) ? accent : wordRange(flat, accent);
    anims.push({ nm: "accent", s: sel(s, e), a: { fc: val([...accentColor, 1]) } });
  }
  if (reveal) {
    const { dur = 10, dy = 28, lead = 2, ghost = 0 } = revealOpts;
    reveal.forEach((f0, i) => {
      const t0 = Math.max(0, f0 - lead);
      anims.push({
        nm: `word ${i + 1}`, s: sel(i, i + 1),
        a: { o: keys([[t0, ghost], [t0 + dur, 100]]), p: keys([[t0, [0, dy]], [t0 + dur, [0, 0]]]) },
      });
    });
  }
  l.t = {
    d: { k: [{ t: 0, s: { s: st.size, f: fontFor(st.weight).fName, t: lines.join("\r"), j: { left: 0, right: 1, center: 2 }[align], tr: 0, lh: lhPx, ls: 0, fc: color } }] },
    p: {}, m: { g: 1, a: val([0, 0]) }, a: anims,
  };
  l.meta = { lines, width: widest, height: (lines.length - 1) * lhPx + CAP * st.size };
  return l;
}

/* ───────────────────────────── mocks ───────────────────────────── */



/** White card: rounded rect + hairline + soft violet shadow (shape layer centred at `at`). */
export function card({ name = "Card", at = [CX, CY], w = 850, h = 540, r = 36, motion = [], chrome = false }) {
  const shapes = [group([styled(rect({ w, h, r }), stroke(C.hairline, 2), fill(C.paper))])];
  if (chrome) {
    const top = -h / 2;
    shapes.push(group([styled(path([[-w / 2, top + 56], [w / 2, top + 56]]), stroke(C.hairline, 2))]));
    [0, 1, 2].forEach((i) => shapes.push(group([styled(ellipse({ d: 14, x: -w / 2 + 34 + i * 24, y: top + 28 }), fill(C.line))])));
  }
  return shapeLayer({ name, at, shapes, motion, shadow: { opacity: 14, distance: 22, softness: 80 } });
}




/**
 * Progress/result bar: a quiet track and a fill that grows to `value` (0–1) from frame `at` over `dur`.
 * Shapes centred at 0,0 (track `w`×`h`); use inside shapeLayer().
 */
export function bar({ w = 760, h = 38, value = 0.6, at = 0, dur = 30, color = C.violet, track = C.quiet, curve = EASE.out }) {
  const fw = w * value;
  const size = keys([[at, [h, h]], [at + dur, [Math.max(h, fw), h]]], curve);
  const pos = keys([[at, [-w / 2 + h / 2, 0]], [at + dur, [-w / 2 + Math.max(h, fw) / 2, 0]]], curve);
  return group([
    styled(rect({ w, h, r: h / 2 }), fill(track)),
    styled(rect({ size, pos, r: h / 2 }), fill(color)),
  ], {}, "bar");
}
