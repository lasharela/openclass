#!/usr/bin/env node
// openclass — the CLI the skill drives. Every command accepts --home <dir> (default ~/OpenClass or OPENCLASS_HOME).
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HELP = `OpenClass: courses with an AI teacher inside, on your own machine.

  openclass serve [--port N] [--open]          start the local app (default port 3360)
  openclass next [--timeout S]                 wait for a learner's question (exit 0 = got one, 2 = none yet, 3 = another session listens)
  openclass answer <course> <qid> [--file F] [--suggest-video]   save the answer (markdown from --file or stdin)
  openclass video <course> <qid> --later       tell the page the video is not available yet
  openclass new --title T [--description D]    create a course, print its slug and folder
  openclass build <course> <lesson> [scene]    run the scenes' build.mjs and lay out project.json
  openclass voice <course> <lesson> [scene] [--engine E] [--voice V]   speak the script, fit scenes to it, add captions
                                               engines: kokoro (default), gemini (GEMINI_API_KEY), piper; engine and
                                               voice default to project.json "voice", else kokoro / af_heart
  openclass check <course> <lesson> [scene]    validate scenes and quiz.json (exit 1 on problems)
  openclass still <course> <lesson> <scene> [frames,…] [--sheet]   render PNG stills of a scene
  openclass thumb <course> <lesson> <scene> <frame>   save that frame as the lesson's thumbnail.png
  openclass list                               list courses and lesson status

Options: --home <dir>   the course folder (default ~/OpenClass)
`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    home: { type: "string" }, port: { type: "string" }, open: { type: "boolean" }, timeout: { type: "string" },
    file: { type: "string" }, title: { type: "string" }, description: { type: "string" }, sheet: { type: "boolean" }, "suggest-video": { type: "boolean" }, later: { type: "boolean" }, voice: { type: "string" }, engine: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
if (o.home) process.env.OPENCLASS_HOME = o.home;
const [cmd, ...args] = positionals;
const { homeDir } = await import("../core/home.mjs");
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

if (o.help || !cmd) { process.stdout.write(HELP); process.exit(o.help ? 0 : 1); }

const home = homeDir();
const lessonDir = (c, l) => {
  if (!c || !l) fail(`usage: openclass ${cmd} <course> <lesson>`);
  return join(home, c, "lessons", l);
};

