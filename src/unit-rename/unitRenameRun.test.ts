import { describe, expect, test } from "bun:test"
import { unitRenameRun } from "./unitRenameRun.js"
import type { UnitRenameRunner } from "./unitRenameRunner.js"

const marker = "# managed-by: project-registry\n"
const options = { unitDir: "/units", stateFile: "/state", timerDir: "/timers", apply: true, retryFailed: false, timeout: 2 }
function fixture(settings: { timer?: boolean; enabled?: boolean; active?: boolean; port?: boolean } = {}) {
  const files = new Map<string, string>([["/units/proj-app.service", marker], ["/units/app.service", marker + (settings.port ? "Environment=PORT=4310\n" : "")]])
  if (settings.timer) { files.set("/units/proj-app.timer", marker); files.set("/units/app.timer", marker); files.set("/timers/stamp-proj-app.timer", "stamp") }
  const calls: string[] = [], logs: string[] = [], writes: string[] = []
  const states = new Map<string, string>([["proj-app.service", settings.timer ? "inactive" : settings.active === false ? "inactive" : "active"], ["proj-app.timer", settings.active === false ? "inactive" : "active"], ["app.service", "inactive"], ["app.timer", "inactive"]])
  let time = 0
  let listener = true
  const failures = new Set<string>()
  const runner: UnitRenameRunner = {
    list: async () => [...files.keys()].filter((p) => p.startsWith("/units/") && !p.slice(7).includes("/")).map((p) => p.slice(7)),
    read: async (p) => files.get(p),
    writeAtomic: async (p, v) => { writes.push(p); files.set(p, v) },
    remove: async (p) => { files.delete(p) },
    copyStamp: async (a, b) => { calls.push(`copy ${a} ${b}`); const v = files.get(a); if (v !== undefined) files.set(b, v) },
    command: async (program, args) => {
      const call = `${program} ${args.join(" ")}`; calls.push(call)
      if (failures.has(call)) return { code: 1, stdout: "failure" }
      if (program === "ss") return { code: 0, stdout: listener ? "LISTEN" : "" }
      const [action] = args, name = args.at(-1)!
      if (action === "is-enabled") return { code: 0, stdout: settings.enabled === false ? "disabled" : "enabled" }
      if (action === "is-active") return { code: 0, stdout: states.get(name) ?? "inactive" }
      if (action === "show") return { code: 0, stdout: "Tue 2026-01-01" }
      if (action === "stop") states.set(name, "inactive")
      if (action === "start") states.set(name, "active")
      return { code: 0, stdout: "" }
    },
    now: () => time, sleep: async (ms) => { time += ms }, log: (s) => logs.push(s),
  }
  return { runner, files, calls, logs, writes, states, failures, setListener: (v: boolean) => { listener = v } }
}
const state = (files: Map<string, string>) => JSON.parse(files.get("/state")!).groups.app

describe("unit rename migration", () => {
  test("transfers an enabled active port service and performs two reloads", async () => {
    const f = fixture({ port: true }); await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("cleaned")
    expect(f.calls).toContain("ss -ltnH sport = :4310")
    expect(f.calls).toContain("systemctl enable --no-reload app.service")
    expect(f.calls.filter((c) => c === "systemctl daemon-reload")).toHaveLength(2)
    expect(f.files.has("/units/proj-app.service")).toBe(false)
  })
  test("leaves disabled inactive units stopped and disabled", async () => {
    const f = fixture({ enabled: false, active: false }); await unitRenameRun(f.runner, options)
    expect(f.calls).not.toContain("systemctl start app.service")
    expect(f.calls).not.toContain("systemctl enable --no-reload app.service")
  })
  test("enables an enabled inactive unit without starting", async () => {
    const f = fixture({ active: false }); await unitRenameRun(f.runner, options)
    expect(f.calls).toContain("systemctl enable --no-reload app.service")
    expect(f.calls).not.toContain("systemctl start app.service")
  })
  test("copies timer stamp, starts only timer and stops timer before worker", async () => {
    const f = fixture({ timer: true }); await unitRenameRun(f.runner, options)
    expect(f.files.get("/timers/stamp-app.timer")).toBe("stamp")
    expect(f.calls.indexOf("systemctl stop proj-app.timer")).toBeLessThan(f.calls.indexOf("systemctl stop proj-app.service"))
    expect(f.calls).toContain("systemctl start app.timer")
    expect(f.calls).not.toContain("systemctl start app.service")
  })
  test("stop failure leaves replacement untouched", async () => {
    const f = fixture(); f.failures.add("systemctl stop proj-app.service"); await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("failed")
    expect(f.calls).not.toContain("systemctl start app.service")
  })
  test("readiness timeout rolls back", async () => {
    const f = fixture({ port: true }); f.setListener(false); await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("failed")
    expect(f.calls).toContain("systemctl stop app.service")
    expect(f.calls).toContain("systemctl start proj-app.service")
  })
  test("does not restart old unit when replacement cannot be stopped", async () => {
    const f = fixture({ port: true }); f.setListener(false); f.failures.add("systemctl stop app.service"); await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("failed-uncertain")
    expect(f.calls).not.toContain("systemctl start proj-app.service")
  })
  test("resumes an in-progress ready replacement without resnapshotting", async () => {
    const f = fixture(); f.files.set("/state", JSON.stringify({ version: 1, groups: { app: { status: "in-progress", units: { "proj-app.service": { enabled: "enabled", active: "active" } } } } }))
    f.states.set("proj-app.service", "inactive"); f.states.set("app.service", "active")
    await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("cleaned")
    expect(f.calls).not.toContain("systemctl is-enabled proj-app.service")
    expect(f.calls).not.toContain("systemctl start app.service")
  })
  test("two groups share exactly two reloads", async () => {
    const f = fixture(); f.files.set("/units/proj-other.service", marker); f.files.set("/units/other.service", marker)
    await unitRenameRun(f.runner, options)
    expect(f.calls.filter((c) => c === "systemctl daemon-reload")).toHaveLength(2)
    expect(JSON.parse(f.files.get("/state")!).groups.other.status).toBe("cleaned")
  })
  test("resumes cleanup after a partial timer group unlink", async () => {
    const f = fixture({ timer: true }); f.files.delete("/units/proj-app.timer")
    f.files.set("/state", JSON.stringify({ version: 1, groups: { app: { status: "done", units: { "proj-app.service": { enabled: "static", active: "inactive" }, "proj-app.timer": { enabled: "enabled", active: "active" } } } } }))
    await unitRenameRun(f.runner, options)
    expect(state(f.files).status).toBe("cleaned"); expect(f.files.has("/units/proj-app.service")).toBe(false)
    expect(f.calls).not.toContain("systemctl is-enabled proj-app.service")
  })
  test("unpaired legacy units are skipped", async () => {
    const f = fixture(); f.files.delete("/units/app.service"); const result = await unitRenameRun(f.runner, options)
    expect(result.failures).toBe(1); expect(f.logs.some((s) => s.includes("SKIP unpaired"))).toBe(true)
    expect(f.files.has("/units/proj-app.service")).toBe(true)
  })
  test("dry run only reads and shows snapshots", async () => {
    const f = fixture(); await unitRenameRun(f.runner, { ...options, apply: false })
    expect(f.writes).toEqual([]); expect(f.calls.every((c) => c.includes("is-enabled") || c.includes("is-active"))).toBe(true)
    expect(f.logs.some((s) => s.includes("would migrate"))).toBe(true)
  })
})
