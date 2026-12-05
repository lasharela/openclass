import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeDir, slugify, listCourses, readCourse, createCourse } from "../core/home.mjs";
import { lessonStatus } from "../core/status.mjs";

let home;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "oc-home-"));
  process.env.OPENCLASS_HOME = home;
});

describe("home", () => {
  it("slugify", () => {
    expect(slugify("LoRA, visually!")).toBe("lora-visually");
    expect(slugify("Ünïcode / slashes")).toBe("unicode-slashes");
    expect(() => slugify("")).toThrow();
    expect(() => slugify("   ")).toThrow();
    expect(slugify("  !!  ")).toBe("course");
  });

  it("createCourse makes unique slugs", () => {
    expect(createCourse(home, { title: "LoRA, visually", description: "d" })).toBe("lora-visually");
    expect(createCourse(home, { title: "LoRA, visually", description: "d" })).toBe("lora-visually-2");
    const c = JSON.parse(readFileSync(join(home, "lora-visually", "course.json"), "utf8"));
    expect(c).toMatchObject({ title: "LoRA, visually", description: "d", kind: "generated", lessons: [] });
    expect(() => createCourse(home, { title: "   ", description: "" })).toThrow();
  });

  it("seeds the example", () => {
    rmSync(home, { recursive: true });
    expect(homeDir()).toBe(home);
    const cs = listCourses(home);
    expect(cs.map((c) => c.slug)).toEqual(["lora-math"]);
    expect(cs[0].title).toBe("LoRA, visually");
    expect(cs[0].lessons).toEqual([{ id: "01-math-tour", title: "A tour of the math", status: "built", description: expect.any(String), thumbnail: expect.stringMatching(/^lessons\/01-math-tour\/thumbnail\.png\?v=\d+$/), quiz: false, captions: false }]);
    expect(cs[0].thumbnail).toBe(cs[0].lessons[0].thumbnail);
    expect(cs[0].openQuestions).toBe(0);
  });

  it("readCourse returns the plan and throws NotFound", () => {
    homeDir();
    expect(readCourse(home, "lora-math").plan).toContain("The one idea");
    expect(() => readCourse(home, "nope")).toThrow(/not found/i);
    expect(() => readCourse(home, "../etc")).toThrow(/not found/i);
  });

  it("status of partial lessons", () => {
    const slug = createCourse(home, { title: "Partial", description: "" });
    const cdir = join(home, slug);
    const c = JSON.parse(readFileSync(join(cdir, "course.json"), "utf8"));
    c.lessons = [{ id: "01-a", title: "A" }, { id: "02-b", title: "B" }, { id: "03-c", title: "C" }];
    writeFileSync(join(cdir, "course.json"), JSON.stringify(c));
    mkdirSync(join(cdir, "lessons/02-b"), { recursive: true });
    writeFileSync(join(cdir, "lessons/02-b/script.md"), "## x\nhi\n");
    writeFileSync(join(cdir, "lessons/02-b/project.json"), JSON.stringify({ scenes: [{ id: "x", start: 0, end: 1 }] }));
    mkdirSync(join(cdir, "lessons/03-c"), { recursive: true });
    writeFileSync(join(cdir, "lessons/03-c/script.md"), "x");
    writeFileSync(join(cdir, "lessons/03-c/project.json"), "{garbage");
    expect(lessonStatus(join(cdir, "lessons/01-a"))).toBe("planned");
    expect(lessonStatus(join(cdir, "lessons/02-b"))).toBe("scripted");
    expect(lessonStatus(join(cdir, "lessons/03-c"))).toBe("broken");
    const got = listCourses(home).find((x) => x.slug === slug);
    expect(got.lessons.map((l) => l.status)).toEqual(["planned", "scripted", "broken"]);
  });

  it("a lottie.json that breaks after a first look is seen as broken", () => {
    const d = join(home, "lesson");
    mkdirSync(join(d, "scenes/x"), { recursive: true });
    writeFileSync(join(d, "script.md"), "x");
    writeFileSync(join(d, "project.json"), JSON.stringify({ scenes: [{ id: "x" }] }));
    writeFileSync(join(d, "scenes/x/lottie.json"), "{}");
    expect(lessonStatus(d)).toBe("built");
    writeFileSync(join(d, "scenes/x/lottie.json"), "{broken");
    expect(lessonStatus(d)).toBe("broken");
  });

  it("non-Latin titles still make a course", () => {
    expect(createCourse(home, { title: "Математика", description: "" })).toBe("course");
    expect(createCourse(home, { title: "ქართული ენა", description: "" })).toBe("course-2");
    expect(JSON.parse(readFileSync(join(home, "course-2", "course.json"), "utf8")).title).toBe("ქართული ენა");
  });

  it("malformed shapes never throw", () => {
    const mk = (slug, course, project) => {
      mkdirSync(join(home, slug, "lessons/01-a"), { recursive: true });
      writeFileSync(join(home, slug, "course.json"), course);
      writeFileSync(join(home, slug, "lessons/01-a/script.md"), "x");
      if (project !== undefined) writeFileSync(join(home, slug, "lessons/01-a/project.json"), project);
    };
    mk("a-null", "null");
    mk("b-null-lesson", JSON.stringify({ title: "B", lessons: [null, { id: "01-a" }] }));
    mk("c-null-project", JSON.stringify({ title: "C", lessons: [{ id: "01-a" }] }), "null");
    mk("d-null-scene", JSON.stringify({ title: "D", lessons: [{ id: "01-a" }] }), JSON.stringify({ scenes: [null] }));
    mk("e-lessons-string", JSON.stringify({ title: "E", lessons: "nope" }));
    const cs = listCourses(home);
    expect(cs).toHaveLength(5);
    expect(cs.find((c) => c.slug === "a-null").broken).toBe(true);
    expect(cs.find((c) => c.slug === "c-null-project").lessons[0].status).toBe("broken");
    expect(cs.find((c) => c.slug === "d-null-scene").lessons[0].status).toBe("broken");
    expect(() => readCourse(home, "b-null-lesson")).not.toThrow();
  });

  it("a course with a broken course.json does not break the list", () => {
    mkdirSync(join(home, "junk"));
    writeFileSync(join(home, "junk", "course.json"), "{nope");
    mkdirSync(join(home, "not-a-course"));
    expect(() => listCourses(home)).not.toThrow();
    expect(listCourses(home).map((c) => c.slug)).not.toContain("not-a-course");
  });

  it("lesson and course thumbnails", () => {
    const slug = createCourse(home, { title: "Thumbs" });
    const c = join(home, slug);
    writeFileSync(join(c, "course.json"), JSON.stringify({ title: "Thumbs", lessons: [{ id: "01-a" }, { id: "02-b" }] }));
    mkdirSync(join(c, "lessons/01-a"), { recursive: true });
    mkdirSync(join(c, "lessons/02-b"), { recursive: true });
    let s = listCourses(home).find((x) => x.slug === slug);
    expect(s.thumbnail).toBeNull();
    expect(s.lessons[0].thumbnail).toBeNull();
    writeFileSync(join(c, "lessons/02-b/thumbnail.png"), "png");
    s = listCourses(home).find((x) => x.slug === slug);
    expect(s.lessons[1].thumbnail).toMatch(/^lessons\/02-b\/thumbnail\.png\?v=\d+$/);
    expect(s.thumbnail).toBe(s.lessons[1].thumbnail); // first lesson that has one
    writeFileSync(join(c, "thumbnail.png"), "png");
    expect(readCourse(home, slug).thumbnail).toMatch(/^thumbnail\.png\?v=\d+$/); // the course's own wins
  });

  it("lessons carry their one-line description", () => {
    const slug = createCourse(home, { title: "Desc" });
    writeFileSync(join(home, slug, "course.json"), JSON.stringify({ title: "Desc", lessons: [{ id: "01-a", title: "A", description: "The one idea." }, { id: "02-b" }] }));
    const c = readCourse(home, slug);
    expect(c.lessons.map((l) => l.description)).toEqual(["The one idea.", ""]);
  });
});
