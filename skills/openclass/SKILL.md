---
name: openclass
description: Make animated courses on any topic and answer the learner's questions while they watch. Use when someone wants to learn a topic, make or change a course or lesson, asks about a moment in a lesson, or types /openclass or /openclass new.
---

# OpenClass

A course app on the learner's own machine. **You are the teacher.** OpenClass never calls a model: you do the
thinking, the `openclass` command does the rest (course files, building scenes, checks, stills, the app, questions).

Courses are folders in `~/OpenClass/<course>/`. If `openclass` is not on the PATH, install it once:
`npm install -g github:lasharela/openclass`.

## Commands

| The learner types | You do |
|---|---|
| `/openclass` | Start the app and answer questions (see "Answering questions"). |
| `/openclass new [topic]` | Make a course: ask for a title and what they want to learn, then follow [course-workflow.md](references/course-workflow.md). Plan first, wait for approval, then build one lesson at a time. |

## The CLI

- `openclass serve --open` — the app at http://localhost:3360
- `openclass new --title "…" --description "…"` — a new course folder
- `openclass build <course> <lesson> [scene]` — build scenes
- `openclass voice <course> <lesson> [scene] [--engine E] [--voice V]` — narrate the script and add captions (default engine Kokoro: local, free, optional install)
- `openclass check <course> <lesson> [scene]` — check scenes and `quiz.json` (must print "✓ all scenes pass")
- `openclass still <course> <lesson> <scene> 90,180 --sheet` — pictures of frames, to look at your work
- `openclass thumb <course> <lesson> <scene> <frame>` — set the lesson's thumbnail
- `openclass next` / `openclass answer <course> <id>` — wait for a question / send the answer (`--suggest-video` offers a video)
- `openclass video <course> <id> --later` — a video request you cannot make yet
- `openclass list` — courses and lessons

## Answering questions

1. Run `openclass serve --open` in the background. Tell the learner: "Pause any lesson and ask. I'll answer in the page."
2. Loop: run `openclass next` (waits up to 9 minutes).
   - Exit 0: a question, with the lesson, the moment, its narration and the scene file. Read the scene file if the
     question is about the picture. Write a short answer ([answering.md](references/answering.md)) and pipe it to
     `openclass answer <course> <id>`. Then run `openclass next` again.
   - Exit 2: no question yet. Run it again, say nothing.
   - Exit 3: another session is listening. Tell the learner and stop.

More detail: [listening.md](references/listening.md).

## Making lessons

Plan → script → scenes → check → look at stills → fix → voice → quiz. Details in [course-workflow.md](references/course-workflow.md).
Scenes are Lottie animations written in `scenes/<id>/build.mjs` with `openclass/kit` and `openclass/math`:
rules in [scene-rules.md](references/scene-rules.md), math helpers in [math-lib.md](references/math-lib.md),
a full example in `examples/lora-math/`.

Never show milliseconds or frame numbers to the learner. Times are `m:ss`.
