import type { Tee } from "./course"

export const MAX_COURSE_HANDICAP = 54
// Plus handicaps are stored as negatives; strokes are allocated relative to the lowest player in a match.
export const MIN_COURSE_HANDICAP = -10

// World Handicap System: Course Handicap = Index × (Slope / 113) + (Course Rating − Par).
// Without a tee rating, fall back to the rounded index (equivalent to a neutral 113-slope tee).
export function courseHandicap(index: number, tee: Tee | null | undefined): number {
  const raw = tee ? index * (tee.slope / 113) + (tee.rating - tee.par) : index
  const rounded = Math.round(raw)
  return Math.min(MAX_COURSE_HANDICAP, Math.max(MIN_COURSE_HANDICAP, rounded === 0 ? 0 : rounded))
}

export function formatCourseHandicap(hcp: number) {
  return hcp < 0 ? `+${Math.abs(hcp)}` : String(hcp)
}

export function formatIndex(index: number) {
  return index < 0 ? `+${Math.abs(index).toFixed(1)}` : index.toFixed(1)
}
