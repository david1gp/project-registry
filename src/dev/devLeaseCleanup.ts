import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devUnitStop } from "./devUnitStop.js"

/**
 * Best-effort, idempotent per-lease process cleanup shared by the expiry
 * reaper and `dev down` (and `dev up` failure paths). Stops the transient
 * unit, then clears a stuck `failed` state with `reset-failed` so systemd's
 * `--collect` garbage collection can drop the transient unit file. Every
 * step ignores its outcome and the function always succeeds: callers
 * proceed to drop the tracking record regardless.
 *
 * No unit files or drop-ins are removed: the registry only starts transient
 * units via `systemd-run --collect` (see `devUnitStart`), so systemd owns
 * and auto-collects the unit files and no `daemon-reload` is ever needed.
 *
 * No log files are removed: unit stdout goes to the journal
 * (`StandardOutput=journal`) and stderr is inherited, so there are no
 * per-lease log files; journal retention handles the entries and the
 * registry must never vacuum the journal.
 *
 * Project directories and worktrees are never touched.
 */
export function devLeaseCleanup(options: { runner: DevProcessRunner; unit: string }): PromiseResult<{ unit: string }> {
  const op = "devLeaseCleanup"
  if (typeof options !== "object" || options === null || typeof options.runner !== "function") {
    return Promise.resolve(createResultErrorCode(op, "dev lease cleanup options are invalid", "caddy.unavailable"))
  }
  if (typeof options.unit !== "string" || options.unit.length === 0) {
    return Promise.resolve(createResultErrorCode(op, "dev lease cleanup options are invalid", "caddy.unavailable"))
  }
  return cleanupInternal(options.runner, options.unit)
}

async function cleanupInternal(runner: DevProcessRunner, unit: string): PromiseResult<{ unit: string }> {
  // Best-effort: a stuck or already-gone unit must not block the tracking
  // record removal, and a surviving process keeps its loopback port bound so
  // the next `up` fails loudly at health wait instead of shadowing it.
  await devUnitStop({ runner, unit })
  try {
    await runner("systemctl", ["reset-failed", unit], "")
  } catch {
    // A throwing transport is indistinguishable from a gone unit here.
  }
  return createResult({ unit })
}
