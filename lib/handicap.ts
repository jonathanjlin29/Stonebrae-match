import type { Tee } from "./course"

export const MAX_COURSE_HANDICAP = 54

// World Handicap System: Course Handicap = Index × (Slope / 113) + (Course Rating − Par).
// Without a tee rating, fall back to the rounded index (equivalent to a neutral 113-slope tee).
export function courseHandicap(index: number, tee: Tee | null | undefined): number {
  const raw = tee ? index * (tee.slope / 113) + (tee.rating - tee.par) : index
  // The app gives strokes only, so plus handicaps play off scratch.
  return Math.min(MAX_COURSE_HANDICAP, Math.max(0, Math.round(raw)))
}

export function formatIndex(index: number) {
  return index < 0 ? `+${Math.abs(index).toFixed(1)}` : index.toFixed(1)
}
