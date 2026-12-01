import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseCleanup } from "./devLeaseCleanup.js"

type RunnerCall = { command: string; args: readonly string[]; input: string }

function runnerCreate(
  calls: RunnerCall[],
  behavior: (call: RunnerCall) => { exitCode: number; stdout: string; stderr: string } = () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }),
): DevProcessRunner {
  return async (command, args, input) => {
    calls.push({ command, args, input })
    return createResult(behavior({ command, args, input }))
  }
}

describe("devLeaseCleanup", () => {
  test("stops the unit and resets its failed state", async () => {
    const calls: RunnerCall[] = []
    const result = await devLeaseCleanup({ runner: runnerCreate(calls), unit: "dev-tim-akademie.service" })

    expect(result).toEqual({ success: true, data: { unit: "dev-tim-akademie.service" } })
    expect(calls).toEqual([
      { command: "systemctl", args: ["stop", "dev-tim-akademie.service"], input: "" },
      { command: "systemctl", args: ["reset-failed", "dev-tim-akademie.service"], input: "" },
    ])
  })

  test("a gone unit (non-zero exits) still succeeds so callers drop the record", async () => {
    const calls: RunnerCall[] = []
    const result = await devLeaseCleanup({
      runner: runnerCreate(calls, () => ({ exitCode: 5, stdout: "", stderr: "not found" })),
      unit: "dev-tim-akademie.service",
    })

    expect(result).toEqual({ success: true, data: { unit: "dev-tim-akademie.service" } })
    expect(calls).toHaveLength(2)
  })

  test("a failing transport still succeeds", async () => {
    const failing: DevProcessRunner = async () => ({
      success: false as const,
      op: "test",
      errorMessage: "transport down",
    })
    const result = await devLeaseCleanup({ runner: failing, unit: "dev-tim-akademie.service" })

    expect(result).toEqual({ success: true, data: { unit: "dev-tim-akademie.service" } })
  })

  test("a throwing runner still succeeds", async () => {
    const throwing: DevProcessRunner = async () => {
      throw new Error("boom")
    }
    const result = await devLeaseCleanup({ runner: throwing, unit: "dev-tim-akademie.service" })

    expect(result).toEqual({ success: true, data: { unit: "dev-tim-akademie.service" } })
  })

  test("rejects invalid options", async () => {
    const runner = runnerCreate([])
    for (const options of [
      { runner, unit: "" },
      { runner: undefined as never, unit: "dev-tim-akademie.service" },
      undefined as never,
    ]) {
      const result = await devLeaseCleanup(options)
      expect(result.success).toBe(false)
    }
  })
})
