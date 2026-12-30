"use client"

import { useRouter } from "next/navigation"
import { useMemo, useState, useTransition } from "react"
import { Check, Plus, Minus, Users, User, ArrowRight, ArrowLeft, X } from "lucide-react"
import { createPlayerOffline, createRoundOffline } from "@/lib/offline-actions"
import type { Player } from "@/lib/types"
import { DEFAULT_TEE, teesForCourse, type SavedCourse } from "@/lib/course"
import { courseHandicap, formatCourseHandicap, MAX_COURSE_HANDICAP, MIN_COURSE_HANDICAP } from "@/lib/handicap"
import { refreshHandicapIndexes } from "@/app/actions/ghin"
import { CourseStep } from "./course-step"
import { GhinControl, type GhinState } from "./ghin-control"
import { playerLabel, shortLabel } from "@/lib/util"
import { Button, Card, PlayerAvatar } from "./ui"

type MatchDraft = {
  type: "singles" | "team"
  teamA: number[]
  teamB: number[]
  nineBet: number
  overallBet: number
}

export function NewRoundWizard({
  players,
  currentPlayer,
  courses,
}: {
  players: Player[]
  currentPlayer: Player
  courses: SavedCourse[]
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [step, setStep] = useState(0)
  const [course, setCourse] = useState<SavedCourse>(courses[0])
  const [addedPlayers, setAddedPlayers] = useState<Player[]>([])
  const roster = useMemo(() => [...players, ...addedPlayers.filter((added) => !players.some((player) => player.id === added.id))], [players, addedPlayers])
  const [selected, setSelected] = useState<number[]>([currentPlayer.id])
  const [handicaps, setHandicaps] = useState<Record<number, number>>({ [currentPlayer.id]: currentPlayer.handicap })
  const [matches, setMatches] = useState<MatchDraft[]>([])
  const [error, setError] = useState<string | null>(null)

  const [ghinState, setGhinState] = useState<Record<number, GhinState>>(() =>
    Object.fromEntries(players.map((p) => [p.id, { ghinNumber: p.ghinNumber ?? null, handicapIndex: p.handicapIndex ?? null }])),
  )
  // Players whose strokes were nudged by hand keep that value instead of the computed one.
  const [manualHcp, setManualHcp] = useState<Set<number>>(() => new Set())
  const [teeName, setTeeName] = useState(DEFAULT_TEE)
  const tees = teesForCourse(course.id)
  const tee = tees.find((t) => t.name === teeName) ?? tees[0] ?? null

  function computedHandicap(id: number) {
    const index = ghinState[id]?.handicapIndex
    return index == null ? null : courseHandicap(index, tee)
  }

  function effectiveHandicap(id: number) {
    const computed = computedHandicap(id)
    return computed != null && !manualHcp.has(id) ? computed : (handicaps[id] ?? 0)
  }

  function refreshIndexes(ids: number[]) {
    const linked = ids.filter((id) => ghinState[id]?.ghinNumber)
    if (linked.length === 0) return
    refreshHandicapIndexes(linked)
      .then((res) => {
        if (!res.ok) return
        setGhinState((s) => {
          const next = { ...s }
          for (const [id, index] of Object.entries(res.indexes)) {
            next[Number(id)] = { ...next[Number(id)], handicapIndex: index }
          }
          return next
        })
      })
      .catch(() => {})
  }

  // add-new-player inline
  const [newName, setNewName] = useState("")
  const [newLast, setNewLast] = useState("")
  const [newUsername, setNewUsername] = useState("")
  const [newPhoto, setNewPhoto] = useState<File | null>(null)
  const [addErr, setAddErr] = useState<string | null>(null)

  const selectedPlayers = useMemo(
    () => selected.map((id) => roster.find((p) => p.id === id)!).filter(Boolean),
    [selected, roster],
  )

  function toggle(id: number, hcp: number) {
    if (!selected.includes(id)) refreshIndexes([id])
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id)
      setHandicaps((h) => ({ ...h, [id]: h[id] ?? hcp }))
      return [...prev, id]
    })
  }

  function addNewPlayer(e: React.FormEvent) {
    e.preventDefault()
    setAddErr(null)
    start(async () => {
      const res = await createPlayerOffline({ name: newName, lastName: newLast || undefined, nickname: newUsername, photo: newPhoto, handicap: 0 })
      if (!res.ok) {
        setAddErr(res.error)
        return
      }
      setAddedPlayers((current) => [...current, res.player])
      setSelected((s) => [...s, res.player.id])
      setHandicaps((h) => ({ ...h, [res.player.id]: 0 }))
      setNewName("")
      setNewLast("")
      setNewUsername("")
      setNewPhoto(null)
    })
  }

  function autoMatch() {
    // Sensible default matches based on the selected group.
    if (selectedPlayers.length === 2) {
      setMatches([{ type: "singles", teamA: [selected[0]], teamB: [selected[1]], nineBet: 10, overallBet: 10 }])
    } else if (selectedPlayers.length === 4) {
      setMatches([
        { type: "team", teamA: [selected[0], selected[1]], teamB: [selected[2], selected[3]], nineBet: 20, overallBet: 20 },
      ])
    } else {
      setMatches([])
    }
  }

  function goToMatches() {
    if (selected.length < 2) {
      setError("Pick at least two players.")
      return
    }
    setError(null)
    if (matches.length === 0) autoMatch()
    setStep(2)
  }

  function addMatch() {
    setMatches((m) => [
      ...m,
      { type: "singles", teamA: [selected[0]], teamB: [selected[1]], nineBet: 10, overallBet: 10 },
    ])
  }

  function updateMatch(i: number, patch: Partial<MatchDraft>) {
    setMatches((m) => m.map((x, idx) => (idx === i ? { ...x, ...patch } : x)))
  }

  function setSide(i: number, side: "teamA" | "teamB", ids: number[]) {
    setMatches((m) => m.map((x, idx) => (idx === i ? { ...x, [side]: ids } : x)))
  }

  function start_() {
    setError(null)
    if (matches.length === 0) {
      setError("Add at least one match.")
      return
    }
    for (const m of matches) {
      if (m.teamA.length === 0 || m.teamB.length === 0) {
        setError("Every match needs players on both sides.")
        return
      }
      if (m.teamA.some((id) => m.teamB.includes(id))) {
        setError("A player can't be on both teams of the same match.")
        return
      }
    }
    start(async () => {
      const res = await createRoundOffline({
        playerIds: selected,
        handicaps: Object.fromEntries(selected.map((id) => [id, effectiveHandicap(id)])),
        matches,
        roster,
        currentPlayerId: currentPlayer.id,
        course,
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      if (res.roundId < 0) {
        // Created offline: no server route exists yet, so head home where the offline round
        // takes over the screen until it finishes syncing.
        router.push("/")
        router.refresh()
        return
      }
      router.push(`/round/${res.roundId}`)
    })
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <div className="mb-7 flex items-center gap-2">
        <StepDot n={1} active={step === 0} done={step > 0} label="Course" />
        <div className="h-px flex-1 bg-[var(--color-border)]" />
        <StepDot n={2} active={step === 1} done={step > 1} label="Players" />
        <div className="h-px flex-1 bg-[var(--color-border)]" />
        <StepDot n={3} active={step === 2} done={false} label="Matches" />
      </div>

      {step === 0 && (
        <CourseStep courses={courses} selectedId={course.id} onSelect={setCourse}
          onContinue={() => {
            refreshIndexes(selected)
            setStep(1)
          }}
        />
      )}

      {step === 1 && (
        <div>
          <h1 className="mb-1 font-display text-3xl tracking-tight sm:text-4xl">Who&apos;s in the group?</h1>
          <p className="mb-6 text-sm text-[var(--color-muted)]">
            Select players, then add GHIN numbers to calculate strokes from each Handicap Index.
          </p>

          {tees.length > 0 && (
            <div className="mb-4">
              <label htmlFor="tee-select" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                Tees
              </label>
              <select
                id="tee-select"
                value={tee?.name}
                onChange={(e) => setTeeName(e.target.value)}
                className="h-11 w-full rounded-full bg-[var(--color-surface-2)] px-4 text-sm outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
              >
                {tees.map((t) => (
                  <option key={t.name} value={t.name}>
                    {`${t.name} · ${t.rating.toFixed(1)} / ${t.slope}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <Card className="ios-list mb-5 overflow-hidden p-0">
            {roster.map((p) => {
              const on = selected.includes(p.id)
              const computed = computedHandicap(p.id)
              return (
                <div
                  key={p.id}
                  className={`flex items-start gap-3 p-3.5 transition-colors sm:px-5 ${on ? "bg-[var(--color-primary)]/[0.06]" : ""}`}
                >
                  <button
                    onClick={() => toggle(p.id, p.handicap)}
                    className={`mt-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors ${
                      on
                        ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                        : "bg-[var(--color-surface-2)] text-transparent"
                    }`}
                    aria-label={on ? `Remove ${p.name}` : `Add ${p.name}`}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={3} />
                  </button>
                  <PlayerAvatar player={p} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
                    <span className="truncate font-medium">{playerLabel(p)}</span>
                    {on && (
                      <GhinControl
                        playerId={p.id}
                        playerName={playerLabel(p)}
                        value={ghinState[p.id] ?? { ghinNumber: null, handicapIndex: null }}
                        courseHandicap={computed}
                        onChange={(next) => {
                          setGhinState((s) => ({ ...s, [p.id]: next }))
                          setManualHcp((m) => {
                            const copy = new Set(m)
                            copy.delete(p.id)
                            return copy
                          })
                        }}
                      />
                    )}
                  </div>
                  {on && (
                    <div className="flex items-center gap-2 pt-0.5 text-xs font-semibold text-[var(--color-muted)]">
                      <span>{computed != null && !manualHcp.has(p.id) ? "Auto" : "HCP"}</span>
                      <HandicapStepper
                        value={effectiveHandicap(p.id)}
                        onChange={(v) => {
                          setHandicaps((h) => ({ ...h, [p.id]: v }))
                          setManualHcp((m) => new Set(m).add(p.id))
                        }}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </Card>

          <Card className="mb-5 p-4 sm:p-5">
            <p className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Plus className="h-4 w-4 text-[var(--color-primary)]" /> Add a new player
            </p>
            <form onSubmit={addNewPlayer} className="flex flex-wrap gap-2">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="First name"
                className="h-11 min-w-32 flex-1 rounded-full bg-[var(--color-surface-2)] px-4 text-sm outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                required
              />
              <input
                value={newLast}
                onChange={(e) => setNewLast(e.target.value)}
                placeholder="Last (if name taken)"
                className="h-11 min-w-32 flex-1 rounded-full bg-[var(--color-surface-2)] px-4 text-sm outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
              />
              <input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Username (optional)"
                maxLength={20}
                className="h-11 min-w-32 flex-1 rounded-full bg-[var(--color-surface-2)] px-4 text-sm outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
              />
              <label className="flex h-11 cursor-pointer items-center rounded-full bg-[var(--color-surface-2)] px-4 text-sm text-[var(--color-muted)]">
                Selfie
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setNewPhoto(e.target.files?.[0] ?? null)} className="sr-only" />
              </label>
              <Button type="submit" variant="outline" disabled={pending}>
                Add
              </Button>
            </form>
            {addErr && <p className="mt-2 text-sm text-[var(--color-danger)]">{addErr}</p>}
          </Card>

          {error && <p className="mb-3 text-sm text-[var(--color-danger)]">{error}</p>}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setStep(0)}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <Button size="lg" className="flex-1" onClick={goToMatches}>
              Next: set up matches <ArrowRight className="h-5 w-5" />
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          <h1 className="mb-1 font-display text-3xl tracking-tight sm:text-4xl">Set the matches</h1>
          <p className="mb-6 text-sm text-[var(--color-muted)]">
            Each match is a Nassau: front 9, back 9, and overall — plus any presses during the round.
          </p>

          <div className="grid gap-2.5">
            {matches.map((m, i) => (
              <Card key={i} className="p-2">
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <div role="radiogroup" aria-label="Match type" className="flex shrink-0 rounded-full bg-[var(--color-surface-2)] p-0.5">
                    {(["singles", "team"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        role="radio"
                        aria-checked={m.type === t}
                        onClick={() => updateMatch(i, { type: t })}
                        className={`h-6 rounded-full px-2 text-[11px] font-semibold capitalize transition-colors ${
                          m.type === t
                            ? "bg-[var(--color-surface)] text-[var(--color-foreground)]"
                            : "text-[var(--color-muted)] hover:text-[var(--color-foreground)]"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <label className="flex flex-1 items-center gap-1 rounded-full bg-[var(--color-surface-2)] py-0.5 pl-2 pr-0.5">
                    <span className="shrink-0 text-[10px] font-semibold text-[var(--color-muted)]">9s $</span>
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      aria-label="Bet per nine (front and back)"
                      placeholder="0"
                      value={m.nineBet || ""}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/^0+(?=\d)/, "")
                        updateMatch(i, { nineBet: raw === "" ? 0 : Number(raw) })
                      }}
                      className="h-5 w-full min-w-10 rounded-full bg-[var(--color-surface)] px-1 text-center font-display text-sm tabular outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    />
                  </label>
                  <label className="flex flex-1 items-center gap-1 rounded-full bg-[var(--color-surface-2)] py-0.5 pl-2 pr-0.5">
                    <span className="shrink-0 text-[10px] font-semibold text-[var(--color-muted)]">18 $</span>
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      aria-label="Bet overall"
                      placeholder="0"
                      value={m.overallBet || ""}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/^0+(?=\d)/, "")
                        updateMatch(i, { overallBet: raw === "" ? 0 : Number(raw) })
                      }}
                      className="h-5 w-full min-w-10 rounded-full bg-[var(--color-surface)] px-1 text-center font-display text-sm tabular outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    />
                  </label>
                  <button
                    onClick={() => setMatches((ms) => ms.filter((_, idx) => idx !== i))}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-danger)]"
                    aria-label="Remove match"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-[1fr_auto_1fr] items-stretch gap-1">
                  <TeamPicker
                    label="Team A"
                    players={selectedPlayers}
                    value={m.teamA}
                    single={m.type === "singles"}
                    disabledIds={m.teamB}
                    onChange={(ids) => setSide(i, "teamA", ids)}
                  />
                  <span className="self-center text-center font-display text-[11px] text-[var(--color-muted)]">vs</span>
                  <TeamPicker
                    label="Team B"
                    players={selectedPlayers}
                    value={m.teamB}
                    single={m.type === "singles"}
                    disabledIds={m.teamA}
                    onChange={(ids) => setSide(i, "teamB", ids)}
                  />
                </div>
              </Card>
            ))}
          </div>

          <Button variant="outline" className="mt-4 w-full" onClick={addMatch}>
            <Plus className="h-4 w-4" /> Add another match
          </Button>

          <PlayerMatchups players={selectedPlayers} matches={matches} />

          {error && <p className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}

          <div className="mt-5 flex gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <Button size="lg" className="flex-1" onClick={start_} disabled={pending}>
              {pending ? "Starting…" : "Start the round"}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function PlayerMatchups({ players, matches }: { players: Player[]; matches: MatchDraft[] }) {
  const byId = new Map(players.map((p) => [p.id, p]))
  const names = (ids: number[]) =>
    ids
      .map((id) => byId.get(id))
      .filter((p): p is Player => Boolean(p))
      .map(shortLabel)
      .join(" & ")

  const views = players
    .map((player) => ({
      player,
      games: matches
        .filter((m) => m.teamA.length > 0 && m.teamB.length > 0)
        .flatMap((m) => {
          const onA = m.teamA.includes(player.id)
          const onB = m.teamB.includes(player.id)
          if (!onA && !onB) return []
          const mine = onA ? m.teamA : m.teamB
          const theirs = onA ? m.teamB : m.teamA
          return [{ us: names(mine), them: names(theirs), nineBet: m.nineBet, overallBet: m.overallBet }]
        }),
    }))

  if (matches.length === 0) return null

  return (
    <section aria-labelledby="player-matchups-heading" className="mt-6">
      <h2 id="player-matchups-heading" className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
        {"Each player's matches"}
      </h2>
      <Card className="ios-list overflow-hidden p-0">
        {views.map(({ player, games }) => (
          <div key={player.id} className="flex items-start gap-2.5 px-3 py-2.5">
            <PlayerAvatar player={player} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-semibold">{shortLabel(player)}</p>
                <span className="shrink-0 text-[11px] text-[var(--color-muted)] tabular">
                  {games.length} {games.length === 1 ? "match" : "matches"}
                </span>
              </div>
              {games.length === 0 ? (
                <p className="text-xs text-[var(--color-muted)]">Not in any match yet</p>
              ) : (
                <ul className="mt-0.5 flex flex-col gap-0.5">
                  {games.map((g, idx) => (
                    <li key={idx} className="flex items-baseline justify-between gap-2 text-xs leading-relaxed">
                      <span className="min-w-0 truncate">
                        <span className="font-medium">{g.us}</span>
                        <span className="text-[var(--color-muted)]"> vs </span>
                        <span>{g.them}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--color-muted)] tabular">
                        ${g.nineBet}/${g.nineBet}/${g.overallBet}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ))}
      </Card>
    </section>
  )
}

function StepDot({ n, active, done, label }: { n: number; active: boolean; done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={`flex h-8 w-8 items-center justify-center rounded-full font-display text-lg ${
          active || done
            ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
            : "bg-[var(--color-surface-2)] text-[var(--color-muted)]"
        }`}
      >
        {done ? <Check className="h-4 w-4" strokeWidth={3} /> : n}
      </span>
      <span className={`text-sm font-medium ${active ? "text-[var(--color-foreground)]" : "text-[var(--color-muted)]"}`}>
        {label}
      </span>
    </div>
  )
}

function HandicapStepper({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const min = MIN_COURSE_HANDICAP
  const max = MAX_COURSE_HANDICAP
  return (
    <div className="flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-background)] p-0.5">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min}
        className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-2)] disabled:cursor-not-allowed disabled:opacity-40"
        aria-label="Decrease handicap"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <span className="w-7 text-center font-display text-base tabular-nums">{formatCourseHandicap(value)}</span>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        disabled={value >= max}
        className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-2)] disabled:cursor-not-allowed disabled:opacity-40"
        aria-label="Increase handicap"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function TeamPicker({
  label,
  players,
  value,
  single,
  disabledIds,
  onChange,
}: {
  label: string
  players: Player[]
  value: number[]
  single: boolean
  disabledIds: number[]
  onChange: (ids: number[]) => void
}) {
  function toggle(id: number) {
    if (single) {
      onChange([id])
      return
    }
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  }
  return (
    <div role="group" aria-label={label} className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] p-1">
      <div className="flex flex-wrap gap-0.5">
        {players.map((p) => {
          const on = value.includes(p.id)
          const disabled = disabledIds.includes(p.id)
          return (
            <button
              key={p.id}
              disabled={disabled}
              onClick={() => toggle(p.id)}
              className={`rounded-full px-1.5 py-px text-[10px] font-medium leading-4 transition-colors ${
                on
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : disabled
                    ? "cursor-not-allowed border border-[var(--color-border)] text-[var(--color-border)]"
                    : "border border-[var(--color-border)] text-[var(--color-foreground)] hover:border-[var(--color-primary)]"
              }`}
            >
              {shortLabel(p)}
            </button>
          )
        })}
      </div>
    </div>
  )
}
