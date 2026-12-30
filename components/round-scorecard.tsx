"use client"

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
  import { Flag, Flame, TrendingUp, Swords, CheckCircle2, Lock, RefreshCw, Trash2, Copy, Link2, ArrowRight, HandCoins, ChevronDown, Bird, Pencil, Check, X } from "lucide-react"
import { deleteRound } from "@/app/actions/rounds"
import { saveScoreOffline, addPressOffline, completeRoundOffline, updatePressAmountOffline } from "@/lib/offline-actions"
import { cachePage, enqueueMutation, getQueuedMutations } from "@/lib/offline-store"
import {
  computeMatchMoney,
  computeMatchStatus,
  computeSegmentStatus,
  getMatchStatusLabel,
  isBounceBack,
  birdieStreakEndingAt,
  relToPar,
  getStrokesGiven,
  matchStrokeMap,
  matchStrokeCounts,
  backBetOf,
  defaultPressAmount,
  nextUnplayedHole,
  pressEndHole,
  pressStartRange,
} from "@/lib/nassau"
import { MatchEditor } from "./match-editor"
import { MatchCompactList } from "./match-compact"
import { computeSettlement } from "@/lib/settlement"
import { COURSE, type Hole } from "@/lib/course"
import type { Match, Press, Round, Scores } from "@/lib/types"
import { formatMoney, moneyClass, shortLabel } from "@/lib/util"
import { Button, Card, Badge, PlayerAvatar, SegmentedControl } from "./ui"

type Celebration = { type: "bounce" | "fire" | "birdie"; name: string; detail: string; key: number }
type Tab = "matches" | "scorecard" | "money"

