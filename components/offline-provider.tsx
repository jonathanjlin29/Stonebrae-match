"use client"

import { useEffect } from "react"
import { OfflineStatus } from "@/components/offline-status"
import { syncOfflineChanges } from "@/lib/offline-actions"

export function OfflineProvider() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      if (process.env.NODE_ENV === "production") {
        navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined)
      } else {
        // Dev chunks keep the same URLs across rebuilds, so a caching worker serves stale modules.
        void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()))
        if ("caches" in window) void caches.keys().then((keys) => keys.forEach((k) => caches.delete(k)))
      }
    }
    const sync = () => { void syncOfflineChanges() }
    window.addEventListener("online", sync)
    sync()
    return () => window.removeEventListener("online", sync)
  }, [])

  return <OfflineStatus />
}
