import { COURSE, type Hole } from "./course"
import type { Match, Player, Scores } from "./types"

// Rounds store their own course holes; older rounds without them fall back to Stonebrae.
function holesOrDefault(holes?: Hole[] | null): Hole[] {
  return holes && holes.length === 18 ? holes : COURSE.holes
}

// ─── HANDICAP HELPERS ──────────────────────────────────────────────
export function getStrokesGiven(playerHcp: number, lowestHcp: number, holeHcp: number): number {
  const diff = playerHcp - lowestHcp
  if (diff <= 0) return 0
  const base = Math.floor(diff / 18)
  const extra = diff % 18
  return base + (holeHcp <= extra ? 1 : 0)
}

type PlayerMap = Record<number, Player>

function toPlayerMap(players: Player[]): PlayerMap {
  const m: PlayerMap = {}
  for (const p of players) m[p.id] = p
  return m
}

type StrokeMatch = Pick<Match, "teamA" | "teamB" | "straightUp" | "noPar3Strokes" | "strokeOverrides">

// Strokes each player gets off the lowest handicap in the match, before any manual override.
export function defaultMatchStrokes(match: Pick<Match, "teamA" | "teamB">, players: Pick<Player, "id" | "handicap">[]) {
  const ids = [...match.teamA, ...match.teamB]
  const hcps = new Map(players.map((p) => [p.id, p.handicap]))
  const known = ids.filter((id) => hcps.has(id))
  const lowest = known.length ? Math.min(...known.map((id) => hcps.get(id)!)) : 0
  const out: Record<number, number> = {}
  for (const id of known) out[id] = Math.max(0, hcps.get(id)! - lowest)
  return out
}

// Total strokes each player actually receives in this match (straight up → none; manual overrides win).
export function matchStrokeCounts(match: StrokeMatch, players: Pick<Player, "id" | "handicap">[]) {
  const counts = defaultMatchStrokes(match, players)
  for (const id of Object.keys(counts).map(Number)) {
    if (match.straightUp) counts[id] = 0
    else {
      const override = match.strokeOverrides?.[id]
      if (override != null && Number.isFinite(Number(override))) counts[id] = Math.max(0, Math.round(Number(override)))
    }
  }
  return counts
}

// Spreads `total` strokes over the hardest eligible holes (by hole handicap). With `noPar3`, par 3s
// are skipped and those strokes fall to the next-hardest par 4/5 instead.
export function allocateStrokes(total: number, courseHoles: Hole[], noPar3 = false): number[] {
  const perHole = Array(courseHoles.length).fill(0)
  if (total <= 0) return perHole
  let eligible = courseHoles.map((h, i) => ({ i, hcp: h.hcp, par: h.par }))
  if (noPar3) {
    const filtered = eligible.filter((h) => h.par !== 3)
    if (filtered.length) eligible = filtered
  }
  eligible.sort((a, b) => a.hcp - b.hcp)
  const base = Math.floor(total / eligible.length)
  const extra = total % eligible.length
  eligible.forEach((h, rank) => (perHole[h.i] = base + (rank < extra ? 1 : 0)))
  return perHole
}

// playerId -> strokes received on each hole for this match.
export function matchStrokeMap(match: StrokeMatch, players: Pick<Player, "id" | "handicap">[], courseHoles?: Hole[] | null) {
  const holes = holesOrDefault(courseHoles)
  const counts = matchStrokeCounts(match, players)
  const map: Record<number, number[]> = {}
  for (const [id, n] of Object.entries(counts)) map[Number(id)] = allocateStrokes(n, holes, Boolean(match.noPar3Strokes))
  return map
}

