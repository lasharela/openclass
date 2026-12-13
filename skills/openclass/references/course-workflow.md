# Making a course

Always in this order. The learner shapes the plan; you build what they approved.

## 1. Topic, in words

`/openclass new` (or the **New course** button, which creates `course.json` with a title and description).
Ask for the **title**, then the **description**: what they want to understand, what they already know, how
long it should be. No forms, no visuals at this stage.

Create the folder: `openclass new --title "…" --description "…"`.

## 2. Plan first, then stop

Research the topic (primary sources: docs, specs, papers, source code; list them in `sources.md`) and write
`course.md`:

```markdown
# <Course title>

**The one idea:** <one sentence the learner should be able to say at the end>

**Assumes you know:** <prerequisites>

**Length:** ~<N> min, <M> lessons

## Lessons

### 01 · <lesson title>
1. <Concrete question a curious person would ask: "Why does…", "What happens when…">
   - Shown with: <the picture that answers it: a growing diagram, a morph, a worked example…>
2. …

## Deliberately left out
- <related questions for a follow-up>

## Check yourself
1. <a question the learner should be able to answer afterwards, with the answer>
```

4–8 questions per lesson. Add each lesson to `course.json` `lessons: [{ "id": "01-slug", "title": "…" }]`
(the course page shows them as *Planned*). **Stop and ask the learner to confirm, cut or add questions.** Build
nothing until they approve.

## 3. Script

For each lesson, `lessons/<id>/script.md`: one `## <scene-id>` section per scene, the narration for that scene
(≈ 19 spoken words per scene, "you", short sentences). The scene ids become the chapters in the player. The
lesson shows as *Scripted*.

## 4. Scenes

`lessons/<id>/project.json`:

```json
{ "title": "…", "fps": 30, "size": [1920, 1080], "audio": null, "duration": 0,
  "fonts": ["Geist.ttf", "Geist-SemiBold.ttf", "Geist-ExtraBold.ttf", "DMSerifDisplay-Regular.ttf", "Caveat-Bold.ttf", "JetBrainsMonoNL-Regular.ttf"],
  "scenes": [{ "id": "intro", "start": 0, "end": 0 }] }
```

`fonts` lists the font files the lesson's scenes use (each scene's `lottie.json` names the ones it needs, and
`openclass check` reports any that are missing); for other scripts add the `FiraGO-*.ttf` files (scene-rules.md).

Write `scenes/<scene-id>/build.mjs` for each scene (see [scene-rules.md](scene-rules.md) and
[math-lib.md](math-lib.md)), then:

```bash
openclass build <course> <lesson>          # writes lottie.json, lays scenes out back to back in project.json
openclass check <course> <lesson>          # must print "✓ all scenes pass"
openclass still <course> <lesson> <scene> 0,90,180 --sheet
```

Look at the stills (the review loop in scene-rules.md), fix, rebuild. When every scene builds the lesson
shows as *Ready* and plays at `http://localhost:3360/c/<course>/<lesson>`.

## 5. Voice

When the scenes are final, give the lesson its narration:

```bash
openclass voice <course> <lesson>          # speaks each scene's script.md section (Kokoro, local, free)
```

It saves `scenes/<id>/voice.wav`, lengthens any scene whose line runs longer than its animation (the last frame
holds), mixes the lesson's `voice.wav`, sets `"audio"` in `project.json` and writes `timing.json`, so the CC
button shows captions. `openclass build` keeps the voice in place. Scenes timed with `narration()` (scene-rules.md) need one more
`openclass build` after voicing, so their beats follow the recording.

**Engine and voice.** Kokoro is the default engine (English voices). It is an optional install (~285 MB, not
pulled in by `npm install`); if it is missing, `openclass voice` prints the command that installs it into
`~/.openclass/engines`. The first run downloads its model (~90 MB, once). The default voice is `af_heart`;
`--voice am_michael` (or any Kokoro voice) changes it. A lesson can keep its choice in `project.json`:

```json
"voice": { "engine": "kokoro", "name": "am_michael" }
```