export function RoundScorecard({
  round,
  currentPlayerId,
  isAdmin = false,
  isPublicView = false,
}: {
  round: Round
  currentPlayerId: number | null
  isAdmin?: boolean
  isPublicView?: boolean
}) {
  const router = useRouter()
  const [, start] = useTransition()
  const [scores, setScores] = useState<Scores>(() => clone(round.scores))
  const [matches, setMatches] = useState<Match[]>(() => round.matches)
  const [addingMatch, setAddingMatch] = useState(false)
  const [celebration, setCelebration] = useState<Celebration | null>(null)
  const celebrationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [completing, setCompleting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [tab, setTab] = useState<Tab>("scorecard")
  const [matchView, setMatchView] = useState<"cards" | "compact">("cards")
  const [editingMatchId, setEditingMatchId] = useState<number | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  // Cells the user has typed into but that haven't been confirmed saved yet. A refetch that lands
  // mid-edit must not clobber these, or the score the user just typed appears to "delete itself."
  const dirtyRef = useRef<Set<string>>(new Set())
  // Matches/presses removed on this device, so a stale server response can't bring them back.
  const removedRef = useRef<RemovedLocally>({ matchIds: new Set(), pressKeys: new Set() })

  const players = round.players.map((p) => ({
    id: p.id,
    name: p.name,
    lastName: p.lastName,
    nickname: p.nickname,
    photoUrl: p.photoUrl,
    handicap: p.roundHandicap,
  }))
  const courseHoles: Hole[] = round.holes?.length === 18 ? round.holes : COURSE.holes
  const lowestHandicap = players.length > 0 ? Math.min(...players.map((p) => p.handicap)) : 0
  const isActive = round.status === "active"
  const canEditScores = !isPublicView && (isActive || isAdmin)
  const canEditMatches = !isPublicView && (isAdmin || currentPlayerId != null)

  // Keep local state in sync whenever the server component re-fetches (poll or manual refresh),
  // but preserve any cell that's still being edited/saved so in-flight input isn't overwritten.
  useEffect(() => {
    setScores((prev) => mergeScores(round.scores, prev, dirtyRef.current))
    setMatches((prev) => mergeMatches(round.matches, prev, removedRef.current))
  }, [round])

  // After a reload, scores still waiting in the offline queue aren't in the server data yet.
  // Re-apply them so a refresh never shows older numbers than what was typed on this device.
  useEffect(() => {
    let cancelled = false
    void getQueuedMutations().then((queued) => {
      if (cancelled) return
      const pending = queued.filter(
        (m) => m.action === "saveScore" && (m.payload as { roundId?: number })?.roundId === round.id,
      )
      if (pending.length === 0) return
      setScores((prev) => {
        const next = clone(prev)
        for (const m of pending) {
          const { playerId, hole, strokes } = m.payload as { playerId: number; hole: number; strokes: number | null }
          if (!next[playerId]) next[playerId] = Array(18).fill(null)
          next[playerId][hole] = strokes
          dirtyRef.current.add(`${playerId}:${hole}`)
        }
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [round.id])

  // Keep a local copy of the round so an offline direct visit to this page (or the shared public
  // link) can still render the last known scores instead of an empty shell.
  useEffect(() => {
    void cachePage(`round:${round.id}`, round)
  }, [round])

  // Everyone viewing an active round gets a periodic re-sync so scores/presses/money stay current
  // without needing push infrastructure.
  useEffect(() => {
    if (!isActive) return
    const interval = setInterval(() => {
      router.refresh()
    }, 5 * 60 * 1000)
    return () => clearInterval(interval)
  }, [isActive, router])

  function manualRefresh() {
    setRefreshing(true)
    router.refresh()
    setTimeout(() => setRefreshing(false), 600)
  }

  const totals = useMemo(() => {
    const t: Record<number, number> = {}
    for (const p of players) t[p.id] = 0
    for (const m of matches) {
      const { money } = computeMatchMoney(m, scores, players, courseHoles)
      for (const [id, amt] of Object.entries(money)) t[Number(id)] = (t[Number(id)] ?? 0) + amt
    }
    return t
  }, [matches, scores, players, courseHoles])

  // Stroke dots follow each match's real allocation (overrides, straight up, no-par-3 shifting).
  // A player in several matches gets a dot wherever any of their matches gives them a stroke.
  const holeStrokes = useMemo(() => {
    const out: Record<number, number[]> = {}
    for (const m of matches) {
      const map = matchStrokeMap(m, players, courseHoles)
      for (const [id, perHole] of Object.entries(map)) {
        const prev = out[Number(id)] ?? Array(18).fill(0)
        out[Number(id)] = prev.map((v, i) => Math.max(v, perHole[i] ?? 0))
      }
    }
    return out
  }, [matches, players, courseHoles])

  function strokesOn(playerId: number, handicap: number, holeIndex: number) {
    const fromMatches = holeStrokes[playerId]
    if (fromMatches) return fromMatches[holeIndex] ?? 0
    return getStrokesGiven(handicap, lowestHandicap, courseHoles[holeIndex].hcp)
  }

  function fireCelebration(c: Omit<Celebration, "key">) {
    if (celebrationTimer.current) clearTimeout(celebrationTimer.current)
    setCelebration({ ...c, key: Date.now() })
    celebrationTimer.current = setTimeout(() => setCelebration(null), 2000)
  }

  function dismissCelebration() {
    if (celebrationTimer.current) clearTimeout(celebrationTimer.current)
    setCelebration(null)
  }

  function updateScore(playerId: number, hole: number, raw: string) {
    const value = raw === "" ? null : Math.max(1, Math.min(15, Number(raw)))
    dirtyRef.current.add(`${playerId}:${hole}`)
    setScores((prev) => {
      const next = clone(prev)
      if (!next[playerId]) next[playerId] = Array(18).fill(null)
      next[playerId][hole] = value
      if (value != null) {
        const holes = next[playerId]
        const player = players.find((p) => p.id === playerId)
        if (isBounceBack(holes, hole, courseHoles) && player) {
          fireCelebration({ type: "bounce", name: shortLabel(player), detail: "Bounce Back" })
        } else {
          const streak = birdieStreakEndingAt(holes, hole, courseHoles)
          if (streak >= 2 && player) {
            fireCelebration({ type: "fire", name: shortLabel(player), detail: `Fire Hot · ${streak} in a row` })
          } else if (
            player &&
            currentPlayerId != null &&
            playerId === currentPlayerId &&
            relToPar(value, courseHoles[hole].par) === "birdie"
          ) {
            fireCelebration({ type: "birdie", name: shortLabel(player), detail: "Birdie!" })
          }
        }
      }
      return next
    })
  }

  function commitScore(playerId: number, hole: number) {
    const value = scores[playerId]?.[hole] ?? null
    // Deliberately don't clear dirtyRef here: a background refresh in flight when this save
    // started can still land afterward carrying pre-save data. The sync effect below is the
    // sole authority for clearing a cell's dirty flag, and only does so once the server value
    // it received actually agrees with what's on screen — so a stale refresh can never wipe out
    // a value that hasn't been confirmed saved yet.
    start(async () => {
      await saveScoreOffline(round.id, playerId, hole, value)
    })
  }

  function pressScope(
    match: Match,
    scope: "front" | "back" | "overall",
    amount: number,
    fixedStartHole?: number,
  ): { ok: true } | { ok: false; reason: string } {
    const [start_, end] = pressStartRange(scope)
    const startHole = fixedStartHole ?? nextUnplayedHole(match, scores, start_, end)
    if (startHole == null) {
      return { ok: false, reason: "There are no holes left to press on this segment." }
    }
    // Who pressed is the side that was down going into the press's first hole, so retroactive
    // presses only look at holes played before the chosen start.
    const status =
      startHole > start_
        ? computeSegmentStatus(match, scores, players, start_, startHole - 1, courseHoles)
        : { holes: [], finalStatusA: 0 }
    const viewerSide: "A" | "B" = currentPlayerId != null && match.teamB.includes(currentPlayerId) ? "B" : "A"
    const initiatedBy: "A" | "B" =
      status.holes.length > 0 && status.finalStatusA !== 0 ? (status.finalStatusA > 0 ? "B" : "A") : viewerSide
    start(async () => {
      const res = await addPressOffline(round.id, match.id, scope, startHole, initiatedBy, amount)
      if (res.ok) {
        setMatches((prev) =>
          prev.map((m) =>
            m.id === match.id
              ? {
                  ...m,
                  presses: [...m.presses, { id: `local-${Date.now()}`, matchId: match.id, scope, startHole, initiatedBy, amount }],
                }
              : m,
          ),
        )
      }
    })
    return { ok: true }
  }

  function finish() {
    setCompleting(true)
    start(async () => {
      await completeRoundOffline(round.id)
      router.push("/")
      router.refresh()
    })
  }

  function handleDelete() {
    setDeleting(true)
    setDeleteError(null)
    start(async () => {
      const res = await deleteRound(round.id)
      if (res.ok) {
        router.push("/")
        router.refresh()
      } else {
        setDeleting(false)
        setConfirmingDelete(false)
        setDeleteError(res.error)
      }
    })
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <CelebrationOverlay celebration={celebration} onDismiss={dismissCelebration} />

      <div className="mb-7 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-3xl tracking-tight sm:text-4xl">Match Scorecard</h1>
          {round.courseName ? (
            <p className="text-sm text-[var(--color-muted)]">{round.courseName}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={manualRefresh}
            aria-label="Refresh scorecard"
            title="Refresh scorecard"
            className="rounded-full p-2 text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-foreground)]"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          {!isPublicView && (isActive ? (
            <Button
              onClick={finish}
              disabled={completing}
              variant="gold"
              className="h-8 px-2.5 text-xs"
              aria-label={completing ? "Finishing round" : "Complete round"}
              title={completing ? "Finishing…" : "Complete round"}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Badge className="gap-1.5 bg-[var(--color-gold)]/15 text-[var(--color-gold)]">
              <Lock className="h-3.5 w-3.5" /> Final
            </Badge>
          ))}
          {!isPublicView && (isAdmin || (currentPlayerId != null && currentPlayerId === round.createdBy)) &&
            (confirmingDelete ? (
              <div className="flex items-center gap-1.5">
                <Button onClick={handleDelete} disabled={deleting} variant="danger">
                  <Trash2 className="h-4 w-4" /> {deleting ? "Deleting…" : "Confirm Delete"}
                </Button>
                <button
                  onClick={() => setConfirmingDelete(false)}
                  disabled={deleting}
                  className="rounded-full px-3 py-2 text-sm text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-foreground)]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmingDelete(true)}
                aria-label="Delete round"
                title="Delete round"
                className="rounded-full p-2 text-[var(--color-muted)] hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)]"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ))}
        </div>
      </div>

      {!isPublicView && <SharePanel roundId={round.id} />}

      {deleteError ? (
        <div className="mb-4 rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-4 py-2.5 text-sm text-[var(--color-danger)]">
          {deleteError}
        </div>
      ) : null}

      <div className="mb-6">
        <SegmentedControl
          value={tab}
          onChange={setTab}
          options={[
            { value: "scorecard", label: "Scorecard" },
            { value: "matches", label: "Matches" },
            { value: "money", label: "Money" },
          ]}
        />
      </div>

      <section className={`mb-6 ${tab === "money" ? "" : "hidden"}`}>
        <MoneyTab matches={matches} scores={scores} players={players} totals={totals} courseHoles={courseHoles} />
      </section>

      <section className={`mb-6 flex flex-col gap-3 ${tab === "matches" ? "" : "hidden"}`}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-[var(--color-muted)]">
            {matches.length} {matches.length === 1 ? "match" : "matches"}
          </p>
          <SegmentedControl
            value={matchView}
            onChange={setMatchView}
            options={[
              { value: "cards", label: "Cards" },
              { value: "compact", label: "Compact" },
            ]}
          />
        </div>
        {matchView === "compact" && (
          <MatchCompactList
            matches={matches}
            scores={scores}
            players={players}
            courseHoles={courseHoles}
            currentPlayerId={currentPlayerId}
            canEdit={canEditMatches}
            onEdit={(id) => {
              setEditingMatchId(id)
              setMatchView("cards")
            }}
          />
        )}
        <div className={`grid gap-3 ${matchView === "cards" ? "" : "hidden"}`}>
          {matches.map((m) => (
            <MatchCard
              key={m.id}
              roundId={round.id}
              match={m}
              scores={scores}
              players={players}
              courseHoles={courseHoles}
              isActive={isActive}
              canEdit={canEditMatches}
              editing={editingMatchId === m.id}
              onEditingChange={(open) => setEditingMatchId(open ? m.id : null)}
              currentPlayerId={currentPlayerId}
              onPress={pressScope}
                onSaved={(updated) => {
                  for (const p of m.presses) {
                    const stillThere = updated.presses.some(
                      (u) => u.id === p.id || (u.scope === p.scope && u.startHole === p.startHole),
                    )
                    if (!stillThere) removedRef.current.pressKeys.add(pressKey(m.id, p))
                  }
                  for (const u of updated.presses) removedRef.current.pressKeys.delete(pressKey(m.id, u))
                  setMatches((prev) => prev.map((mm) => (mm.id === updated.id ? updated : mm)))
                }}
                onDeleted={(id) => {
                  removedRef.current.matchIds.add(id)
                  setMatches((prev) => prev.filter((mm) => mm.id !== id))
                setEditingMatchId(null)
              }}
            />
          ))}
        </div>
        {canEditMatches && isActive && (
          <div className="mt-3">
            {addingMatch ? (
              <Card className="p-4">
                <MatchEditor
                  mode="create"
                  roundId={round.id}
                  match={{
                    id: 0,
                    roundId: round.id,
                    type: "singles",
                    teamA: [],
                    teamB: [],
                    nineBet: matches[0]?.nineBet ?? 5,
                    backBet: matches[0]?.backBet ?? matches[0]?.nineBet ?? 5,
                    overallBet: matches[0]?.overallBet ?? 5,
                    straightUp: false,
                    presses: [],
                  } as unknown as Match}
                  players={players}
                  onSaved={(created) => {
                    setMatches((prev) => [...prev, created])
                    setMatchView("cards")
                  }}
                  onClose={() => setAddingMatch(false)}
                />
              </Card>
            ) : (
              <button
                onClick={() => setAddingMatch(true)}
                className="w-full rounded-full border border-dashed border-[var(--color-border)] px-4 py-2.5 text-sm font-semibold text-[var(--color-muted)] transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-foreground)]"
              >
                + Add match
              </button>
            )}
          </div>
        )}
      </section>

      <Card className={`mb-6 overflow-x-auto p-0 ${tab === "scorecard" ? "hidden sm:block" : "hidden"}`}>
        <table className="w-full min-w-[900px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--color-border)] text-[var(--color-muted)]">
              <th className="sticky left-0 z-10 bg-[var(--color-surface)] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                Player
              </th>
              {courseHoles.map((h) => (
                <th key={h.hole} className="px-1.5 py-3 text-center font-medium tabular">
                  <div>{h.hole}</div>
                  <div className="text-[10px] opacity-70">Par {h.par}</div>
                  <div className="text-[10px] font-semibold text-[var(--color-primary)]">HCP {h.hcp}</div>
                </th>
              ))}
              <th className="px-2 py-3 text-center text-xs font-semibold uppercase tracking-wide text-[var(--color-foreground)]">
                Tot
              </th>
              <th className="px-2 py-3 text-center text-xs font-semibold uppercase tracking-wide text-[var(--color-foreground)]">
                <abbr title="Front 9 score vs par" className="no-underline">F9 +/-</abbr>
              </th>
              <th className="px-2 py-3 text-center text-xs font-semibold uppercase tracking-wide text-[var(--color-foreground)]">
                <abbr title="Back 9 score vs par" className="no-underline">B9 +/-</abbr>
              </th>
              <th className="px-2 py-3 text-center text-xs font-semibold uppercase tracking-wide text-[var(--color-foreground)]">
                <abbr title="18-hole score vs par" className="no-underline">+/-</abbr>
              </th>
              <th className="px-3 py-3 text-center text-xs font-semibold uppercase tracking-wide">Money</th>
            </tr>
          </thead>
          <tbody>
            {players.map((p) => {
              const holes = scores[p.id] ?? Array(18).fill(null)
              const tot = holes.reduce((s: number, v) => (v != null ? s + v : s), 0)
              const playedAny = holes.some((v: number | null) => v != null)
              return (
                <tr key={p.id} className="border-b border-[var(--color-border)] last:border-0">
                  <td className="sticky left-0 z-10 bg-[var(--color-surface)] px-4 py-2 font-medium">
                    <div className="flex items-center gap-2">
                      <PlayerAvatar player={p} size="sm" />
                      <span>{shortLabel(p)}</span>
                    </div>
                  </td>
                  {holes.map((v: number | null, h: number) => {
                    const rel = relToPar(v, courseHoles[h].par)
                    const relClass =
                      rel === "eagle"
                        ? "text-[var(--color-gold)]"
                        : rel === "birdie"
                          ? "text-[var(--color-primary)]"
                          : rel === "bogey"
                            ? "text-[var(--color-muted)]"
                            : rel === "double+"
                              ? "text-[var(--color-danger)]"
                              : "text-[var(--color-foreground)]"
                    return (
                      <td key={h} className="px-1 py-1.5 text-center">
                        <div className="relative inline-flex items-center justify-center">
                          {strokesOn(p.id, p.handicap, h) > 0 ? (
                            <span
                              aria-label={`${shortLabel(p)} gets a stroke on hole ${courseHoles[h].hole}`}
                              title="Stroke received"
                              className="absolute -right-0.5 -top-0.5 z-10 h-1.5 w-1.5 rounded-full bg-[var(--color-primary)]"
                            />
                          ) : null}
                          {canEditScores ? (
                          <input
                            type="number"
                            inputMode="numeric"
                            value={v ?? ""}
                            onChange={(e) => updateScore(p.id, h, e.target.value)}
                            onBlur={() => commitScore(p.id, h)}
                            className={`h-9 w-9 rounded-full bg-[var(--color-surface-2)] text-center font-semibold tabular outline-none transition-shadow focus:ring-2 focus:ring-[var(--color-primary)] ${relClass}`}
                          />
                          ) : (
                            <span className={`inline-flex h-9 w-9 items-center justify-center font-semibold tabular ${relClass}`}>
                              {v ?? "–"}
                            </span>
                          )}
                        </div>
                      </td>
                    )
                  })}
                  <td className="px-2 py-2 text-center font-display text-lg tabular">{playedAny ? tot : "–"}</td>
                  {[scoreToPar(holes, courseHoles, 0, 8), scoreToPar(holes, courseHoles, 9, 17)].map((diff, i) => (
                    <td key={i} className={`px-2 py-2 text-center font-display text-base tabular ${toParClass(diff)}`}>
                      {formatToPar(diff)}
                    </td>
                  ))}
                  <td
                    className={`px-2 py-2 text-center font-display text-lg tabular ${toParClass(scoreToPar(holes, courseHoles))}`}
                  >
                    {formatToPar(scoreToPar(holes, courseHoles))}
                  </td>
                  <td className={`px-3 py-2 text-center font-display text-lg tabular ${moneyClass(totals[p.id] ?? 0)}`}>
                    {formatMoney(totals[p.id] ?? 0)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Card>

      {/* Mobile: holes stack as rows so players scroll down through the round instead of side to side. */}
      <Card className={`mb-6 overflow-hidden p-0 sm:hidden ${tab === "scorecard" ? "" : "hidden"}`}>
        <div className="max-h-[65vh] overflow-y-auto">
          <div
            className="grid text-sm"
            style={{ gridTemplateColumns: `48px repeat(${players.length}, minmax(0,1fr))` }}
          >
            <div className="sticky top-0 z-10 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              Hole
            </div>
            {players.map((p) => (
              <div
                key={p.id}
                className="sticky top-0 z-10 flex flex-col items-center gap-1 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-1 py-1.5"
              >
                <PlayerAvatar player={p} size="sm" />
                <span className="max-w-full truncate text-[9px] font-semibold">{shortLabel(p)}</span>
              </div>
            ))}

            {courseHoles.map((h, hIdx) => (
              <Fragment key={h.hole}>
                <div className="flex flex-col items-center justify-center border-b border-[var(--color-border)] px-1 py-1.5 text-[var(--color-muted)]">
                  <span className="font-display text-sm leading-none text-[var(--color-foreground)]">{h.hole}</span>
                  <span className="text-[9px] leading-none opacity-70">Par {h.par}</span>
                  <span className="text-[9px] font-semibold leading-none text-[var(--color-primary)]">HCP {h.hcp}</span>
                </div>
                {players.map((p) => {
                  const v = scores[p.id]?.[hIdx] ?? null
                  const rel = relToPar(v, h.par)
                  const relClass =
                    rel === "eagle"
                      ? "text-[var(--color-gold)]"
                      : rel === "birdie"
                        ? "text-[var(--color-primary)]"
                        : rel === "bogey"
                          ? "text-[var(--color-muted)]"
                          : rel === "double+"
                            ? "text-[var(--color-danger)]"
                            : "text-[var(--color-foreground)]"
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-center border-b border-[var(--color-border)] px-1 py-1"
                    >
                      <div className="relative inline-flex items-center justify-center">
                        {strokesOn(p.id, p.handicap, hIdx) > 0 ? (
                          <span
                            aria-label={`${shortLabel(p)} gets a stroke on hole ${h.hole}`}
                            title="Stroke received"
                            className="absolute -right-0.5 -top-0.5 z-10 h-1.5 w-1.5 rounded-full bg-[var(--color-primary)]"
                          />
                        ) : null}
                        {canEditScores ? (
                        <input
                          type="number"
                          inputMode="numeric"
                          value={v ?? ""}
                          onChange={(e) => updateScore(p.id, hIdx, e.target.value)}
                          onBlur={() => commitScore(p.id, hIdx)}
                          className={`h-10 w-10 rounded-full bg-[var(--color-surface-2)] text-center font-semibold tabular outline-none transition-shadow focus:ring-2 focus:ring-[var(--color-primary)] ${relClass}`}
                        />
                        ) : (
                          <span className={`inline-flex h-10 w-10 items-center justify-center font-semibold tabular ${relClass}`}>
                            {v ?? "–"}
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}

                {hIdx === 8 && (
                  <>
                    <div className="flex items-center justify-center border-b border-[var(--color-border)] bg-[var(--color-surface-2)]/50 px-1 py-1.5 text-[9px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
                      Out
                    </div>
                    {players.map((p) => {
                      const holes = scores[p.id] ?? Array(18).fill(null)
                      const out = sumRange(holes, 0, 8)
                      const diff = scoreToPar(holes, courseHoles, 0, 8)
                      return (
                        <div
                          key={p.id}
                          className="flex flex-col items-center justify-center gap-0.5 border-b border-[var(--color-border)] bg-[var(--color-surface-2)]/50 px-1 py-1.5 text-sm font-semibold tabular"
                        >
                          <span>{out ?? "–"}</span>
                          <span className={`text-xs leading-none ${toParClass(diff)}`}>{formatToPar(diff)}</span>
                        </div>
                      )
                    })}
                  </>
                )}

                {hIdx === 17 && (
                  <>
                    <div className="flex items-center justify-center border-b border-[var(--color-border)] bg-[var(--color-surface-2)]/50 px-1 py-1.5 text-[9px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
                      In
                    </div>
                    {players.map((p) => {
                      const holes = scores[p.id] ?? Array(18).fill(null)
                      const inn = sumRange(holes, 9, 17)
                      const diff = scoreToPar(holes, courseHoles, 9, 17)
                      return (
                        <div
                          key={p.id}
                          className="flex flex-col items-center justify-center gap-0.5 border-b border-[var(--color-border)] bg-[var(--color-surface-2)]/50 px-1 py-1.5 text-sm font-semibold tabular"
                        >
                          <span>{inn ?? "–"}</span>
                          <span className={`text-xs leading-none ${toParClass(diff)}`}>{formatToPar(diff)}</span>
                        </div>
                      )
                    })}
                  </>
                )}
              </Fragment>
            ))}

            <div className="flex items-center justify-center border-b border-[var(--color-border)] px-1 py-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              Tot
            </div>
            {players.map((p) => {
              const holes = scores[p.id] ?? Array(18).fill(null)
              const tot = holes.reduce((s: number, v) => (v != null ? s + v : s), 0)
              const playedAny = holes.some((v: number | null) => v != null)
              return (
                <div
                  key={p.id}
                  className="flex items-center justify-center border-b border-[var(--color-border)] px-1 py-2 font-display text-base tabular"
                >
                  {playedAny ? tot : "–"}
                </div>
              )
            })}

            <div className="flex items-center justify-center border-b border-[var(--color-border)] px-1 py-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              <abbr title="Score vs par" className="no-underline">+/-</abbr>
            </div>
            {players.map((p) => {
              const diff = scoreToPar(scores[p.id] ?? Array(18).fill(null), courseHoles)
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-center border-b border-[var(--color-border)] px-1 py-2 font-display text-base tabular ${toParClass(diff)}`}
                >
                  {formatToPar(diff)}
                </div>
              )
            })}

            <div className="flex items-center justify-center px-1 py-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              $
            </div>
            {players.map((p) => (
              <div
                key={p.id}
                className={`flex items-center justify-center px-1 py-2 font-display text-base tabular ${moneyClass(totals[p.id] ?? 0)}`}
              >
                {formatMoney(totals[p.id] ?? 0)}
              </div>
            ))}
          </div>
        </div>
      </Card>
    </div>
  )
}

function SharePanel({ roundId }: { roundId: number }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  // Start empty on both server and the client's first (hydrating) render so the markup matches,
  // then fill in the real origin-dependent URL once mounted in the browser.
  const [shareUrl, setShareUrl] = useState("")

  useEffect(() => {
    setShareUrl(`${window.location.origin}/share/${roundId}`)
  }, [roundId])

  async function copyUrl() {
    await navigator.clipboard.writeText(shareUrl || `${window.location.origin}/share/${roundId}`)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="mb-5 rounded-xl border border-[var(--color-gold)]/25 bg-[var(--color-gold)]/8">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-[var(--color-foreground)]"
      >
        <span className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-[var(--color-gold)]" /> Public score link
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[var(--color-muted)] transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="px-4 pb-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input readOnly value={shareUrl} aria-label="Public score URL" className="min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs text-[var(--color-muted)]" />
            <Button onClick={copyUrl} variant="outline" className="shrink-0"><Copy className="h-4 w-4" /> {copied ? "Copied" : "Copy link"}</Button>
          </div>
          <p className="mt-2 text-xs text-[var(--color-muted)]">Anyone with this link can view live scores and matches without signing in.</p>
        </div>
      )}
    </div>
  )
}

function MatchCard({
  roundId,
  match,
  scores,
  players,
  courseHoles,
  isActive,
  canEdit,
  editing,
  onEditingChange,
  currentPlayerId,
  onPress,
  onSaved,
  onDeleted,
}: {
  roundId: number
  match: Match
  scores: Scores
  players: { id: number; name: string; lastName: string | null; nickname: string | null; handicap: number }[]
  courseHoles: Hole[]
  isActive: boolean
  canEdit: boolean
  editing: boolean
  onEditingChange: (open: boolean) => void
  currentPlayerId: number | null
  onPress: (
    match: Match,
    scope: "front" | "back" | "overall",
    amount: number,
    fixedStartHole?: number,
  ) => { ok: true } | { ok: false; reason: string }
  onSaved: (match: Match) => void
  onDeleted: (matchId: number) => void
}) {
  const [pressOpen, setPressOpen] = useState(false)
  const [pressChoice, setPressChoice] = useState<PressChoice | null>(null)
  const [pressAmount, setPressAmount] = useState("")
  const [pressStart, setPressStart] = useState<number | null>(null)
  const [pressError, setPressError] = useState<string | null>(null)

  const byId = Object.fromEntries(players.map((p) => [p.id, p]))
  const teamAName = match.teamA.map((id) => shortLabel(byId[id])).join(" & ")
  const teamBName = match.teamB.map((id) => shortLabel(byId[id])).join(" & ")
  const teamAPlayers = match.teamA.map((id) => byId[id]).filter(Boolean)
  const teamBPlayers = match.teamB.map((id) => byId[id]).filter(Boolean)
  const strokeCounts = matchStrokeCounts(match, players)
  const strokeReceivers = [...match.teamA, ...match.teamB].filter((id) => (strokeCounts[id] ?? 0) > 0)
  const strokeSummary = match.straightUp
    ? "No strokes (straight up)"
    : strokeReceivers.length === 0
      ? "No strokes"
      : `Strokes: ${strokeReceivers.map((id) => `${shortLabel(byId[id])} ${strokeCounts[id]}`).join(", ")}`

  const front = computeSegmentStatus(match, scores, players, 0, 8, courseHoles)
  const back = computeSegmentStatus(match, scores, players, 9, 17, courseHoles)
  const overall = computeSegmentStatus(match, scores, players, 0, 17, courseHoles)

  const frontLabel = front.holes.length ? (front.frozen ? front.closeoutLabel! : getMatchStatusLabel(front.finalStatusA)) : "N/A"
  const backLabel = back.holes.length ? (back.frozen ? back.closeoutLabel! : getMatchStatusLabel(back.finalStatusA)) : "N/A"
  const overallLabel = overall.holes.length
    ? overall.frozen
      ? overall.closeoutLabel!
      : getMatchStatusLabel(overall.finalStatusA)
    : "N/A"
  const currentTeam = currentPlayerId != null && match.teamB.includes(currentPlayerId) ? "B" : "A"
  const teamSign = currentTeam === "B" ? -1 : 1
  const frontStatus = front.holes.length ? front.finalStatusA * teamSign : 0
  const backStatus = back.holes.length ? back.finalStatusA * teamSign : 0
  const overallStatus = overall.holes.length ? overall.finalStatusA * teamSign : 0
  const statusTone = overallStatus < 0
    ? "border-[var(--color-danger)]/45 bg-[var(--color-danger)]/10"
    : overallStatus > 0
      ? "border-[var(--color-primary)]/45 bg-[var(--color-primary)]/10"
      : "border-[var(--color-match-square)]/45 bg-[var(--color-match-square)]/10"

  // Every segment stays pressable during an active round so a press can be added retroactively
  // to any hole that's already been played (or the next one up).
  const pressable = (["front", "back", "overall"] as const).filter(() => isActive)
  const latestStartFor = (s: "front" | "back" | "overall") => {
    const [lo, hi] = pressStartRange(s)
    return nextUnplayedHole(match, scores, lo, hi) ?? hi
  }
  const choices: PressChoice[] = [
    ...pressable,
    ...(isActive && nextUnplayedHole(match, scores, ...pressStartRange("back")) === ALOHA_HOLE ? (["aloha"] as const) : []),
  ]
  const canPressAny = choices.length > 0
  const scopeName = (s: PressChoice) =>
    s === "front" ? "Front Nine" : s === "back" ? "Back Nine" : s === "overall" ? "Overall" : "Aloha (18th)"

  function openPress(choice: PressChoice) {
    setPressChoice(choice)
    const suggested = choice === "aloha" ? match.overallBet : defaultPressAmount(match, choice)
    setPressAmount(suggested ? String(suggested) : "")
    setPressStart(choice === "aloha" ? ALOHA_HOLE : latestStartFor(choice))
    setPressError(null)
  }

  function closePress() {
    setPressOpen(false)
    setPressChoice(null)
    setPressAmount("")
    setPressStart(null)
    setPressError(null)
  }

  function confirmPress() {
    if (!pressChoice) return
    const amount = Math.round(Math.max(0, Number(pressAmount) || 0))
    const result =
      pressChoice === "aloha"
        ? onPress(match, "back", amount, ALOHA_HOLE)
        : onPress(match, pressChoice, amount, pressStart ?? latestStartFor(pressChoice))
    if (result.ok) {
      closePress()
    } else {
      setPressError(result.reason)
    }
  }

  return (
    <Card className={`p-2.5 sm:p-5 transition-colors ${statusTone}`}>
      <div className="mb-1.5 flex items-center justify-between gap-1 sm:mb-4 sm:flex-wrap sm:gap-2">
        <div className="flex min-w-0 items-center gap-1 text-xs font-semibold sm:gap-2 sm:text-base">
          <Flag className="hidden h-4 w-4 shrink-0 text-[var(--color-primary)] sm:block" />
          <div className="hidden -space-x-2 sm:flex">
            {teamAPlayers.map((p) => (
              <PlayerAvatar key={p.id} player={p} size="sm" />
            ))}
          </div>
          <span className="truncate">{teamAName}</span>
          <span className="shrink-0 font-display text-[10px] text-[var(--color-muted)] sm:text-sm">vs</span>
          <span className="truncate">{teamBName}</span>
          <div className="hidden -space-x-2 sm:flex">
            {teamBPlayers.map((p) => (
              <PlayerAvatar key={p.id} player={p} size="sm" />
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {match.straightUp && (
            <Badge className="px-1.5 text-[9px] sm:text-[10px]" title="Straight up — no handicap">
              <span className="sm:hidden">SU</span>
              <span className="hidden sm:inline">Straight up</span>
            </Badge>
          )}
          {match.noPar3Strokes && !match.straightUp && (
            <Badge className="px-1.5 text-[9px] sm:text-[10px]" title="No handicap strokes on par 3s">
              <span className="sm:hidden">No P3</span>
              <span className="hidden sm:inline">No par 3 strokes</span>
            </Badge>
          )}
          <Badge className="px-1.5 text-[9px] tabular sm:px-2.5 sm:text-xs">
            ${match.nineBet}/${backBetOf(match)}/${match.overallBet}
          </Badge>
          {canEdit && !editing && (
            <button
              onClick={() => onEditingChange(true)}
              aria-label="Edit match"
              title="Edit match"
              className="rounded-full p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-foreground)] sm:p-1.5"
            >
              <Pencil className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
          )}
        </div>
      </div>
      <p className="mb-1.5 truncate text-[11px] leading-tight text-[var(--color-muted)] tabular sm:mb-3 sm:text-xs">
        {strokeSummary}
      </p>
      <div className="grid grid-cols-3 items-start gap-1 sm:gap-1.5">
        <div className="grid content-start gap-1">
          <StatusRow label="Front" value={frontLabel} status={frontStatus} frozen={front.frozen} />
          <HoleTimeline holes={front.holes} teamSign={teamSign} />
        </div>
        <div className="grid content-start gap-1">
          <StatusRow label="Back" value={backLabel} status={backStatus} frozen={back.frozen} />
          <HoleTimeline holes={back.holes} teamSign={teamSign} />
        </div>
        <div className="grid content-start gap-1">
          <StatusRow label="Overall" value={overallLabel} status={overallStatus} frozen={overall.frozen} />
          <HoleTimeline holes={overall.holes} teamSign={teamSign} />
        </div>
      </div>
      {match.presses.length > 0 && (
          <div className="mt-1 grid grid-cols-2 gap-1 sm:mt-2.5 sm:grid-cols-6">
          {match.presses.map((p) => (
            <PressRow
              key={p.id}
              roundId={roundId}
              press={p}
              match={match}
              scores={scores}
              players={players}
              courseHoles={courseHoles}
              currentPlayerId={currentPlayerId}
              onAmountSaved={(pressId, amount) =>
                onSaved({ ...match, presses: match.presses.map((pr) => (pr.id === pressId ? { ...pr, amount } : pr)) })
              }
            />
          ))}
        </div>
      )}
      {canPressAny && (
        <div className="mt-1.5 border-t border-[var(--color-border)] pt-1.5 sm:mt-4 sm:pt-4">
          {!pressOpen ? (
            <button
              onClick={() => setPressOpen(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--color-gold)] px-4 py-1 text-xs font-bold sm:py-2.5 sm:text-sm text-[#2a1e00] shadow-[0_4px_10px_-2px_hsl(45_90%_50%/0.5)] transition-transform active:scale-[0.98] hover:brightness-105"
            >
              <Swords className="h-4 w-4" /> Press
            </button>
          ) : !pressChoice ? (
            <div className="flex flex-wrap items-center gap-2">
              {choices.map((s) => (
                <button
                  key={s}
                  onClick={() => openPress(s)}
                  className={`flex-1 rounded-full px-4 py-2.5 text-[9px] font-semibold transition-colors ${
                    s === "aloha"
                      ? "bg-[var(--color-gold)]/15 text-[var(--color-gold)] ring-1 ring-[var(--color-gold)]/40 hover:bg-[var(--color-gold)]/25"
                      : "bg-[var(--color-surface-2)] hover:bg-[var(--color-border)]"
                  }`}
                >
                  {s === "aloha" ? "Aloha · 18th" : `Press ${scopeName(s)}`}
                </button>
              ))}
              <button
                onClick={closePress}
                className="rounded-full px-4 py-2.5 text-sm font-semibold text-[var(--color-muted)] hover:text-[var(--color-foreground)]"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[9px]">
                <span className="font-semibold">
                  {pressChoice === "aloha" ? "Aloha on 18 for" : `Press ${scopeName(pressChoice)} for`}
                </span>
                <span className="text-[var(--color-muted)]">$</span>
                <input
                  type="number"
                  autoFocus
                  inputMode="numeric"
                  placeholder="0"
                  value={pressAmount}
                  onChange={(e) => setPressAmount(e.target.value)}
                  className="h-9 w-20 rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 text-center font-semibold tabular outline-none focus:border-[var(--color-primary)]"
                />
                {pressChoice !== "aloha" && (
                  <label className="flex items-center gap-1.5">
                    <span className="text-[var(--color-muted)]">from hole</span>
                    <select
                      value={pressStart ?? latestStartFor(pressChoice)}
                      onChange={(e) => setPressStart(Number(e.target.value))}
                      aria-label="Press starting hole"
                      className="h-9 rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 font-semibold tabular outline-none focus:border-[var(--color-primary)]"
                    >
                      {Array.from(
                        { length: latestStartFor(pressChoice) - pressStartRange(pressChoice)[0] + 1 },
                        (_, i) => pressStartRange(pressChoice)[0] + i,
                      ).map((h) => (
  <option key={h} value={h}>
  {h + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  onClick={confirmPress}
                  className="rounded-full bg-[var(--color-gold)] px-4 py-2 font-bold text-[#2a1e00] transition-transform active:scale-95 hover:brightness-105"
                >
                  Confirm
                </button>
                <button
                  onClick={closePress}
                  className="rounded-full px-3 py-2 font-semibold text-[var(--color-muted)] hover:text-[var(--color-foreground)]"
                >
                  Cancel
                </button>
              </div>
              {pressError && (
                <p className="text-sm font-medium text-[var(--color-danger)]" role="alert">
                  {pressError}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {editing && (
        <MatchEditor
          roundId={roundId}
          match={match}
          players={players}
          courseHoles={courseHoles}
          onSaved={onSaved}
          onDeleted={onDeleted}
          onClose={() => onEditingChange(false)}
        />
      )}
    </Card>
  )
}

function PressRow({
  roundId,
  press,
  match,
  scores,
  players,
  courseHoles,
  currentPlayerId,
  onAmountSaved,
}: {
  roundId: number
  press: Press
  match: Match
  scores: Scores
  players: { id: number; name: string; lastName: string | null; nickname: string | null; handicap: number }[]
  courseHoles: Hole[]
  currentPlayerId: number | null
  onAmountSaved: (pressId: string, amount: number) => void
}) {
  const [editingAmount, setEditingAmount] = useState(false)
  const end = pressEndHole(press.scope)
  const status = computeSegmentStatus(match, scores, players, press.startHole, end, courseHoles)
  const label = status.holes.length
    ? status.frozen
      ? status.closeoutLabel!
      : getMatchStatusLabel(status.finalStatusA)
    : "N/A"
  const currentTeam = currentPlayerId != null && match.teamB.includes(currentPlayerId) ? "B" : "A"
  const teamSign = currentTeam === "B" ? -1 : 1
  const isAloha = press.scope === "back" && press.startHole === ALOHA_HOLE
  const statusVal = status.holes.length ? status.finalStatusA * teamSign : 0
  const statusTone =
    statusVal < 0
      ? "[--chip-tint:var(--color-danger)]"
      : statusVal > 0
        ? "[--chip-tint:var(--color-primary)]"
        : "[--chip-tint:var(--color-match-square)]"

  const scopeShort = press.scope === "overall" ? "O" : press.scope === "front" ? "F" : "B"
  const scopeName = press.scope === "overall" ? "Overall" : press.scope === "front" ? "Front" : "Back"

  return (
    <div className={`liquid-glass-chip rounded-lg sm:rounded-xl px-1.5 py-1 text-[8px] leading-tight transition-colors ${statusTone}`}>
      <div className="flex items-center gap-1 whitespace-nowrap font-semibold">
        <span className="text-[10px] font-bold uppercase text-[var(--color-gold)]">{isAloha ? "Aloha" : "Press"}</span>
        {!isAloha && (
          <span className="tabular text-[var(--color-muted)]" title={`${scopeName} · started hole ${press.startHole + 1}`}>
            {scopeShort}
            {press.startHole + 1}
          </span>
        )}
        <button
          onClick={() => setEditingAmount(true)}
          aria-label={`Edit press amount, currently $${press.amount}`}
          aria-haspopup="dialog"
          className="ml-auto text-[12px] font-bold tabular text-[var(--color-primary)] underline underline-offset-2"
        >
          ${press.amount}
        </button>
      </div>
      {editingAmount && (
        <PressAmountEditor
          roundId={roundId}
          matchId={match.id}
          press={press}
          onDone={() => setEditingAmount(false)}
          onSaved={(amount) => onAmountSaved(press.id, amount)}
        />
      )}
      <div className="mt-0.5 flex items-center gap-1 text-[10px] font-normal tracking-tight">
        <span className="shrink-0">{label}</span>
        {status.frozen && <Lock className="h-2 w-2 shrink-0 text-[var(--color-gold)]" aria-label="Frozen" />}
      </div>
      <HoleSquares holes={status.holes} teamSign={teamSign} />
    </div>
  )
}

function PressAmountEditor({
  roundId,
  matchId,
  press,
  onDone,
  onSaved,
}: {
  roundId: number
  matchId: number
  press: Press
  onDone: () => void
  onSaved: (amount: number) => void
}) {
  const [amount, setAmount] = useState(press.amount ? String(press.amount) : "")
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)

  async function save() {
    if (pending) return
    const value = Math.round(Math.max(0, Number(amount) || 0))
    if (value === press.amount) return onDone()
    setError(false)
    setPending(true)
    // A stalled server-action response (e.g. a slow page revalidation) must not leave the
    // dialog stuck on "Saving". After the timeout, queue the write for offline sync instead;
    // setting an amount is idempotent, so a late server success plus a replay is harmless.
    const timedOut = Symbol("timeout")
    try {
      const result = await Promise.race([
        updatePressAmountOffline(roundId, matchId, press.id, value),
        new Promise<typeof timedOut>((resolve) => setTimeout(() => resolve(timedOut), 8000)),
      ])
      if (result === timedOut) {
        await enqueueMutation("updatePressAmount", { roundId, matchId, pressId: press.id, amount: value })
      }
      onSaved(value)
      onDone()
    } catch {
      setError(true)
      setPending(false)
    }
  }

  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    inputRef.current?.select()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  const titleId = `press-amount-title-${press.id}`

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => {
        // The close event is async; a dev-mode effect re-run may already have reopened the dialog.
        if (!dialogRef.current?.open) onDone()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onDone()
      }}
      className="m-auto w-[min(22rem,calc(100%-2rem))] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-0 text-[var(--color-foreground)] backdrop:bg-[color-mix(in_srgb,var(--color-background)_75%,transparent)] backdrop:backdrop-blur-sm"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
        className="flex flex-col gap-4 p-5 text-sm leading-relaxed"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col">
            <h2 id={titleId} className="text-base font-semibold">
              Edit press amount
            </h2>
            <p className="text-xs text-[var(--color-muted)]">Currently ${press.amount}</p>
          </div>
          <button
            type="button"
            onClick={onDone}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--color-muted)] hover:bg-[var(--color-border)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--color-muted)]">New amount</span>
          <div
            className={`flex h-14 items-center gap-2 rounded-xl border bg-[var(--color-surface-2)] px-4 focus-within:border-[var(--color-primary)] ${
              error ? "border-[var(--color-danger)]" : "border-[var(--color-border)]"
            }`}
          >
            <span className="text-2xl font-semibold text-[var(--color-muted)]">$</span>
            <input
              ref={inputRef}
              type="number"
              inputMode="numeric"
              min={0}
              autoFocus
              aria-invalid={error}
              placeholder="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-2xl font-bold tabular outline-none"
            />
          </div>
        </label>

        {error && (
          <p role="alert" className="text-xs text-[var(--color-danger)]">
            {"Couldn't save. Try again."}
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onDone}
            className="h-11 flex-1 rounded-full border border-[var(--color-border)] font-semibold text-[var(--color-foreground)] hover:bg-[var(--color-border)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={pending}
            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--color-primary)] font-semibold text-[var(--color-primary-foreground)] disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
            {pending ? "Saving..." : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function MoneyTab({
  matches,
  scores,
  players,
  totals,
  courseHoles,
}: {
  matches: Match[]
  scores: Scores
  players: { id: number; name: string; lastName: string | null; nickname: string | null; handicap: number }[]
  totals: Record<number, number>
  courseHoles: Hole[]
}) {
  const byId = Object.fromEntries(players.map((p) => [p.id, p]))
  const sortedPlayers = [...players].sort((a, b) => (totals[b.id] ?? 0) - (totals[a.id] ?? 0))
  const settlement = computeSettlement(totals, players)

  return (
    <div className="grid gap-4">
      <Card className="p-4 sm:p-5">
        <h2 className="mb-3 font-display text-lg tracking-tight">Balances</h2>
        <div className="grid gap-2">
          {sortedPlayers.map((p) => (
            <div key={p.id} className="flex items-center justify-between rounded-2xl bg-[var(--color-surface-2)] px-4 py-2.5">
              <div className="flex items-center gap-2 font-medium">
                <PlayerAvatar player={p} size="sm" />
                <span>{shortLabel(p)}</span>
              </div>
              <span className={`font-display text-lg tabular ${moneyClass(totals[p.id] ?? 0)}`}>
                {formatMoney(totals[p.id] ?? 0)}
              </span>
            </div>
          ))}
        </div>
      </Card>

      <Card className="p-4 sm:p-5">
        <h2 className="mb-3 flex items-center gap-2 font-display text-lg tracking-tight">
          <HandCoins className="h-5 w-5 text-[var(--color-gold)]" /> Settle Up
        </h2>
        {settlement.length === 0 ? (
          <p className="text-sm text-[var(--color-muted)]">All square — no money owed.</p>
        ) : (
          <div className="grid gap-2">
            {settlement.map((t, i) => (
              <div key={i} className="flex items-center justify-between rounded-2xl bg-[var(--color-surface-2)] px-4 py-2.5">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span>{shortLabel(byId[t.from])}</span>
                  <ArrowRight className="h-4 w-4 text-[var(--color-muted)]" />
                  <span>{shortLabel(byId[t.to])}</span>
                </div>
                <span className="font-display text-lg tabular text-[var(--color-primary)]">${t.amount}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-4 sm:p-5">
        <h2 className="mb-3 font-display text-lg tracking-tight">Match Breakdown</h2>
        <div className="grid gap-3">
          {matches.map((m) => {
            const teamAName = m.teamA.map((id) => shortLabel(byId[id])).join(" & ")
            const teamBName = m.teamB.map((id) => shortLabel(byId[id])).join(" & ")
            const { results } = computeMatchMoney(m, scores, players, courseHoles)
            const segments: { label: string; winner: "A" | "B" | "halved" | null; amount: number }[] = [
              { label: "Front", winner: results.front, amount: m.nineBet },
              { label: "Back", winner: results.back, amount: m.nineBet },
              { label: "Overall", winner: results.overall, amount: m.overallBet },
            ]
            return (
              <div key={m.id} className="rounded-2xl border border-[var(--color-border)] p-3.5">
                <p className="mb-2.5 text-sm font-semibold">
                  {teamAName} <span className="text-[var(--color-muted)]">vs</span> {teamBName}
                </p>
                <div className="grid gap-1.5">
                  {segments.map((s) => (
                    <MoneySegmentRow
                      key={s.label}
                      label={s.label}
                      winner={s.winner}
                      amount={s.amount}
                      winnerName={s.winner === "A" ? teamAName : s.winner === "B" ? teamBName : null}
                    />
                  ))}
                  {m.presses.map((p) => {
                    const scopeLabel = p.scope === "overall" ? "Overall" : p.scope === "front" ? "Front" : "Back"
                    const winner = results.pressResults[p.id]
                    const amount = p.amount ?? (p.scope === "overall" ? m.overallBet : m.nineBet)
                    return (
                      <MoneySegmentRow
                        key={p.id}
                        label={`Press · ${scopeLabel} · hole ${p.startHole + 1}`}
                        winner={winner}
                        amount={amount}
                        winnerName={winner === "A" ? teamAName : winner === "B" ? teamBName : null}
                        indent
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </Card>
    </div>
  )
}

function MoneySegmentRow({
  label,
  winner,
  amount,
  winnerName,
  indent = false,
}: {
  label: string
  winner: "A" | "B" | "halved" | null
  amount: number
  winnerName: string | null
  indent?: boolean
}) {
  const outcome = winner === null ? "Not settled" : winner === "halved" ? "Halved" : `${winnerName} won`
  return (
    <div className={`flex items-center justify-between text-sm ${indent ? "ml-3 text-[var(--color-muted)]" : ""}`}>
      <span className={indent ? "" : "font-medium"}>{label}</span>
      <div className="flex items-center gap-2">
        <span className="text-[var(--color-muted)]">{outcome}</span>
        {winner && winner !== "halved" ? <span className="font-semibold tabular text-[var(--color-primary)]">${amount}</span> : null}
      </div>
    </div>
  )
}

function StatusRow({
  label,
  value,
  status = 0,
  frozen = false,
}: {
  label: string
  value: string
  status?: number
  frozen?: boolean
}) {
  const tone =
    status < 0
      ? "bg-[var(--color-danger)]/10"
      : status > 0
        ? "bg-[var(--color-primary)]/10"
        : "bg-[var(--color-surface-2)]"
  return (
    <div className={`flex h-[29px] items-center justify-between gap-1 overflow-hidden rounded-lg px-2 transition-colors sm:h-[36px] sm:rounded-xl sm:px-3 ${tone}`}>
      <div className="min-w-0">
        <p className="text-[9px] font-semibold uppercase tracking-wide text-[var(--color-muted)] sm:text-[10px]">{label}</p>
        <p className="truncate font-display text-xs tracking-tight sm:text-sm">{value}</p>
      </div>
      {frozen ? (
        <Badge
          className="shrink-0 gap-1 bg-[var(--color-gold)]/15 px-1 py-0 text-[10px] text-[var(--color-gold)] sm:px-2"
          title="Match is mathematically decided"
        >
          <Lock className="h-3 w-3" /> <span className="hidden sm:inline">Frozen</span>
        </Badge>
      ) : null}
    </div>
  )
}

// Hole-by-hole timeline: one colored box per hole played (from the viewer's perspective) —
// green for a hole won, blue for a halved hole, red for a hole lost. Stops at the freeze point
// since `holes` is already truncated there.
function HoleTimeline({
  holes,
  teamSign,
  className = "",
}: {
  holes: { hole: number; holeWinner: "A" | "B" | "halved" }[]
  teamSign: number
  className?: string
}) {
  if (holes.length === 0) return null
  return (
    <div className={`flex gap-0.5 sm:flex-wrap sm:gap-1 ${className}`}>
      {holes.map(({ hole, holeWinner }) => {
        const outcome =
          holeWinner === "halved" ? "push" : (holeWinner === "A" ? 1 : -1) * teamSign > 0 ? "won" : "lost"
        const tone =
          outcome === "won"
            ? "bg-[var(--color-primary)]/70 sm:bg-[var(--color-primary)]/20 text-[var(--color-primary)]"
            : outcome === "push"
              ? "bg-[var(--color-match-square)]/70 sm:bg-[var(--color-match-square)]/25 text-[var(--color-match-square)]"
              : "bg-[var(--color-danger)]/70 sm:bg-[var(--color-danger)]/20 text-[var(--color-danger)]"
        return (
          <span
            key={hole}
            title={`Hole ${hole + 1} · ${outcome === "won" ? "Won" : outcome === "push" ? "Halved" : "Lost"}`}
            className={`flex h-1.5 max-w-3 flex-1 items-center justify-center rounded-sm text-[11px] font-bold tabular sm:h-6 sm:w-6 sm:max-w-none sm:flex-none sm:rounded-md ${tone}`}
          >
            <span className="sr-only sm:not-sr-only">{hole + 1}</span>
          </span>
        )
      })}
    </div>
  )
}

function HoleSquares({
  holes,
  teamSign,
}: {
  holes: { hole: number; holeWinner: "A" | "B" | "halved" }[]
  teamSign: number
}) {
  if (holes.length === 0) return null
  return (
    <div className="mt-0.5 flex min-w-0 flex-wrap gap-0.5" aria-label="Hole results">
      {holes.map(({ hole, holeWinner }) => {
        const outcome =
          holeWinner === "halved" ? "push" : (holeWinner === "A" ? 1 : -1) * teamSign > 0 ? "won" : "lost"
        const tone =
          outcome === "won"
            ? "bg-[var(--color-primary)]"
            : outcome === "push"
              ? "bg-[var(--color-match-square)]"
              : "bg-[var(--color-danger)]"
        return (
          <span
            key={hole}
            title={`Hole ${hole + 1} · ${outcome === "won" ? "Won" : outcome === "push" ? "Halved" : "Lost"}`}
  className={`flex h-2 min-w-2 shrink-0 items-center justify-center rounded-[2px] px-px text-[4px] font-bold leading-none tabular text-[var(--color-primary-foreground)] ${tone}`}
  >
  {hole + 1}
  </span>
  )
      })}
    </div>
  )
}

function CelebrationOverlay({
  celebration,
  onDismiss,
}: {
  celebration: Celebration | null
  onDismiss: () => void
}) {
  if (!celebration) return null

  const isFire = celebration.type === "fire"
  const isBirdie = celebration.type === "birdie"
  const accent = isFire
    ? "var(--color-danger)"
    : isBirdie
      ? "var(--color-gold)"
      : "var(--color-primary)"
  return (
    <div className="pointer-events-none fixed inset-x-0 top-6 z-50 flex justify-center px-4" key={celebration.key}>
      <div
        className="glass animate-rise flex items-center gap-2.5 rounded-2xl px-4 py-2.5 shadow-xl ring-1"
        style={{ ["--tw-ring-color" as string]: `color-mix(in srgb, ${accent} 40%, transparent)` }}
      >
        <span className="animate-pop">
          {isFire ? (
            <Flame className="h-5 w-5 animate-flame text-[var(--color-danger)]" />
          ) : isBirdie ? (
            <Bird className="h-5 w-5 text-[var(--color-gold)]" />
          ) : (
            <TrendingUp className="h-5 w-5 text-[var(--color-primary)]" />
          )}
        </span>
        <div className="leading-tight">
          <p className="font-display text-base leading-none">{celebration.name}</p>
          <p className="text-xs font-semibold" style={{ color: accent }}>
            {celebration.detail}
          </p>
        </div>
      </div>
    </div>
  )
}

type PressChoice = "front" | "back" | "overall" | "aloha"

// "Aloha" is a last-hole press: a back-nine press covering only the 18th (index 17), any amount.
const ALOHA_HOLE = 17

function clone(s: Scores): Scores {
  const out: Scores = {}
  for (const [k, v] of Object.entries(s)) out[Number(k)] = [...v]
  return out
}

// Start from the freshly-fetched server scores, but keep whatever the user currently has typed
// (or is still saving) for any cell marked dirty, so a refetch mid-edit can't erase live input.
//
// A cell only leaves `dirty` once the server value we just received actually agrees with what's
// on screen. We deliberately don't clear dirty as soon as our own save request resolves: a
// background refresh that started fetching before that save finished can still land afterward
// carrying pre-save data, and trusting "my save promise resolved" timing over "the data I just
// received matches" is what let a stale refresh silently wipe out just-typed scores.
// Local data is authoritative: a score already on this device is never replaced by server data.
// The server only fills cells that are still empty here. A cell the user deliberately cleared stays
// cleared (via the dirty set) until the server agrees, so a stale response can't resurrect it.
function mergeScores(server: Scores, local: Scores, dirty: Set<string>): Scores {
  const out = clone(local)
  const playerIds = new Set([...Object.keys(server), ...Object.keys(local)].map(Number))
  for (const pid of playerIds) {
    if (!out[pid]) out[pid] = Array(18).fill(null)
    for (let hole = 0; hole < 18; hole++) {
      const key = `${pid}:${hole}`
      const localValue = local[pid]?.[hole] ?? null
      const serverValue = server[pid]?.[hole] ?? null
      if (dirty.has(key)) {
        if (serverValue === localValue) dirty.delete(key)
        continue
      }
      if (localValue == null && serverValue != null) out[pid][hole] = serverValue
    }
  }
  return out
}

type RemovedLocally = { matchIds: Set<number>; pressKeys: Set<string> }

function pressKey(matchId: number, p: { scope: string; startHole: number }) {
  return `${matchId}:${p.scope}:${p.startHole}`
}

// Local match data is authoritative: anything already on this device (matches, presses, edited
// amounts) is kept as-is. The server can only add matches/presses this device doesn't know about,
// and never resurrects something removed here. A temporary local press id is swapped for the
// server's real id once it shows up, so later edits target the saved row.
function mergeMatches(server: Match[], local: Match[], removed: RemovedLocally): Match[] {
  const merged: Match[] = local.map((lm) => {
    const sm = server.find((m) => m.id === lm.id)
    if (!sm) return lm
    // A local copy with repeated press ids is corrupt (React can't track those rows), so the server's list wins.
    if (new Set(lm.presses.map((p) => p.id)).size !== lm.presses.length) return { ...lm, presses: sm.presses }
    const presses = lm.presses.map((lp) => {
      if (!lp.id.startsWith("local-")) return lp
      const saved = sm.presses.find((sp) => sp.scope === lp.scope && sp.startHole === lp.startHole)
      return saved ? { ...lp, id: saved.id } : lp
    })
    const extra = sm.presses.filter(
      (sp) =>
        !removed.pressKeys.has(pressKey(lm.id, sp)) &&
        !presses.some((lp) => lp.id === sp.id || (lp.scope === sp.scope && lp.startHole === sp.startHole)),
    )
    return extra.length ? { ...lm, presses: [...presses, ...extra] } : { ...lm, presses }
  })
  for (const sm of server) {
    if (removed.matchIds.has(sm.id) || merged.some((m) => m.id === sm.id)) continue
    merged.push({ ...sm, presses: sm.presses.filter((sp) => !removed.pressKeys.has(pressKey(sm.id, sp))) })
  }
  return merged
}

function scoreToPar(holes: (number | null)[], courseHoles: Hole[], start = 0, end = 17): number | null {
  let diff = 0
  let played = false
  for (let i = start; i <= end; i++) {
    const v = holes[i]
    if (v == null || !courseHoles[i]) continue
    diff += v - courseHoles[i].par
    played = true
  }
  return played ? diff : null
}

function formatToPar(diff: number | null): string {
  if (diff == null) return "N/A"
  if (diff === 0) return "E"
  return diff > 0 ? `+${diff}` : `${diff}`
}

function toParClass(diff: number | null): string {
  if (diff == null || diff === 0) return "text-[var(--color-foreground)]"
  return diff < 0 ? "text-[var(--color-primary)]" : "text-[var(--color-danger)]"
}

function sumRange(holes: (number | null)[], start: number, end: number): number | null {
  const slice = holes.slice(start, end + 1)
  if (!slice.some((v) => v != null)) return null
  return slice.reduce<number>((s, v) => (v != null ? s + v : s), 0)
}
