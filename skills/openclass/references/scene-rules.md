# Scenes

A scene is `scenes/<id>/build.mjs`, a Node script that computes the picture **at build time** and writes plain
Lottie (`lottie.json`) next to itself. The player and the renderer only ever see Lottie.

```js
import { doc, write, fonts, text, shapeLayer, styled, rect, fill, enter, pop } from "openclass/kit";
import { K, texLayer, heading } from "openclass/math";

await fonts();                      // needed before any text(): measures text with the bundled fonts
const FRAMES = 300;                 // 10 s at 30 fps; the scene's length comes from here
const L = [...heading(1, "Why low rank is enough", "")];
L.push(texLayer({ name: "Formula", latex: String.raw`W' = W_0 + B\,A`, at: [960, 540], size: 96, reveal: 12 }).layer);
write(doc({ name: "why-low-rank", frames: FRAMES, size: [1920, 1080], bg: K.paper, layers: L }), import.meta.url);
```

## The kit (`openclass/kit`)

- Canvas 1920×1080, 30 fps. Coordinates are absolute pixels; frames are local to the scene.
- Layers are given **back to front** (paint order). Every layer needs a unique `name`.
- `text({name, str, at, size, weight, color, align})` — weights 400 / 600 / 800, `"serif"` (DM Serif Display, big
  numerals), `"hand"` (Caveat, handwritten notes) and `"mono"` (JetBrains Mono NL, code; list `JetBrainsMonoNL-Regular.ttf` in project.json). `measure(str, style)` gives the width.
- **Other scripts:** Geist covers Latin only. For Cyrillic, Greek, Georgian, Arabic, Hebrew, Devanagari or Thai, call
  `useSans("FiraGO")` at the top of the scene: weights 400 / 600 / 800, `heading()` included, then use FiraGO, and the
  lesson lists the `FiraGO-*.ttf` files it uses. `openclass check` names any text whose font lacks a character (it
  would show as a box): draw such symbols as shapes, or switch the family.
- Shapes: `shapeLayer({name, at, shapes, motion})` with `styled([...paths], fill(c), stroke(c, w))`,
  `rect`, `ellipse`, `path(points)`, `svgPath(d)`.
- Motion is a list of effects (`enter(at)`, `exit(at)`, `pop(at)`, `move(at, {dx, dy})`, `float()`, custom
  `(f) => ({x, y, s, r, o})`); the kit bakes them into keyframes. `drawOn(at, dur)` draws a stroke on.
- `keys([[frame, value], …], curve)` for any animated property; `EASE.out / in / inOut`.

## Timing to the narration

Tie beats to the words that introduce them, not to hand-picked frames:

```js
import { doc, write, fonts, text, pop, narration } from "openclass/kit";
await fonts();
const { at, frames } = narration(import.meta.url);   // this scene's script.md section + its voice.json
L.push(text({ name: "Root", str: "Root CA", motion: [pop(at("the root"))] }));   // appears when "the root" is spoken
write(doc({ name: "chain", frames, layers: L }), import.meta.url);              // length follows the voice
```

`at(phrase, offset)` is estimated from the phrase's position in the text × the recording's length; before the
scene is voiced, from the text alone. After `openclass voice`, run `openclass build` again: every beat moves to its
words, with no frame edits. A phrase not in the narration fails the build, so a script edit can't leave a beat
behind. Use exact words from the section.

## Rules

- One new thing per beat. Nothing appears that the narration hasn't reached.
- Numbers on screen are real and computed in the build script (seeded randomness only).
- No overlaps: labels sit next to their part, never on top of another label. Keep inside the safe area
  (x 120–1800, y 80–1000).
- Colours mean something and keep their meaning for the whole course (see `K` in math-lib.md).
- No milliseconds or frame numbers on screen.
- Nothing extra: every line, border, frame and divider must carry meaning. No divider lines above content, no double
  borders (show "active" one way), no empty or cut-off placeholder cards.
- Red only for errors, costs and warnings, never for normal content or highlights.
- Chapter opening: the chapter title appears large in the centre of an empty screen for ~1.5 s, then shrinks into
  the small badge at the top left (or fades) as the first picture arrives. Never start a chapter with only the small
  corner title over the content.
- Balance: the picture sits in the middle of the frame. When there is one thing on screen it is centred; it moves
  aside only when the second thing arrives. No half of the screen stays empty for long.
- Never reserve space in advance: do not place an item off-centre to leave room for something that comes later. Lay
  out what is on screen now; when a new item arrives, move the old ones to make room (animate the move).
- No crossing or overlapping lines: a band, frame or outline never crosses matrix brackets, card borders or another
  outline, and neighbouring outlines never touch. Mark a row or a matrix one way (a tint or an outline), not both.

## Review loop

After building or changing a scene, render one still at the moment each **step has settled** (not every N
seconds), e.g. "3 inputs shown", "arrows drawn", "sum written":

```bash
openclass still <course> <lesson> <scene> 40,95,150,240 --sheet
```

Give those stills, the narration line of each step and the teaching principles to a reviewer with no stake
in the build (a fresh subagent, if your harness has them). Apply what is right, re-render the same steps,
compare. Repeat until the reviewer has nothing important left. The reviewer's job includes **removing extra
elements** (anything not needed is extra), lines that cross or overlap, and red used for normal content.

## Thumbnail

Every lesson gets a thumbnail, and the **reviewer picks it** during the review: one `{scene, frame, reason}`
from the stills it has seen. A good thumbnail is a fully built picture of the lesson's main idea that still
reads at card size (≈ 320 px wide): one strong object, few words, no half-drawn parts, no chapter title card.

```bash
openclass thumb <course> <lesson> <scene> <frame>   # → lessons/<id>/thumbnail.png (960×540), recorded in project.json
```

The course card shows `thumbnail.png` in the course folder if there is one, else the first lesson's.
Re-run `thumb` after the scene changes; the frame is kept in `project.json` as `thumbnail`.
