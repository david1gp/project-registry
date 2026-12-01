import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devUnitList } from "./devUnitList.js"

function runnerCreate(stdout: string, calls: Array<{ command: string; args: readonly string[] }>): DevProcessRunner {
  return async (command, args, input) => {
    calls.push({ command, args })
    void input
    return createResult({ exitCode: 0, stdout, stderr: "" })
  }
}

describe("devUnitList", () => {
  test("lists the unit names from --plain list-units output", async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const result = await devUnitList({
      runner: runnerCreate(
        "dev-tim-akademie.service loaded active running tracked lease\ndev-tim-orphan.service loaded failed failed leftover\n",
        calls,
      ),
    })

    expect(result).toEqual({ success: true, data: { units: ["dev-tim-akademie.service", "dev-tim-orphan.service"] } })
    expect(calls).toEqual([
      {
        command: "systemctl",
        args: ["list-units", "--all", "--type=service", "--no-legend", "--plain", "dev-*.service"],
      },
    ])
  })

  test("empty output lists no units", async () => {
    const result = await devUnitList({ runner: runnerCreate("", []) })

    expect(result).toEqual({ success: true, data: { units: [] } })
  })

  test("a non-zero exit is an error so the caller can skip the sweep", async () => {
    const runner: DevProcessRunner = async () => createResult({ exitCode: 1, stdout: "", stderr: "nope" })
    const result = await devUnitList({ runner })

    expect(result.success).toBe(false)
  })

  test("a throwing runner is an error so the caller can skip the sweep", async () => {
    const throwing: DevProcessRunner = async () => {
      throw new Error("boom")
    }
    const result = await devUnitList({ runner: throwing })

    expect(result.success).toBe(false)
  })

  test("rejects invalid options", async () => {
    const result = await devUnitList({ runner: undefined as never })

    expect(result.success).toBe(false)
  })
})
