import { createResult, createResultError, type PromiseResult } from "#result"
import type { CaddyFetch } from "./CaddyFetch.js"
import type { CaddyTimer } from "./CaddyTimer.js"
import { caddyAdminLoadTimeoutSchedule } from "./caddyAdminLoad.js"

const defaultTimeoutMs = 30_000

/**
 * Reads the live config with `GET <adminUrl>/config/` through the injected fetch only.
 * Uses the same fetcher rules as caddyAdminLoad: the injected fetch, or the global fetch only for an explicit admin URL.
 * Without either it has nothing to read and never reaches a live admin.
 */
export async function caddyAdminConfigRead(options: {
  adminUrl: string | undefined
  fetch: CaddyFetch | undefined
  timeoutMs?: number
  timer?: CaddyTimer
}): PromiseResult<unknown> {
  const op = "caddyAdminConfigRead"
  if (options.fetch === undefined && options.adminUrl === undefined) {
    return createResultError(op, "Caddy admin config read requires an admin URL or injected fetch")
  }
  const fetcher = options.fetch ?? globalThis.fetch
  const adminUrl = (options.adminUrl ?? "http://localhost:2019").replace(/\/+$/, "")
  const url = `${adminUrl}/config/`
  const controller = new AbortController()
  let clearTimeout: () => void = () => undefined
  const timedOut = new Promise<"timeout">((resolve) => {
    clearTimeout = caddyAdminLoadTimeoutSchedule(
      options.timer,
      () => {
        controller.abort()
        resolve("timeout")
      },
      options.timeoutMs ?? defaultTimeoutMs,
    )
  })
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(() => fetcher(url, { method: "GET", signal: controller.signal })),
      timedOut,
    ])
    if (outcome === "timeout") return createResultError(op, "Caddy admin config read timed out")
    if (typeof outcome !== "object" || outcome === null || !outcome.ok) {
      return createResultError(op, "Caddy admin config read failed")
    }
    return createResult(await outcome.json())
  } catch {
    return createResultError(op, "Caddy admin config read failed")
  } finally {
    try {
      clearTimeout()
    } catch {
      // A timer cleanup failure must not replace the read result.
    }
  }
}