`--engine` and `--voice` override it for one run. Run `openclass voice` again after editing `script.md`: a scene is
re-spoken only when its text, engine, voice or style changed (each scene's `voice.json` records them). Scenes of one
lesson may come from different engines; they are mixed at one rate.

| Engine | Languages | Cost and setup | Style |
|---|---|---|---|
| `kokoro` (default) | English | free, local; optional install (above) | no |
| `gemini` | many, e.g. Georgian | cloud, about $0.0135 per audio minute; needs `GEMINI_API_KEY` | yes |
| `piper` | many, e.g. Georgian (`ka_GE-natia-medium`) | free, local, offline; `pipx install piper-tts`, voices in `~/.openclass/engines/piper/` | no |

**Gemini.** Voices are Gemini's prebuilt ones (`Kore` by default; e.g. `Kira`). `"style"` sets the delivery, e.g.
`"Read calmly and clearly, like a patient teacher."`; it is sent as director's notes above the
transcript, and every recording made with a style is transcribed and made again if the notes were spoken. A 429
error is a quota (the free tier allows only a few requests a minute and a day): the command stops and says so.

**Piper.** `--voice` is a model name in `~/.openclass/engines/piper/` (download one with
`python3 -m piper.download_voices --data-dir ~/.openclass/engines/piper <name>`) or a path to an `.onnx` file. The
`piper` program is found on the PATH, or set `OPENCLASS_PIPER` to it.

**Adding an engine.** An engine is one async function in `engine/voice.mjs` that loads what it needs and returns
`synth(text, voice, style) → { audio: Float32Array, rate }` with `synth.dispose()`; list it in `ENGINES` with its
default voice. Load heavy packages inside that function with `optional()`, so nothing installs or loads them
until a lesson uses the engine; list them as optional `peerDependencies` in `package.json`.

## 6. Quiz

Each lesson gets `lessons/<id>/quiz.json`: **3–6 multiple-choice questions** that test the lesson's one idea
(start from the plan's *Check yourself* questions). The player shows them over the video when the lesson ends
("Check yourself · 1 of N"); the learner can retry a wrong choice or skip the whole set.

```json
{ "questions": [
  { "q": "A rank-1 update moves the plane along how many directions?",
    "choices": ["None", "One", "As many as the matrix has columns"],
    "answer": 1,
    "why": "One column times one row: every point moves along the same line." }
] }
```

- `answer` is the index of the right choice (0 = first). 2–5 choices per question, 1–8 questions in all
  (aim for 3–6).
- Wrong choices are **plausible**: the mistakes a learner would really make (a swapped dimension, the
  everyday meaning of a term, the step before the right one). No jokes, no "all of the above".
- Ask about the idea, not trivia from the narration; one question = one thing to understand.
- `why` is one line shown after the right answer: the reason, not a repeat of the choice.
- Vary the position of the right answer.

`openclass check <course> <lesson>` validates `quiz.json` with the scenes (a missing quiz is fine; a broken
one is a problem). A lesson without `quiz.json` simply has no quiz.

## Teaching principles (they override "looks cool")

1. **One idea per lesson.** State it in the plan, end the lesson on it.
2. **Start from something familiar**, then bring in the mechanism as the answer.
3. **Pre-teach the vocabulary**: each new term gets its picture before it is used.
4. **Short chapters**: one question = one chapter of 1–2 minutes.
5. **Narration + pictures, not narration + the same text.** On screen: labels, numbers, a few key words.
6. **Show it when you say it.** Labels sit on the part, not in a legend.
7. **Signal what matters**: highlight, zoom or dim the rest.
8. **Cut everything else**: no decorative animation or filler.
9. **One worked example, all the way through**, with real, computed numbers.
10. **Build up, never dump.** A diagram grows one part per beat; before/after states morph instead of cut.
11. **Be correct.** Every claim traces to `sources.md`. Mark illustrative numbers as such.
12. **End with retrieval**: the one-line takeaway, then the quiz (`quiz.json`) asks the "check yourself" questions.
13. **Never a blank screen.** Each chapter opens on its title; the first picture arrives with the first words.
