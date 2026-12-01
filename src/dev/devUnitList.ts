import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevProcessRunner } from "./DevProcessRunner.js"

/**
 * List candidate dev units for the orphan sweep: every loaded `dev-*.service`
 * unit systemd knows about (active, inactive, or failed — `--all` covers the
 * failed ones `is-active` reports as dead). Output parsing is deliberately
 * narrow: the first whitespace-separated token of each non-empty line is the
 * unit name, everything else is ignored. The registry-ownership gate
 * (`devUnitNameMatch`) decides what the sweep may touch, not this listing.
 */
export function devUnitList(options: { runner: DevProcessRunner }): PromiseResult<{ units: readonly string[] }> {
  const op = "devUnitList"
  if (typeof options !== "object" || options === null || typeof options.runner !== "function") {
    return Promise.resolve(createResultErrorCode(op, "dev unit list options are invalid", "caddy.unavailable"))
  }
  return listInternal(options.runner, op)
}

async function listInternal(runner: DevProcessRunner, op: string): PromiseResult<{ units: readonly string[] }> {
  let result: Awaited<ReturnType<DevProcessRunner>>
  try {
    result = await runner(
      "systemctl",
      ["list-units", "--all", "--type=service", "--no-legend", "--plain", "dev-*.service"],
      "",
    )
  } catch {
    return createResultErrorCode(op, "dev units could not be listed", "caddy.unavailable")
  }
  if (!result.success) return result
  if (result.data.exitCode !== 0) {
    return createResultErrorCode(op, "dev units could not be listed", "caddy.unavailable")
  }
  const units = result.data.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 1)[0] ?? "")
    .filter((unit) => unit.length > 0)
  return createResult({ units })
}
