import { useEffect, useRef, useState, type FormEvent } from "react"
import { SendIcon } from "lucide-react"
import { Markdown } from "@/components/Markdown"
import { ConnectBox } from "@/components/ConnectBox"
import { VideoAction } from "@/components/VideoAction"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { clock, type Question } from "@/lib/api"

type Props = {
  at: number
  questions: Question[]
  focusKey: number
  onAsk: (text: string) => Promise<void>
  onJump: (at: number) => void
  /** Is an agent listening? null while unknown (the form shows). */
  alive: boolean | null
  /** The course folder as the learner types it, e.g. ~/OpenClass. */
  home: string
  onVideo: (id: string) => Promise<void>
  /** How many spots/boxes are marked on the paused frame. */
  marked?: number
  onClearMarks?: () => void
}

/** Ask about the moment you paused on; past questions and answers, newest first. */
export function AskPanel({ at, questions, focusKey, onAsk, onJump, alive, home, onVideo, marked = 0, onClearMarks }: Props) {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (focusKey) box.current?.focus() }, [focusKey])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!text.trim()) return setError("Type a question first")
    setBusy(true)
    try {
      await onAsk(text.trim())
      setText("")
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {alive === false ? <ConnectBox home={home} /> : (
      <form onSubmit={submit} className="flex flex-col gap-2">
        <Field data-invalid={!!error || undefined}>
          <FieldLabel htmlFor="ask">{`Ask about this moment (${clock(at)})`}</FieldLabel>
          <Textarea
            id="ask"
            ref={box}
            rows={3}
            value={text}
            placeholder="What is this? Why does it move that way?"
            onChange={(e) => { setText(e.target.value); setError(null) }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(e) }}
            aria-invalid={!!error || undefined}
          />
          {error && <FieldError>{error}</FieldError>}
          <p className="text-xs text-muted-foreground">
            {marked > 0
              ? <>{marked} marked on the frame · <button type="button" className="underline" onClick={onClearMarks}>Clear</button></>
              : "Paused? Click the video to mark what you mean, or drag a box."}
          </p>
        </Field>
        <Button type="submit" disabled={busy} className="self-end">
          {busy ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
          Ask
        </Button>
      </form>
      )}
      {questions.length > 0 && <Separator />}
      <ScrollArea data-testid="ask-list" className="[&>[data-slot=scroll-area-viewport]]:max-h-[max(14rem,calc(100svh-30rem))] [&>[data-slot=scroll-area-viewport]>div]:!block [&>[data-slot=scroll-area-viewport]>div]:!min-w-0">
      <ol className="flex flex-col gap-4 pr-3">
        {[...questions].reverse().map((q) => (
          <li key={q.id} className="flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <Badge variant="outline" asChild>
                <button type="button" onClick={() => onJump(q.at)} aria-label={`Go to ${clock(q.at)}`}>{clock(q.at)}</button>
              </Badge>
              <p className="text-sm font-medium">{q.text}</p>
            </div>
            {q.answer ? (
              <Markdown className="rounded-lg bg-muted/60 p-3">{q.answer}</Markdown>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Waiting for your agent…</p>
            )}
            {q.answer && <VideoAction q={q} alive={alive} onVideo={onVideo} />}
          </li>
        ))}
      </ol>
      </ScrollArea>
    </div>
  )
}
