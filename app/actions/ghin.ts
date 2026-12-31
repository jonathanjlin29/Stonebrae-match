"use server"

import { revalidatePath } from "next/cache"
import { sql } from "@/lib/db"
import { GhinError, lookupGolfer } from "@/lib/ghin"
import { getCurrentPlayerId, getIsAdmin } from "@/lib/session"

type Result<T> = ({ ok: true } & T) | { ok: false; error: string }

const REFRESH_AFTER_MS = 6 * 60 * 60 * 1000

async function canEditPlayers() {
  return (await getIsAdmin()) || (await getCurrentPlayerId()) != null
}

function validPlayerId(id: unknown): id is number {
  return Number.isInteger(id) && (id as number) > 0
}

function messageFor(err: unknown) {
  return err instanceof GhinError ? err.message : "GHIN lookup failed. Try again in a minute."
}

export async function linkGhin(
  playerId: number,
  ghinNumber: string,
): Promise<Result<{ ghinNumber: string; handicapIndex: number | null; ghinName: string }>> {
  if (!(await canEditPlayers())) return { ok: false, error: "Sign in to add GHIN numbers." }
  if (!validPlayerId(playerId)) return { ok: false, error: "Unknown player." }
  const ghin = String(ghinNumber ?? "").replace(/\D/g, "")
  if (ghin.length < 1 || ghin.length > 10) return { ok: false, error: "GHIN numbers are up to 10 digits." }

  const exists = await sql`SELECT id FROM players WHERE id = ${playerId}`
  if (!exists[0]) return { ok: false, error: "Unknown player." }

  try {
    const golfer = await lookupGolfer(ghin)
    if (!golfer) return { ok: false, error: "No active golfer found for that GHIN number." }
    await sql`
      UPDATE players
      SET ghin_number = ${ghin}, handicap_index = ${golfer.handicapIndex}, handicap_index_updated_at = now()
      WHERE id = ${playerId}`
    revalidatePath("/", "layout")
    return {
      ok: true,
      ghinNumber: ghin,
      handicapIndex: golfer.handicapIndex,
      ghinName: `${golfer.firstName} ${golfer.lastName}`.trim(),
    }
  } catch (err) {
    return { ok: false, error: messageFor(err) }
  }
}

export async function setHandicapIndex(
  playerId: number,
  index: number | null,
): Promise<Result<{ handicapIndex: number | null }>> {
  if (!(await canEditPlayers())) return { ok: false, error: "Sign in to edit handicaps." }
  if (!validPlayerId(playerId)) return { ok: false, error: "Unknown player." }
  let value: number | null = null
  if (index != null) {
    const n = Number(index)
    if (!Number.isFinite(n) || n < -10 || n > 54) return { ok: false, error: "A Handicap Index is between +10.0 and 54.0." }
    value = Math.round(n * 10) / 10
  }
  const rows = await sql`
    UPDATE players SET handicap_index = ${value}, handicap_index_updated_at = now()
    WHERE id = ${playerId} RETURNING id`
  if (!rows[0]) return { ok: false, error: "Unknown player." }
  revalidatePath("/", "layout")
  return { ok: true, handicapIndex: value }
}

export async function unlinkGhin(playerId: number): Promise<Result<object>> {
  if (!(await canEditPlayers())) return { ok: false, error: "Sign in to edit GHIN numbers." }
  if (!validPlayerId(playerId)) return { ok: false, error: "Unknown player." }
  await sql`UPDATE players SET ghin_number = NULL WHERE id = ${playerId}`
  revalidatePath("/", "layout")
  return { ok: true }
}

// Pulls fresh indexes for linked players whose stored index is older than a few hours.
export async function refreshHandicapIndexes(
  playerIds: number[],
): Promise<Result<{ indexes: Record<number, number | null>; failed: number[] }>> {
  if (!(await canEditPlayers())) return { ok: false, error: "Sign in to refresh handicaps." }
  const ids = [...new Set((playerIds ?? []).filter(validPlayerId))].slice(0, 16)
  if (ids.length === 0) return { ok: true, indexes: {}, failed: [] }

  const rows = await sql`
    SELECT id, ghin_number, handicap_index, handicap_index_updated_at
    FROM players WHERE id = ANY(${ids}) AND ghin_number IS NOT NULL`

  const indexes: Record<number, number | null> = {}
  const failed: number[] = []
  for (const row of rows as any[]) {
    const stale =
      !row.handicap_index_updated_at || Date.now() - new Date(row.handicap_index_updated_at).getTime() > REFRESH_AFTER_MS
    if (!stale) {
      indexes[row.id] = row.handicap_index == null ? null : Number(row.handicap_index)
      continue
    }
    try {
      const golfer = await lookupGolfer(row.ghin_number)
      if (!golfer) throw new GhinError("not found")
      await sql`
        UPDATE players SET handicap_index = ${golfer.handicapIndex}, handicap_index_updated_at = now()
        WHERE id = ${row.id}`
      indexes[row.id] = golfer.handicapIndex
    } catch {
      failed.push(row.id)
      indexes[row.id] = row.handicap_index == null ? null : Number(row.handicap_index)
    }
  }
  return { ok: true, indexes, failed }
}
