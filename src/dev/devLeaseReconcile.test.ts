import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { DevLeaseTracking } from "./DevLeaseTracking.js"
import type { DevProcessRunner } from "./DevProcessRunner.js"
import { devLeaseReconcile } from "./devLeaseReconcile.js"
import type { DevLeaseRecord } from "./devLeaseRecordSchema.js"
import { devLeaseStartsInFlight } from "./devLeaseStartsInFlight.js"
import type { DevLeaseTrackingState } from "./devLeaseTrackingState.js"

type RunnerCall = { command: string; args: readonly string[] }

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

function leaseCreate(overrides: Partial<DevLeaseRecord> & { name: string }): DevLeaseRecord {
  const { name, ...rest } = overrides
  return {
    projectKey: { owner: "tim", name },
    user: "tim",
    port: 4400,
    unit: `dev-tim-${name}.service`,
    state: "active",
    ttlMs: 14_400_000,
    lastSeenAt: 5_000,
    createdAt: 0,
    ...rest,
  }
}

function runnerCreate(calls: RunnerCall[], aliveUnits: readonly string[]): DevProcessRunner {
  return async (command, args, input) => {
    calls.push({ command, args })
    void input
    if (command === "systemctl" && args[0] === "is-active") {
      const unit = args[1] ?? ""
      return createResult({
        exitCode: aliveUnits.includes(unit) ? 0 : 3,
        stdout: aliveUnits.includes(unit) ? "active\n" : "inactive\n",
        stderr: "",
      })
    }
    return createResult({ exitCode: 0, stdout: "", stderr: "" })
  }
}

