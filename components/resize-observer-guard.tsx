"use client"

import { useEffect } from "react"

// Browsers emit this benign warning when a ResizeObserver (used by Radix UI) can't deliver every
// notification in a single frame. It never affects layout, so swallow only this exact message.
const BENIGN_MESSAGES = [
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]

export function ResizeObserverGuard() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      if (BENIGN_MESSAGES.some((msg) => event.message?.includes(msg))) {
        event.stopImmediatePropagation()
        event.preventDefault()
      }
    }
    window.addEventListener("error", onError, { capture: true })
    return () => window.removeEventListener("error", onError, { capture: true })
  }, [])

  return null
}
