import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createResult } from "#result"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseDownUseCase } from "./devLeaseDownUseCase.js"
import type { DevLeaseRecord } from "./devLeaseRecordSchema.js"
import type { DevLeaseTrackingState } from "./devLeaseTrackingState.js"

type RunnerCall = { command: string; args: readonly string[]; input: string }

function trackingCreate(initial: DevLeaseRecord[]): DevLeaseTracking & { state: DevLeaseTrackingState } {
  const value = {
    state: { version: 1 as const, leases: initial },
    read: async () => createResult(value.state),
    write: async (next: DevLeaseTrackingState) => {
      value.state = next
      return createResult(undefined)
    },
  }
  return value
}

function leaseCreate(): DevLeaseRecord {
  return {
    projectKey: { owner: "tim", name: "akademie" },
    user: "tim",
    port: 4400,
    unit: "dev-tim-akademie.service",
    state: "active",
    ttlMs: 14_400_000,
    lastSeenAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
  }
}

describe("devLeaseDownUseCase", () => {
  test("does not remove a reservation while its unit is starting", async () => {
    const lease = { ...leaseCreate(), state: "starting" as const }
    const tracking = trackingCreate([lease])
    const calls: RunnerCall[] = []
    const result = await devLeaseDownUseCase({
      user: "tim",
      name: "akademie",
      tracking,
      runner: async (command, args, input) => {
        calls.push({ command, args, input })
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      },
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("starting")
    expect(calls).toEqual([])
    expect(tracking.state.leases).toEqual([lease])
  })
  test("stops the unit, deletes the lease, and reports the stop", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate()])
    const result = await devLeaseDownUseCase({
      user: "tim",
      name: "akademie",
      tracking,
      runner: async (command, args, input) => {
        calls.push({ command, args, input })
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      },
    })

    expect(result).toEqual({
      success: true,
      data: { project: "akademie", owner: "tim", stopped: true, directory: "unknown", instance: "main" },
    })
    expect(calls).toEqual([
      { command: "systemctl", args: ["stop", "dev-tim-akademie.service"], input: "" },
      { command: "systemctl", args: ["reset-failed", "dev-tim-akademie.service"], input: "" },
    ])
    expect(tracking.state.leases).toEqual([])
  })

  test("reports a missing lease as not found without touching the runner", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([])
    const runner: DevProcessRunner = async (command, args, input) => {
      calls.push({ command, args, input })
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    }
    const result = await devLeaseDownUseCase({
      user: "tim",
      name: "akademie",
      tracking,
      runner,
    })

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.code).toBe("projects.not-found")
    expect(calls).toEqual([])
  })

  test("requires a selection for multiple leases and can stop all", async () => {
    const tracking = trackingCreate([
      leaseCreate(),
      {
        ...leaseCreate(),
        unit: "dev-tim-akademie-wt12345678.service",
        directory: "/tmp/worktree",
        instance: "wt12345678",
        port: 4401,
      },
    ])
    const runner: DevProcessRunner = async () => createResult({ exitCode: 0, stdout: "", stderr: "" })
    const ambiguous = await devLeaseDownUseCase({ user: "tim", name: "akademie", tracking, runner })
    expect(ambiguous.success).toBe(false)
    if (!ambiguous.success) expect(ambiguous.errorMessage).toContain("/tmp/worktree")
    expect(tracking.state.leases).toHaveLength(2)
    const all = await devLeaseDownUseCase({ user: "tim", name: "akademie", tracking, runner, all: true })
    expect(all.success).toBe(true)
    expect(tracking.state.leases).toHaveLength(0)
  })

  test("resolves legacy main directories for directory selection and single fallback", async () => {
    const root = await mkdtemp(join(tmpdir(), "registry-down-"))
    try {
      const main = join(root, "akademie")
      await mkdir(main)
      execFileSync("git", ["init", "-q", main])
      const tracking = trackingCreate([
        leaseCreate(),
        {
          ...leaseCreate(),
          unit: "dev-tim-akademie-wt12345678.service",
          directory: "/other",
          instance: "wt12345678",
          port: 4401,
        },
      ])
      const runner: DevProcessRunner = async () => createResult({ exitCode: 0, stdout: "", stderr: "" })
      const down = await devLeaseDownUseCase({
        user: "tim",
        name: "akademie",
        directory: main,
        roots: [{ path: root }],
        tracking,
        runner,
      })
      expect(down.success).toBe(true)
      expect(tracking.state.leases.map((lease) => lease.directory)).toEqual(["/other"])
      const fallback = await devLeaseDownUseCase({
        user: "tim",
        name: "akademie",
        directory: await realpath(root),
        roots: [{ path: root }],
        tracking,
        runner,
      })
      expect(fallback.success).toBe(true)
      expect(tracking.state.leases).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("selects a nested directory without running git or crossing another repository", async () => {
    const root = await mkdtemp(join(tmpdir(), "registry-down-nested-"))
    try {
      const main = join(root, "main")
      const nested = join(main, "src")
      const otherRepo = join(nested, "other")
      await mkdir(otherRepo, { recursive: true })
      execFileSync("git", ["init", "-q", main])
      execFileSync("git", ["init", "-q", otherRepo])
      const tracking = trackingCreate([
        { ...leaseCreate(), directory: await realpath(main), instance: "main" },
        {
          ...leaseCreate(),
          unit: "dev-tim-akademie-wt12345678.service",
          directory: "/elsewhere",
          instance: "wt12345678",
          port: 4401,
        },
      ])
      const runner: DevProcessRunner = async () => createResult({ exitCode: 0, stdout: "", stderr: "" })
      const unrelated = await devLeaseDownUseCase({
        user: "tim",
        name: "akademie",
        directory: otherRepo,
        tracking,
        runner,
      })
      expect(unrelated.success).toBe(false)
      const selected = await devLeaseDownUseCase({ user: "tim", name: "akademie", directory: nested, tracking, runner })
      expect(selected.success).toBe(true)
      expect(tracking.state.leases.map((lease) => lease.directory)).toEqual(["/elsewhere"])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("a stuck unit still loses its lease without any Caddy regenerate", async () => {
    const tracking = trackingCreate([leaseCreate()])
    const result = await devLeaseDownUseCase({
      user: "tim",
      name: "akademie",
      tracking,
      runner: async () => createResult({ exitCode: 1, stdout: "", stderr: " refused" }),
    })

    expect(result.success).toBe(true)
    expect(tracking.state.leases).toEqual([])
  })
})