describe("devLeaseReconcile", () => {
  test("reconciliation preserves a starting reservation until its deadline", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([
      leaseCreate({ name: "old", createdAt: 4_500, lastSeenAt: 0, ttlMs: 1000 }),
      leaseCreate({ name: "starting", state: "starting", createdAt: 4_500, lastSeenAt: 0, ttlMs: 1000 }),
    ])
    const result = await devLeaseReconcile({
      tracking,
      runner: runnerCreate(calls, ["dev-tim-old.service", "dev-tim-starting.service"]),
      clock: () => 5000,
    })
    expect(result).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 0 } })
    expect(tracking.state.leases.map((lease) => lease.state)).toEqual(["active", "starting"])
    expect(calls.some((call) => call.args[0] === "stop")).toBe(false)
  })

  test("expires a lease past its hard TTL even with a fresh lastSeenAt", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([
      leaseCreate({ name: "alt", createdAt: 0, lastSeenAt: 4_999, ttlMs: 1_000 }),
      leaseCreate({ name: "neu", createdAt: 4_500, lastSeenAt: 4_999, ttlMs: 1_000 }),
    ])
    const result = await devLeaseReconcile({
      expiryEnabled: true,
      tracking,
      runner: runnerCreate(calls, ["dev-tim-alt.service", "dev-tim-neu.service"]),
      clock: () => 5_000,
    })

    expect(result).toEqual({ success: true, data: { changed: true, removed: 1, activated: 0, swept: 0 } })
    expect(tracking.state.leases.map((lease) => lease.projectKey.name)).toEqual(["neu"])
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-alt.service"] })
    expect(calls).not.toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-neu.service"] })
  })

  test("a lease one millisecond before its hard expiry is kept; at expiry it is dropped", async () => {
    const before = trackingCreate([leaseCreate({ name: "rand", createdAt: 4_000, lastSeenAt: 4_999, ttlMs: 1_000 })])
    const beforeResult = await devLeaseReconcile({
      expiryEnabled: true,
      tracking: before,
      runner: runnerCreate([], ["dev-tim-rand.service"]),
      clock: () => 4_999,
    })
    expect(beforeResult).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 0 } })
    expect(before.state.leases).toHaveLength(1)

    const at = trackingCreate([leaseCreate({ name: "rand", createdAt: 4_000, lastSeenAt: 4_999, ttlMs: 1_000 })])
    const atResult = await devLeaseReconcile({
      expiryEnabled: true,
      tracking: at,
      runner: runnerCreate([], ["dev-tim-rand.service"]),
      clock: () => 5_000,
    })
    expect(atResult).toEqual({ success: true, data: { changed: true, removed: 1, activated: 0, swept: 0 } })
    expect(at.state.leases).toEqual([])
  })

  test("an explicitly disabled expiry keeps a hard-expired lease", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "alt", createdAt: 0, lastSeenAt: 4_999, ttlMs: 1_000 })])
    const before = tracking.state
    const result = await devLeaseReconcile({
      expiryEnabled: false,
      tracking,
      runner: runnerCreate(calls, ["dev-tim-alt.service"]),
      clock: () => 5_000,
    })
    expect(result).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 0 } })
    expect(tracking.state).toBe(before)
    expect(calls.some((call) => call.args[0] === "stop")).toBe(false)
  })

  test("drops a dead unit even when the lease is fresh", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "akademie", lastSeenAt: 5_000 })])
    const result = await devLeaseReconcile({
      tracking,
      runner: runnerCreate(calls, []),
      clock: () => 5_000,
    })

    expect(result).toEqual({ success: true, data: { changed: true, removed: 1, activated: 0, swept: 0 } })
    expect(tracking.state.leases).toEqual([])
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie.service"] })
  })

  test("preserves in-flight starts and reaps abandoned starts only after the grace period", async () => {
    const calls: RunnerCall[] = []
    const lease = leaseCreate({ name: "inflight", state: "starting", startingDeadline: 6_000 })
    const tracking = trackingCreate([lease])
    devLeaseStartsInFlight.add(lease.unit)
    try {
      await devLeaseReconcile({ tracking, runner: runnerCreate(calls, []), clock: () => 100_000 })
      expect(tracking.state.leases).toEqual([lease])
      expect(calls.some((call) => call.args[0] === "stop")).toBe(false)
    } finally {
      devLeaseStartsInFlight.delete(lease.unit)
    }
    await devLeaseReconcile({ tracking, runner: runnerCreate(calls, []), clock: () => 65_999 })
    expect(tracking.state.leases).toEqual([lease])
    await devLeaseReconcile({ tracking, runner: runnerCreate(calls, []), clock: () => 66_000 })
    expect(tracking.state.leases).toEqual([])
  })

  test("removes an abandoned starting lease after its deadline and grace", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "akademie", state: "starting", startingDeadline: 6_000 })])
    const result = await devLeaseReconcile({ tracking, runner: runnerCreate(calls, []), clock: () => 66_000 })
    expect(result).toEqual({ success: true, data: { changed: true, removed: 1, activated: 0, swept: 0 } })
    expect(tracking.state.leases).toEqual([])
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie.service"] })
  })

  test("finishes a leftover stopping lease by stopping and dropping it", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "akademie", state: "stopping", lastSeenAt: 5_000 })])
    const result = await devLeaseReconcile({
      tracking,
      runner: runnerCreate(calls, ["dev-tim-akademie.service"]),
      clock: () => 5_000,
    })

    expect(result).toEqual({ success: true, data: { changed: true, removed: 1, activated: 0, swept: 0 } })
    expect(tracking.state.leases).toEqual([])
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie.service"] })
  })

  test("a steady state with live fresh leases writes nothing", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "akademie", lastSeenAt: 5_000 })])
    const before = tracking.state
    const result = await devLeaseReconcile({
      tracking,
      runner: runnerCreate(calls, ["dev-tim-akademie.service"]),
      clock: () => 5_000,
    })

    expect(result).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 0 } })
    expect(tracking.state).toBe(before)
    expect(calls.some((call) => call.args[0] === "stop")).toBe(false)
  })

  test("an unreadable unit status fails closed without changing state", async () => {
    const tracking = trackingCreate([leaseCreate({ name: "akademie", lastSeenAt: 5_000 })])
    const failing: DevProcessRunner = async () => ({
      success: false as const,
      op: "test",
      errorMessage: "transport down",
    })
    const result = await devLeaseReconcile({ tracking, runner: failing, clock: () => 5_000 })

    expect(result.success).toBe(false)
    expect(tracking.state.leases).toHaveLength(1)
  })

  test("sweeps an untracked registry-shaped unit without touching tracked leases", async () => {
    const calls: RunnerCall[] = []
    const tracking = trackingCreate([leaseCreate({ name: "akademie", lastSeenAt: 5_000 })])
    const runner: DevProcessRunner = async (command, args, input) => {
      calls.push({ command, args })
      void input
      if (command === "systemctl" && args[0] === "is-active")
        return createResult({ exitCode: 0, stdout: "active\n", stderr: "" })
      if (command === "systemctl" && args[0] === "list-units") {
        return createResult({
          exitCode: 0,
          stdout:
            "dev-tim-akademie.service                loaded active running tracked lease\n" +
            "dev-tim-orphan.service                  loaded failed failed crashed up leftover\n" +
            "dev-tim-akademie--api.service           loaded failed failed stale service unit\n" +
            "dev-tim-akademie-wt12345678.service loaded active running orphan worktree\n" +
            "proj-tim-akademie-wt12345678.service loaded active running preview\n" +
            "dev-tim-preview.service loaded active running managed preview\n" +
            "dev-hugepages.mount                     loaded active mounted hugepages\n" +
            "some-other.service                      loaded active running foreign\n",
          stderr: "",
        })
      }
      if (command === "systemctl" && args[0] === "show") {
        return createResult({
          exitCode: 0,
          stdout:
            args[1] === "dev-tim-preview.service"
              ? "Transient=no\nDescription=managed preview\n"
              : `Transient=yes\nDescription=project-registry dev tim/${args[1]}\n`,
          stderr: "",
        })
      }
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    }
    const result = await devLeaseReconcile({
      tracking,
      runner,
      clock: () => 5_000,
    })

    expect(result).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 3 } })
    expect(tracking.state.leases).toHaveLength(1)
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-orphan.service"] })
    expect(calls).toContainEqual({ command: "systemctl", args: ["reset-failed", "dev-tim-orphan.service"] })
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie--api.service"] })
    expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie-wt12345678.service"] })
    expect(calls).not.toContainEqual({ command: "systemctl", args: ["stop", "proj-tim-akademie-wt12345678.service"] })
    expect(calls).not.toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-akademie.service"] })
    expect(calls).not.toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-preview.service"] })
    expect(calls.some((call) => call.args[1] === "dev-hugepages.mount" || call.args[1] === "some-other.service")).toBe(
      false,
    )
  })

  test("an unreadable unit list sweeps nothing and keeps the tick successful", async () => {
    const tracking = trackingCreate([leaseCreate({ name: "akademie", lastSeenAt: 5_000 })])
    const runner: DevProcessRunner = async (command, args, input) => {
      void input
      if (command === "systemctl" && args[0] === "is-active")
        return createResult({ exitCode: 0, stdout: "active\n", stderr: "" })
      if (command === "systemctl" && args[0] === "list-units") {
        return { success: false as const, op: "test", errorMessage: "transport down" }
      }
      return createResult({ exitCode: 0, stdout: "", stderr: "" })
    }
    const result = await devLeaseReconcile({ tracking, runner, clock: () => 5_000 })

    expect(result).toEqual({ success: true, data: { changed: false, removed: 0, activated: 0, swept: 0 } })
    expect(tracking.state.leases).toHaveLength(1)
  })
})
