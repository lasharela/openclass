import { useCallback, useEffect, useRef, useState } from "react"
import { CircleCheckIcon, ListChecksIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { useNavigate, useParams, useSearchParams } from "react-router"
import { AskPanel } from "@/components/AskPanel"
import { CourseSummaryCard } from "@/components/CourseSummaryCard"
import { lastLessonKey } from "@/pages/Course"
import { Header } from "@/components/Header"
import { LottiePlayer, type PlayerHandle } from "@/components/LottiePlayer"
import { QuizOverlay } from "@/components/QuizOverlay"
import { UpNext, type NextLesson } from "@/components/UpNext"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ask, clock, fileUrl, type Mark, getCaptions, getCourse, getListener, getProject, getQuestions, getQuiz, requestVideo, type CaptionLine, type Course, type Project, type Question, type Quiz } from "@/lib/api"
import { readQuizResult, readWatched, saveLessonState, saveQuizResult, saveWatched, type QuizResult } from "@/lib/progress"

/** "## grid" sections of script.md → { grid: "first sentence…" } */
function parseScript(md: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of md.split(/^## +/m).slice(1)) {
    const [head, ...body] = part.split("\n")
    out[head.trim()] = body.join(" ").trim()
  }
  return out
}
const titleCase = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())

export function LessonPage() {
  const { slug = "", lesson = "" } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const player = useRef<PlayerHandle>(null)
  const [course, setCourse] = useState<Course | null>(null)
  const [project, setProject] = useState<Project | null>(null)
  const [script, setScript] = useState<Record<string, string>>({})
  const [questions, setQuestions] = useState<Question[]>([])
  const [alive, setAlive] = useState<boolean | null>(null)
  const [home, setHome] = useState("~/OpenClass")
  const [error, setError] = useState<string | null>(null)
  const [time, setTime] = useState(Number(params.get("t") ?? 0) || 0)
  const [focusKey, setFocusKey] = useState(0)
  const [marks, setMarks] = useState<Mark[]>([])
  const [watched, setWatched] = useState<Set<string>>(() => readWatched(slug, lesson))
  /** undefined while loading, null when the lesson has no quiz */
  const [lines, setLines] = useState<CaptionLine[]>([])
  const [quiz, setQuiz] = useState<Quiz | null | undefined>(undefined)
  const [quizResult, setQuizResult] = useState<QuizResult | null>(() => readQuizResult(slug, lesson))
  /** What covers the video: the quiz, the end-of-lesson card, or nothing. */
  const [overlay, setOverlay] = useState<"quiz" | "next" | null>(null)
  /** Came here from the previous lesson's countdown: start playing once loaded (read once; the URL is cleaned). */
  const [autoPlay] = useState(() => params.get("autoplay") === "1")
  const lastT = useRef<number | null>(null)
  /** A chapter counts as watched when playback runs across its end (not when you jump past it). */
  const onTime = useCallback((t: number) => {
    setTime(t)
    const prev = lastT.current
    lastT.current = t
    if (prev == null || !project || t <= prev || t - prev > 1.5) return
    const done = project.scenes.filter((s) => prev < s.end - 0.3 && t >= s.end - 0.3 && !watched.has(s.id))
    if (!done.length) return
    const next = new Set([...watched, ...done.map((s) => s.id)])
    setWatched(next)
    saveWatched(slug, lesson, next)
  }, [project, watched, slug, lesson])

  const refresh = useCallback(() => getQuestions(slug, lesson).then(setQuestions, () => {}), [slug, lesson])
  useEffect(() => {
    // quiz.json is fetched only when the course says the lesson has one (no 404 per lesson without a quiz)
    getCourse(slug).then((c) => {
      setCourse(c)
      if (c.lessons.find((l) => l.id === lesson)?.quiz) getQuiz(slug, lesson).then(setQuiz)
      else setQuiz(null)
      if (c.lessons.find((l) => l.id === lesson)?.captions) getCaptions(slug, lesson).then(setLines)
      else setLines([])
    }, (e) => { setError(e.message); setQuiz(null) })
    getProject(slug, lesson).then(setProject, (e) => setError(e.message))
    fetch(`/files/${slug}/lessons/${lesson}/script.md`).then((r) => (r.ok ? r.text() : "")).then((t) => setScript(parseScript(t)), () => {})
    getListener().then((l) => { setAlive(l.alive); if (l.home) setHome(l.home) }, () => {})
    refresh()
    localStorage.setItem(lastLessonKey(slug), lesson)
    // Poll instead of a server-sent event stream: a stream holds one of the browser's ~6 connections per host for as
    // long as the tab is open, so several open lessons blocked new tabs from loading.
    const tick = setInterval(() => {
      if (document.hidden) return
      refresh()
      getListener().then((l) => setAlive(l.alive), () => {})
    }, 3000)
    return () => clearInterval(tick)
  }, [slug, lesson, refresh])
  useEffect(() => {
    if (params.has("autoplay")) setParams((p) => { p.delete("autoplay"); return p }, { replace: true })
  }, [params, setParams])

  /** Lesson state for the lesson lists: done = every chapter watched and the quiz (if any) answered or skipped. */
  useEffect(() => {
    if (!project || quiz === undefined) return
    const done = project.scenes.every((s) => watched.has(s.id)) && (!quiz || quizResult != null)
    saveLessonState(slug, lesson, done ? "done" : "progress")
  }, [project, quiz, quizResult, watched, slug, lesson])

  const info = course?.lessons.find((l) => l.id === lesson)
  const title = info?.title ?? lesson
  const current = project?.scenes.find((s) => time >= s.start && time < s.end)?.id
  const idx = course?.lessons.findIndex((l) => l.id === lesson) ?? -1
  const nextInfo = idx >= 0 ? course?.lessons[idx + 1] : undefined
  const next: NextLesson | null = nextInfo ? { n: idx + 2, title: nextInfo.title, ready: nextInfo.status === "built" } : null
  const atEnd = () => !!project && (player.current?.time() ?? 0) >= project.duration - 0.5
  /** The video ran to the end: the quiz first (unless already done or skipped), then what comes next. */
  const onEnded = () => setOverlay(quiz && !quizResult ? "quiz" : "next")
  const finishQuiz = (r: QuizResult) => {
    saveQuizResult(slug, lesson, r)
    setQuizResult(r)
    setOverlay(atEnd() ? "next" : null) // opened mid-lesson from its chip: back to the video
  }
  const seekTo = (t: number) => { setOverlay(null); player.current?.seek(t); setTime(t) }
  const quizState = overlay === "quiz" ? "current" : quizResult ? "done" : "todo"
  return (
    <div className="min-h-svh">
      <Header trail={<><a href="#about" className="truncate hover:text-foreground">{course?.title ?? slug}</a><span>/</span><span className="truncate text-foreground">{title}</span></>} />
      <main className="mx-auto grid max-w-[1600px] gap-6 px-6 py-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-4">
          {error && <Alert variant="destructive"><AlertTitle>Could not open this lesson</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
          {!project && !error && <Skeleton className="aspect-video w-full" />}
          {project && (
            <LottiePlayer
              ref={player}
              base={`/files/${slug}/lessons/${lesson}`}
              project={project}
              lines={lines}
              initialTime={time}
              marks={marks}
              onMarksChange={setMarks}
              poster={info?.thumbnail ? fileUrl(slug, info.thumbnail) : null}
              markers={questions.map((q) => ({ id: q.id, at: q.at, label: q.text }))}
              onTime={onTime}
              onPause={(t) => { setTime(t); setFocusKey((k) => k + 1) }}
              onEnded={onEnded}
              autoPlay={autoPlay}
              overlay={
                overlay === "quiz" && quiz ? <QuizOverlay quiz={quiz} onFinish={finishQuiz} />
                : overlay === "next" ? (
                  <UpNext
                    next={next}
                    onPlay={() => { if (nextInfo) navigate(`/c/${slug}/${nextInfo.id}?autoplay=1`) }}
                    onCancel={() => setOverlay(null)}
                    onReplay={() => { seekTo(0); player.current?.play() }}
                  />
                ) : null
              }
            />
          )}
          {project && (
            <nav aria-label="Chapters" className="flex flex-wrap gap-2">
              {project.scenes.map((s) => {
                const state = s.id === current ? "current" : watched.has(s.id) ? "watched" : "todo"
                return (
                  <button
                    key={s.id}
                    type="button"
                    data-state={state}
                    title={script[s.id]}
                    onClick={() => seekTo(s.start)}
                    className={cn("flex cursor-pointer items-center gap-2 rounded-lg bg-card px-3 py-1.5 text-sm ring-1 ring-foreground/10 transition-colors hover:bg-chip", state === "current" && "bg-warning/15 ring-warning/60 hover:bg-warning/20")}
                  >
                    <CircleCheckIcon aria-hidden className={cn("size-4 shrink-0", state === "watched" ? "text-success" : state === "current" ? "text-warning" : "text-muted-foreground")} />
                    <span className="font-semibold text-foreground tabular-nums">{clock(s.start)}</span>
                    <span>{s.title || titleCase(s.id)}</span>
                  </button>
                )
              })}
              {quiz && (
                <button
                  type="button"
                  data-state={quizState}
                  data-testid="quiz-chip"
                  title="Check yourself"
                  onClick={() => { player.current?.pause(); setOverlay("quiz") }}
                  className={cn("flex cursor-pointer items-center gap-2 rounded-lg bg-card px-3 py-1.5 text-sm ring-1 ring-foreground/10 transition-colors hover:bg-chip", quizState === "current" && "bg-warning/15 ring-warning/60 hover:bg-warning/20")}
                >
                  <ListChecksIcon aria-hidden className={cn("size-4 shrink-0", quizState === "done" ? "text-success" : quizState === "current" ? "text-warning" : "text-muted-foreground")} />
                  <span className="font-semibold text-foreground tabular-nums">{clock(project.duration)}</span>
                  <span>Quiz</span>
                </button>
              )}
            </nav>
          )}
        </div>
        <aside className="flex flex-col gap-4">
          <Card>
            <CardHeader><CardTitle>Ask</CardTitle></CardHeader>
            <CardContent>
              <AskPanel
                at={time}
                questions={questions}
                alive={alive}
                home={home}
                focusKey={focusKey}
                onJump={(t) => { player.current?.pause(); seekTo(t) }}
                marked={marks.length}
                onClearMarks={() => setMarks([])}
                onAsk={async (text) => {
                  player.current?.pause()
                  const at = player.current?.time() ?? time
                  const q = await ask(slug, { lesson, at, text, marks })
                  setMarks([])
                  setQuestions((qs) => [...qs, q])
                }}
                onVideo={async (id) => {
                  const q = await requestVideo(slug, id)
                  setQuestions((qs) => qs.map((x) => (x.id === id ? q : x)))
                }}
              />
            </CardContent>
          </Card>
          {course && <CourseSummaryCard course={course} current={lesson} />}
        </aside>
      </main>
    </div>
  )
}
