// GHIN has no public API. These are the endpoints the GHIN web/mobile apps use,
// authenticated with a regular GHIN golfer login from GHIN_USERNAME / GHIN_PASSWORD.
const API = "https://api2.ghin.com/api/v1"
const FIREBASE_SESSION_URL =
  "https://firebaseinstallations.googleapis.com/v1/projects/ghin-mobile-app/installations"
const FIREBASE_API_KEY = "AIzaSyBxgTOAWxiud0HuaE5tN-5NTlzFnrtyz-I"
const FIREBASE_SESSION = {
  appId: "1:884417644529:web:47fb315bc6c70242f72650",
  authVersion: "FIS_v2",
  fid: "fg6JfS0U01YmrelthLX9Iz",
  sdkVersion: "w:0.5.7",
}

export type GhinGolfer = {
  ghinNumber: string
  firstName: string
  lastName: string
  clubName: string | null
  handicapIndex: number | null
}

export class GhinError extends Error {}

let cachedToken: { value: string; expiresAt: number } | null = null

function tokenExpiry(token: string) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())
    if (typeof payload.exp === "number") return payload.exp * 1000
  } catch {}
  return Date.now() + 30 * 60 * 1000
}

async function login(): Promise<string> {
  const username = process.env.GHIN_USERNAME
  const password = process.env.GHIN_PASSWORD
  if (!username || !password) throw new GhinError("GHIN login is not configured.")

  const sessionRes = await fetch(FIREBASE_SESSION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": FIREBASE_API_KEY },
    body: JSON.stringify(FIREBASE_SESSION),
    cache: "no-store",
  })
  const session = sessionRes.ok ? await sessionRes.json() : null
  const sessionToken = session?.authToken?.token
  if (!sessionToken) throw new GhinError("GHIN is unavailable right now.")

  const loginRes = await fetch(`${API}/golfer_login.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: sessionToken,
      user: { email_or_ghin: username, password, remember_me: "true" },
    }),
    cache: "no-store",
  })
  if (loginRes.status === 401 || loginRes.status === 403) throw new GhinError("The GHIN login was rejected.")
  const body = loginRes.ok ? await loginRes.json() : null
  const token = body?.golfer_user?.golfer_user_token
  if (typeof token !== "string") throw new GhinError("GHIN is unavailable right now.")
  return token
}

async function getToken(forceRefresh = false) {
  if (!forceRefresh && cachedToken && cachedToken.expiresAt - 60_000 > Date.now()) return cachedToken.value
  const value = await login()
  cachedToken = { value, expiresAt: tokenExpiry(value) }
  return value
}

function parseIndex(raw: unknown): number | null {
  if (raw == null || raw === "" || raw === "NH") return null
  const text = String(raw).trim()
  // GHIN shows plus handicaps as "+1.2"; those are negative indexes.
  const n = text.startsWith("+") ? -Number(text.slice(1)) : Number(text)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null
}

export async function lookupGolfer(ghinNumber: string): Promise<GhinGolfer | null> {
  const params = new URLSearchParams({ per_page: "1", page: "1", golfer_id: ghinNumber, status: "Active" })
  for (const retry of [false, true]) {
    const token = await getToken(retry)
    const res = await fetch(`${API}/golfers/search.json?${params}`, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", source: "GHINcom" },
      cache: "no-store",
    })
    if ((res.status === 401 || res.status === 403) && !retry) continue
    if (!res.ok) throw new GhinError("GHIN lookup failed. Try again in a minute.")
    const body = await res.json()
    const g = body?.golfers?.find((x: any) => String(x?.ghin) === ghinNumber)
    if (!g) return null
    return {
      ghinNumber,
      firstName: String(g.first_name ?? ""),
      lastName: String(g.last_name ?? ""),
      clubName: g.club_name ? String(g.club_name) : null,
      handicapIndex: parseIndex(g.hi_display ?? g.handicap_index),
    }
  }
  return null
}