// Returns cumulative status for team A over a hole range [start..end] (0-indexed inclusive)
export function computeMatchStatus(
  match: Match,
  scores: Scores,
  players: Player[],
  start = 0,
  end = 17,
  courseHoles?: Hole[] | null,
): { hole: number; holeWinner: "A" | "B" | "halved"; statusA: number }[] {
  const courseData = holesOrDefault(courseHoles)
  const map = toPlayerMap(players)
  const all = [...match.teamA, ...match.teamB]
  if (all.some((id) => !map[id])) return []

  const strokeMap = matchStrokeMap(match, players, courseData)
  const strokes = (id: number, hole: number) => strokeMap[id]?.[hole] ?? 0
  let cumulativeA = 0
  const results: { hole: number; holeWinner: "A" | "B" | "halved"; statusA: number }[] = []

  for (let h = start; h <= end; h++) {
    const entered = all.every((id) => scores[id] && scores[id][h] != null)
    if (!entered) continue
    let netA: number
    let netB: number

    if (match.type === "team") {
      const nA = match.teamA.map((id) => (scores[id][h] as number) - strokes(id, h))
      const nB = match.teamB.map((id) => (scores[id][h] as number) - strokes(id, h))
      netA = Math.min(...nA)
      netB = Math.min(...nB)
    } else {
      const idA = match.teamA[0]
      const idB = match.teamB[0]
      netA = (scores[idA][h] as number) - strokes(idA, h)
      netB = (scores[idB][h] as number) - strokes(idB, h)
    }

    let holeWinner: "A" | "B" | "halved"
    if (netA < netB) {
      holeWinner = "A"
      cumulativeA++
    } else if (netB < netA) {
      holeWinner = "B"
      cumulativeA--
    } else {
      holeWinner = "halved"
    }
    results.push({ hole: h, holeWinner, statusA: cumulativeA })
  }
  return results
}

export function getMatchStatusLabel(statusA: number): string {
  if (statusA === 0) return "AS"
  if (statusA > 0) return `${statusA} UP`
  return `${Math.abs(statusA)} DN`
}

export type SegmentStatus = {
  // Hole-by-hole results within the segment, truncated at the freeze point (if any) so holes
  // played after a mathematically decided outcome are not counted.
  holes: { hole: number; holeWinner: "A" | "B" | "halved"; statusA: number }[]
  finalStatusA: number
  frozen: boolean
  frozenAtHole: number | null // 0-indexed hole that clinched the segment
  // Standard match-play closeout notation, e.g. "5&4" for 5 up with 4 to play.
  closeoutLabel: string | null
}

// Computes a segment's (front/back/overall/press) hole-by-hole status, then detects dormie/
// closeout: once a side's lead exceeds the holes remaining in the segment, the outcome can no
// longer change, so the segment "freezes" — later holes are ignored for this segment even if
// they get entered (other segments keep counting independently).
export function computeSegmentStatus(
  match: Match,
  scores: Scores,
  players: Player[],
  start: number,
  end: number,
  courseHoles?: Hole[] | null,
): SegmentStatus {
  const raw = computeMatchStatus(match, scores, players, start, end, courseHoles)
  const totalHoles = end - start + 1
  const holes: SegmentStatus["holes"] = []
  let frozen = false
  let frozenAtHole: number | null = null
  let closeoutLabel: string | null = null

  for (const r of raw) {
    holes.push(r)
    const holesPlayed = r.hole - start + 1
    const holesRemaining = totalHoles - holesPlayed
    if (holesRemaining > 0 && Math.abs(r.statusA) > holesRemaining) {
      frozen = true
      frozenAtHole = r.hole
      closeoutLabel = `${Math.abs(r.statusA)}&${holesRemaining}`
      break
    }
  }

  const finalStatusA = holes.length > 0 ? holes[holes.length - 1].statusA : 0
  return { holes, finalStatusA, frozen, frozenAtHole, closeoutLabel }
}

function segmentWinner(
  match: Match,
  scores: Scores,
  players: Player[],
  start: number,
  end: number,
  courseHoles?: Hole[] | null,
): "A" | "B" | "halved" | null {
  const status = computeSegmentStatus(match, scores, players, start, end, courseHoles)
  if (status.holes.length === 0) return null
  if (status.finalStatusA > 0) return "A"
  if (status.finalStatusA < 0) return "B"
  return "halved"
}

// Divides a whole-dollar amount into `n` whole-dollar shares as evenly as possible.
// The remainder (if any) is distributed one dollar at a time to the first shares, so
// the returned shares always sum exactly to `amount`.
export function splitInteger(amount: number, n: number): number[] {
  if (n <= 0) return []
  const whole = Math.round(amount)
  const base = Math.floor(whole / n)
  const remainder = whole - base * n
  return Array.from({ length: n }, (_, i) => base + (i < remainder ? 1 : 0))
}

export function backBetOf(match: Pick<Match, "nineBet" | "backBet">): number {
  return Number.isFinite(match.backBet) ? match.backBet : match.nineBet
}

export function defaultPressAmount(match: Match, scope: "front" | "back" | "overall"): number {
  return scope === "overall" ? match.overallBet : scope === "back" ? backBetOf(match) : match.nineBet
}

export function pressStartRange(scope: "front" | "back" | "overall"): [number, number] {
  return scope === "front" ? [0, 8] : scope === "back" ? [9, 17] : [0, 17]
}