try {
  switch (cmd) {
    case "serve": {
      const { startServer } = await import("../server/server.mjs");
      const { url } = await startServer({ home, port: o.port ? Number(o.port) : undefined });
      console.log(`OpenClass → ${url}`);
      if (o.open) (await import("node:child_process")).spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
      break;
    }
    case "next": {
      const { next, ListenerBusy } = await import("../core/inbox.mjs");
      let q;
      try {
        q = await next(home, { timeoutMs: (o.timeout ? Number(o.timeout) : 540) * 1000 });
      } catch (e) {
        if (e instanceof ListenerBusy) fail(e.message, 3);
        throw e;
      }
      if (!q) { console.log("no question yet (run openclass next again)"); process.exit(2); }
      if (q.kind === "video") {
        console.log([
          `video for question: ${q.id}`, `course: ${q.course}`, `lesson: ${q.lesson}`, `at: ${clock(q.at)}`,
          `scene: ${q.context?.scene ?? "-"} (${q.context?.sceneAt ?? 0}s into it)`, "", "the learner asked:", q.text, "", "your text answer:", q.answer ?? "", "",
          "the learner pressed \"Explain with a video\". Make a short answer chapter (see references/answer-video.md).",
        ].join("\n"));
        process.exit(0);
      }
      let marked = "";
      if (q.marks?.length) {
        const { markedStill } = await import("../engine/still.mjs");
        const spots = q.marks.map((m) => (m.w || m.h ? `box ${m.x},${m.y} ${m.w}×${m.h}` : `spot ${m.x},${m.y}`)).join("; ");
        const file = await markedStill(home, q.course, q).catch((e) => `(could not render: ${e.message})`);
        marked = `the learner marked ${q.marks.length} ${q.marks.length === 1 ? "spot" : "spots"} on the frame (1920×1080 pixels): ${spots}\nmarked still: ${file}  (look at it: the marks are what "this" means)`;
      }
      const build = q.context?.scene ? join(home, q.course, "lessons", q.lesson, "scenes", q.context.scene, "build.mjs") : "";
      console.log([
        `question: ${q.id}`, `course: ${q.course}`, `lesson: ${q.lesson}`, `at: ${clock(q.at)}`,
        `scene: ${q.context?.scene ?? "-"} (${q.context?.sceneAt ?? 0}s into it)`, build && `scene build: ${build}`,
        "", "narration for this scene:", q.context?.script || "(no script)", "", "the learner asks:", q.text, marked ? "" : undefined, marked || undefined, "",
        `reply with: openclass answer ${q.course} ${q.id}   (markdown on stdin)`,
      ].filter((x) => x !== false && x !== undefined).join("\n"));
      process.exit(0);
    }
    case "answer": {
      const [course, id] = args;
      if (!course || !id) fail("usage: openclass answer <course> <qid> [--file F]");
      const text = o.file ? readFileSync(o.file, "utf8") : readFileSync(0, "utf8");
      if (!text.trim()) fail("the answer is empty");
      const { answer } = await import("../core/inbox.mjs");
      answer(home, course, id, text, { suggestVideo: !!o["suggest-video"] });
      console.log(`answered ${id}`);
      break;
    }
    case "video": {
      const [course, id] = args;
      if (!course || !id || !o.later) fail("usage: openclass video <course> <qid> --later");
      const { videoLater } = await import("../core/inbox.mjs");
      videoLater(home, course, id);
      console.log(`video for ${id} marked not available yet`);
      break;
    }
    case "new": {
      const { createCourse } = await import("../core/home.mjs");
      const slug = createCourse(home, { title: o.title ?? args.join(" "), description: o.description ?? "" });
      console.log(`${slug}\n${join(home, slug)}`);
      break;
    }
    case "build": {
      const { buildLesson } = await import("../engine/build.mjs");
      const r = await buildLesson(lessonDir(args[0], args[1]), { scene: args[2] });
      for (const id of r.built) console.log(`✓ ${id}`);
      for (const f of r.failed) console.log(`✗ ${f.id}\n${f.error.split("\n").map((l) => `    ${l}`).join("\n")}`);
      process.exit(r.failed.length ? 1 : 0);
    }
    case "voice": {
      const { voiceLesson } = await import("../engine/voice.mjs");
      const r = await voiceLesson(lessonDir(args[0], args[1]), { scene: args[2], engine: o.engine, voice: o.voice });
      for (const id of r.voiced) console.log(`✓ ${id}`);
      for (const id of r.kept) console.log(`= ${id} (unchanged)`);
      for (const id of r.silent) console.log(`- ${id} (no narration in script.md)`);
      break; // no process.exit(): exiting that way with onnxruntime loaded aborts the process
    }
    case "check": {
      const { checkLesson } = await import("../engine/check.mjs");
      const r = await checkLesson(lessonDir(args[0], args[1]), args[2]);
      if (r.ok) console.log("✓ all scenes pass");
      else console.log(r.problems.map((p) => `✗ ${p}`).join("\n"));
      process.exit(r.ok ? 0 : 1);
    }
    case "still": {
      const { stills } = await import("../engine/still.mjs");
      if (!args[2]) fail("usage: openclass still <course> <lesson> <scene> [frames,…] [--sheet]");
      const frames = args[3] ? args[3].split(",").map(Number) : [];
      for (const f of await stills(lessonDir(args[0], args[1]), args[2], frames, { sheet: !!o.sheet })) console.log(f);
      break;
    }
    case "thumb": {
      const { thumbnail } = await import("../engine/still.mjs");
      if (!args[2] || !/^\d+$/.test(args[3] ?? "")) fail("usage: openclass thumb <course> <lesson> <scene> <frame>");
      console.log(await thumbnail(lessonDir(args[0], args[1]), args[2], Number(args[3])));
      break;
    }
    case "list": {
      const { listCourses } = await import("../core/home.mjs");
      for (const c of listCourses(home)) {
        console.log(`${c.title}  (${c.slug})${c.openQuestions ? `  · ${c.openQuestions} open question(s)` : ""}`);
        for (const l of c.lessons) console.log(`  ${l.id}  ${l.status}  ${l.title}`);
      }
      break;
    }
    default:
      fail(`unknown command "${cmd}"\n\n${HELP}`);
  }
} catch (e) {
  fail(`✗ ${e.message}`);
}
