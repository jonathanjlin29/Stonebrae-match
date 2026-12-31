"use client"

import { useState, useTransition } from "react"
import { Loader2 } from "lucide-react"
import { linkGhin, setHandicapIndex, unlinkGhin } from "@/app/actions/ghin"
import { formatCourseHandicap, formatIndex } from "@/lib/handicap"

export type GhinState = { ghinNumber: string | null; handicapIndex: number | null }

export function GhinControl({
  playerId,
  playerName,
  value,
  courseHandicap,
  onChange,
}: {
  playerId: number
  playerName: string
  value: GhinState
  courseHandicap: number | null
  onChange: (next: GhinState) => void
}) {
  const [open, setOpen] = useState(false)
  const [ghin, setGhin] = useState(value.ghinNumber ?? "")
  const [manual, setManual] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  function link(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    start(async () => {
      const res = await linkGhin(playerId, ghin)
      if (!res.ok) return setError(`${res.error} You can enter the index by hand instead.`)
      onChange({ ghinNumber: res.ghinNumber, handicapIndex: res.handicapIndex })
      setOpen(false)
    })
  }

  function saveManual(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    const text = manual.trim()
    const n = text.startsWith("+") ? -Number(text.slice(1)) : Number(text)
    if (text === "" || !Number.isFinite(n)) return setError("Enter an index like 8.4 or +1.2.")
    start(async () => {
      const res = await setHandicapIndex(playerId, n)
      if (!res.ok) return setError(res.error)
      onChange({ ghinNumber: value.ghinNumber, handicapIndex: res.handicapIndex })
      setManual("")
      setOpen(false)
    })
  }

  function unlink() {
    start(async () => {
      const res = await unlinkGhin(playerId)
      if (!res.ok) return setError(res.error)
      setGhin("")
      onChange({ ghinNumber: null, handicapIndex: value.handicapIndex })
    })
  }

  const summary =
    value.handicapIndex != null ? (
      <>
        {value.ghinNumber ? `GHIN ${value.ghinNumber} · ` : ""}Index{" "}
        <span className="font-semibold text-[var(--color-foreground)] tabular-nums">{formatIndex(value.handicapIndex)}</span>
        {courseHandicap != null && (
          <>
            {" → "}
            <span className="font-semibold text-[var(--color-primary)] tabular-nums">{formatCourseHandicap(courseHandicap)}</span>
            {courseHandicap < 0 ? " (gives strokes)" : " strokes"}
          </>
        )}
      </>
    ) : value.ghinNumber ? (
      `GHIN ${value.ghinNumber} · no index on file`
    ) : null

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--color-muted)]">
        {summary && <span className="truncate">{summary}</span>}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="font-semibold text-[var(--color-primary)] hover:underline"
          aria-expanded={open}
        >
          {open ? "Close" : summary ? "Edit" : "Add GHIN"}
        </button>
        {pending && <Loader2 className="h-3 w-3 animate-spin" aria-label="Working" />}
      </div>

      {open && (
        <div className="mt-2 flex flex-col gap-2">
          <form onSubmit={link} className="flex items-center gap-1.5">
            <label className="sr-only" htmlFor={`ghin-${playerId}`}>
              {`GHIN number for ${playerName}`}
            </label>
            <input
              id={`ghin-${playerId}`}
              value={ghin}
              onChange={(e) => setGhin(e.target.value.replace(/\D/g, "").slice(0, 10))}
              inputMode="numeric"
              autoComplete="off"
              placeholder="GHIN number"
              className="h-8 w-32 rounded-full bg-[var(--color-surface-2)] px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />
            <button
              type="submit"
              disabled={pending || ghin.length === 0}
              className="h-8 rounded-full bg-[var(--color-primary)] px-3 text-xs font-semibold text-[var(--color-primary-foreground)] disabled:opacity-40"
            >
              Look up
            </button>
            {value.ghinNumber && (
              <button type="button" onClick={unlink} disabled={pending} className="px-1 text-xs text-[var(--color-muted)] hover:text-[var(--color-danger)]">
                Unlink
              </button>
            )}
          </form>
          <form onSubmit={saveManual} className="flex items-center gap-1.5">
            <label className="sr-only" htmlFor={`index-${playerId}`}>
              {`Handicap Index for ${playerName}`}
            </label>
            <input
              id={`index-${playerId}`}
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              placeholder="or type index, e.g. 8.4"
              className="h-8 w-32 rounded-full bg-[var(--color-surface-2)] px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />
            <button
              type="submit"
              disabled={pending || manual.trim() === ""}
              className="h-8 rounded-full border border-[var(--color-border)] px-3 text-xs font-semibold disabled:opacity-40"
            >
              Save
            </button>
          </form>
          {error && <p className="text-xs text-[var(--color-danger)]">{error}</p>}
        </div>
      )}
    </div>
  )
}