export function pressEndHole(scope: "front" | "back" | "overall"): number {
  return scope === "front" ? 8 : 17
}

// First hole in the segment that hasn't been completed by every player in the match, or null
// when the segment has no holes left to play. Presses start here.
export function nextUnplayedHole(match: Match, scores: Scores, start: number, end: number): number | null {
  const ids = [...match.teamA, ...match.teamB]
  let last = start - 1
  for (let h = start; h <= end; h++) {
    if (ids.every((id) => scores[id]?.[h] != null)) last = h
  }
  const next = last + 1
  return next <= end ? next : null
}

// ─── MONEY ─────────────────────────────────────────────────────────
// Nassau: front (1-9) and back (10-18) are each worth `nineBet`; overall (1-18)
// is worth `overallBet`. Each press is worth its parent segment's bet over its
// own hole range. Winning team collectively wins the bet, split evenly; losing
// team splits the loss. All splits use whole dollars so every player's money is
// an integer and each segment nets to exactly zero across both teams.
export function computeMatchMoney(match: Match, scores: Scores, players: Player[], courseHoles?: Hole[] | null) {
  const money: Record<number, number> = {}
  for (const id of [...match.teamA, ...match.teamB]) money[id] = 0

  const applySegment = (winner: "A" | "B" | "halved" | null, amount: number) => {
    if (!winner || winner === "halved") return
    const winners = winner === "A" ? match.teamA : match.teamB
    const losers = winner === "A" ? match.teamB : match.teamA
    const winShares = splitInteger(Math.round(amount), winners.length)
    const loseShares = splitInteger(Math.round(amount), losers.length)
    winners.forEach((id, i) => (money[id] += winShares[i]))
    losers.forEach((id, i) => (money[id] -= loseShares[i]))
  }

  const front = segmentWinner(match, scores, players, 0, 8, courseHoles)
  const back = segmentWinner(match, scores, players, 9, 17, courseHoles)
  const overall = segmentWinner(match, scores, players, 0, 17, courseHoles)
  applySegment(front, match.nineBet)
  applySegment(back, backBetOf(match))
  applySegment(overall, match.overallBet)

  const pressResults: Record<string, "A" | "B" | "halved" | null> = {}
  for (const press of match.presses ?? []) {
    const end = pressEndHole(press.scope)
    const w = segmentWinner(match, scores, players, press.startHole, end, courseHoles)
    pressResults[press.id] = w
    applySegment(w, press.amount ?? defaultPressAmount(match, press.scope))
  }

  return { money, results: { front, back, overall, pressResults } }
}

// ─── PERSONAL STAT DETECTORS ───────────────────��───────────────────
type Rel = "eagle" | "birdie" | "par" | "bogey" | "double+" | null

export function relToPar(strokes: number | null, par: number): Rel {
  if (strokes == null) return null
  const d = strokes - par
  if (d <= -2) return "eagle"
  if (d === -1) return "birdie"
  if (d === 0) return "par"
  if (d === 1) return "bogey"
  return "double+"
}

// A "bounce back": par or better immediately after a bogey or worse.
export function isBounceBack(holeScores: (number | null)[], holeIndex: number, courseHoles?: Hole[] | null): boolean {
  if (holeIndex <= 0) return false
  const prev = holeScores[holeIndex - 1]
  const cur = holeScores[holeIndex]
  if (prev == null || cur == null) return false
  const courseData = holesOrDefault(courseHoles)
  const prevPar = courseData[holeIndex - 1].par
  const curPar = courseData[holeIndex].par
  return prev - prevPar >= 1 && cur - curPar <= 0
}

// Current consecutive-birdie (or better) streak ending at holeIndex.
export function birdieStreakEndingAt(holeScores: (number | null)[], holeIndex: number, courseHoles?: Hole[] | null): number {
  const courseData = holesOrDefault(courseHoles)
  let streak = 0
  for (let h = holeIndex; h >= 0; h--) {
    const s = holeScores[h]
    if (s == null) break
    if (s - courseData[h].par <= -1) streak++
    else break
  }
  return streak
}

export type PlayerAnalytics = {
  roundsPlayed: number
  totalMoney: number
  frontAvg: number | null
  backAvg: number | null
  frontVsPar: number | null
  backVsPar: number | null
  bounceBackOpportunities: number
  bounceBacks: number
  bounceBackRate: number | null
  fireHotStreaks: number // count of 2+ consecutive birdie sequences
  longestBirdieStreak: number
  pressesWon: number
  pressesLost: number
  pressesPlayed: number
}
