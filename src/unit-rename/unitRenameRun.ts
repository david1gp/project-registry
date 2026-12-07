import { join } from "node:path"
import type { UnitRenameRunner } from "./unitRenameRunner.js"

type Snapshot = { enabled: string; active: string }
type RecordState = {
  status: "pending" | "in-progress" | "failed" | "failed-uncertain" | "done" | "cleaned"
  units: Record<string, Snapshot>
  error?: string
}
type Group = { name: string; legacy: string[]; replacement: string[] }
type State = { version: 1; groups: Record<string, RecordState> }
type Options = {
  unitDir: string
  stateFile: string
  timerDir: string
  apply: boolean
  only?: string
  retryFailed: boolean
  timeout: number
}
const marker = "# managed-by: project-registry"
const quiet = new Set(["inactive", "failed"])
const enabledStates = new Set([
  "enabled",
  "enabled-runtime",
  "disabled",
  "static",
  "indirect",
  "generated",
  "transient",
  "masked",
  "masked-runtime",
  "alias",
  "linked",
  "linked-runtime",
])

export async function unitRenameRun(runner: UnitRenameRunner, options: Options): Promise<{ failures: number }> {
  const { unitDir, stateFile, timerDir, apply, only, retryFailed, timeout } = options
  const systemctl = (args: string[]) => runner.command("systemctl", args)
  const output = async (args: string[]) => (await systemctl(args)).stdout.trim()
  const checked = async (args: string[]) => {
    const result = await systemctl(args)
    if (result.code !== 0) throw new Error(`systemctl ${args.join(" ")} failed: ${result.stdout.trim()}`)
  }
  const save = async () => runner.writeAtomic(stateFile, `${JSON.stringify(state, null, 2)}\n`)
  const raw = await runner.read(stateFile)
  const state: State = raw === undefined ? { version: 1, groups: {} } : JSON.parse(raw)
  if (state.version !== 1 || !state.groups || typeof state.groups !== "object")
    throw new Error("Invalid migration state file")
  const names = await runner.list(unitDir)
  const marked = new Set<string>()
  for (const name of names) {
    if (!/^[a-zA-Z0-9_.:@-]+\.(service|timer)$/.test(name)) continue
    if ((await runner.read(join(unitDir, name)))?.split("\n", 1)[0] === marker) marked.add(name)
  }
  const groups = new Map<string, Group>()
  const unpaired: string[] = []
  for (const name of [...marked].sort()) {
    if (!name.startsWith("proj-")) continue
    const replacement = name.slice(5)
    if (!marked.has(replacement)) {
      unpaired.push(name)
      continue
    }
    const key = replacement.replace(/\.(service|timer)$/, "")
    const group = groups.get(key) ?? { name: key, legacy: [], replacement: [] }
    group.legacy.push(name)
    group.replacement.push(replacement)
    groups.set(key, group)
  }
  // Never migrate a timer separately from its worker, including an unprepared worker.
  for (const [key, group] of groups) {
    if (group.legacy.some((name) => name.endsWith(".timer")) && !group.legacy.includes(`proj-${key}.service`)) {
      unpaired.push(...group.legacy)
      groups.delete(key)
    } else if (marked.has(`proj-${key}.timer`) && !group.legacy.includes(`proj-${key}.timer`)) {
      unpaired.push(...group.legacy)
      groups.delete(key)
    }
  }
  // Cleanup can be interrupted between unlinks; recover its full membership from
  // the immutable snapshot rather than silently abandoning the remaining files.
  for (const [name, record] of Object.entries(state.groups)) {
    if (record.status !== "done") continue
    const legacy = Object.keys(record.units)
    if (
      !legacy.length ||
      legacy.some(
        (unit) =>
          !/^proj-[a-zA-Z0-9_.:@-]+\.(service|timer)$/.test(unit) ||
          unit.slice(5).replace(/\.(service|timer)$/, "") !== name ||
          !marked.has(unit.slice(5)),
      )
    )
      continue
    groups.set(name, { name, legacy, replacement: legacy.map((unit) => unit.slice(5)) })
  }
  const selected = [...groups.values()].filter((g) => !only || [g.name, ...g.legacy, ...g.replacement].includes(only))
  if (
    only &&
    selected.length === 0 &&
    !unpaired.some(
      (name) => name === only || name.slice(5) === only || name.slice(5).replace(/\.(service|timer)$/, "") === only,
    )
  )
    throw new Error(`No paired group matches ${only}`)
  const unresolved = unpaired.filter((name) => ![...groups.values()].some((group) => group.legacy.includes(name)))
  for (const name of unresolved)
    if (!only || name === only || name.slice(5) === only) runner.log(`SKIP unpaired ${name}`)
  const snapshot = async (g: Group): Promise<Record<string, Snapshot>> => {
    const units: Record<string, Snapshot> = {}
    for (const name of g.legacy) {
      const enabled = await output(["is-enabled", name])
      const active = await output(["is-active", name])
      if (!enabledStates.has(enabled) || (!quiet.has(active) && active !== "active"))
        throw new Error(`Cannot safely snapshot state of ${name}: ${enabled}/${active}`)
      units[name] = { enabled, active }
    }
    return units
  }
  const activeOriginally = (s: Snapshot) =>
    s.active === "active" || s.active === "activating" || s.active === "reloading"
  const isEnabled = (s: Snapshot) => s.enabled === "enabled" || s.enabled === "enabled-runtime"
  const ordered = (units: string[]) =>
    [...units].sort((a, b) => Number(b.endsWith(".timer")) - Number(a.endsWith(".timer")))
  const inactive = async (units: string[]) => {
    for (const unit of units) if (!quiet.has(await output(["is-active", unit]))) return false
    return true
  }
  const listenerOwned = async (unit: string, port: string) => {
    const result = await runner.command("ss", ["-ltnpH", `sport = :${port}`])
    if (result.code !== 0 || !result.stdout.trim()) return false
    const lines = result.stdout.trim().split("\n")
    if (lines.some((line) => !/pid=\d+/.test(line))) return false
    const pids = [...result.stdout.matchAll(/pid=(\d+)/g)].map((match) => match[1]!)
    if (!pids.length) return false
    const cg = await output(["show", "-p", "ControlGroup", "--value", unit])
    if (!cg.startsWith("/") || cg === "/" || cg.includes("..")) return false
    const members = new Set<string>()
    const visit = async (path: string): Promise<void> => {
      const procs = await runner.read(join(path, "cgroup.procs"))
      if (procs === undefined) throw new Error(`Cannot read ${path}/cgroup.procs`)
      for (const pid of procs.trim().split(/\s+/)) if (pid) members.add(pid)
      for (const child of await runner.list(path)) {
        if (child === "." || child === ".." || child.includes("/")) continue
        // Only recurse into child cgroups; ordinary control files have no cgroup.procs.
        if ((await runner.read(join(path, child, "cgroup.procs"))) !== undefined) await visit(join(path, child))
      }
    }
    try {
      await visit(join("/sys/fs/cgroup", cg))
    } catch {
      return false
    }
    // Every listener must live in the replacement's cgroup (verified for all live fixed-port units).
    return pids.every((pid) => members.has(pid))
  }
  const readiness = async (unit: string, timer: boolean) => {
    const file = await runner.read(join(unitDir, unit))
    if (file === undefined || file.split("\n", 1)[0] !== marker) return false
    // The renderer always emits Environment=PORT=<number> for fixed-port services,
    // including when {port} is substituted into ExecStart.
    const port = file.match(/^Environment=(?:"?PORT=)(\d+)"?\s*$/m)?.[1]
    const deadline = runner.now() + timeout * 1000
    for (;;) {
      if (timer) {
        const active = await output(["is-active", unit])
        const next = await output(["show", "-p", "NextElapseUSecRealtime", "--value", unit])
        if (active === "active" && next && next !== "0" && next !== "n/a") return true
      } else if ((await output(["is-active", unit])) === "active" && (!port || (await listenerOwned(unit, port)))) {
        await runner.sleep(5000)
        return (await output(["is-active", unit])) === "active" && (!port || (await listenerOwned(unit, port)))
      }
      if (runner.now() >= deadline) break
      await runner.sleep(Math.min(1000, deadline - runner.now()))
    }
    return false
  }
  const enable = async (g: Group, record: RecordState) => {
    // Disable first: the persisted in-progress journal allows rollback after a
    // crash without ever leaving both identities enabled at boot.
    for (const old of g.legacy) await checked(["disable", "--no-reload", old])
    for (const old of g.legacy) {
      const s = record.units[old]
      if (s && isEnabled(s))
        await checked([
          "enable",
          "--no-reload",
          ...(s.enabled === "enabled-runtime" ? ["--runtime"] : []),
          old.slice(5),
        ])
      else await checked(["disable", "--no-reload", old.slice(5)])
    }
  }
  const statesMatch = async (g: Group, record: RecordState) => {
    for (const old of g.legacy) {
      const s = record.units[old]
      if (!s || !quiet.has(await output(["is-active", old]))) return false
      const enabled = await output(["is-enabled", old])
      // An interrupted cleanup leaves already-unlinked legacy units as not-found.
      const unlinked = enabled === "not-found" && (await runner.read(join(unitDir, old))) === undefined
      if (!unlinked && (!enabledStates.has(enabled) || isEnabled({ enabled, active: "inactive" }))) return false
      const replacement = await output(["is-active", old.slice(5)])
      if (activeOriginally(s) ? replacement !== "active" : !quiet.has(replacement)) return false
      const newEnabled = await output(["is-enabled", old.slice(5)])
      if (!enabledStates.has(newEnabled) || isEnabled({ enabled: newEnabled, active: "inactive" }) !== isEnabled(s))
        return false
    }
    return true
  }
  // Units whose replacement must be running and ready (timer groups: only the timer).
  const activeTargets = (g: Group, record: RecordState) =>
    g.legacy.filter(
      (old) =>
        activeOriginally(record.units[old]!) && (!g.legacy.some((u) => u.endsWith(".timer")) || old.endsWith(".timer")),
    )
  const rollback = async (g: Group, record: RecordState, reason: string) => {
    for (const name of ordered(g.replacement)) await systemctl(["stop", name])
    if (!(await inactive(g.replacement))) {
      record.status = "failed-uncertain"
      record.error = `${reason}; replacement not verified inactive`
      await save()
      return
    }
    for (const name of g.replacement) await checked(["disable", "--no-reload", name])
    for (const name of g.legacy) {
      const s = record.units[name]
      if (s && isEnabled(s))
        await checked(["enable", "--no-reload", ...(s.enabled === "enabled-runtime" ? ["--runtime"] : []), name])
    }
    // Preserve a timer's most recent trigger time if the replacement dispatched.
    const timer = g.replacement.find((n) => n.endsWith(".timer"))
    if (timer) await runner.copyStamp(join(timerDir, `stamp-${timer}`), join(timerDir, `stamp-proj-${timer}`))
    for (const name of [...ordered(g.legacy)].reverse()) {
      if (record.units[name] && activeOriginally(record.units[name])) await checked(["start", name])
    }
    for (const name of g.legacy) {
      if (
        record.units[name] &&
        activeOriginally(record.units[name]) &&
        (await output(["is-active", name])) !== "active"
      )
        throw new Error(`Could not verify restarted ${name}`)
    }
    record.status = "failed"
    record.error = reason
    await save()
  }
  let failures = unresolved.filter((name) => !only || name === only || name.slice(5) === only).length
  runner.log("GROUP | LEGACY | NEW | SNAPSHOT | RESULT")
  if (!apply) {
    for (const g of selected) {
      const record = state.groups[g.name]
      const units = record?.units ?? (await snapshot(g))
      runner.log(
        `${g.name} | ${g.legacy.join(", ")} | ${g.replacement.join(", ")} | ${JSON.stringify(units)} | ${record?.status ?? "would migrate"}`,
      )
    }
    return { failures }
  }
  // Persist every new snapshot before any systemd mutation.
  for (const g of selected)
    if (!state.groups[g.name]) {
      state.groups[g.name] = { status: "pending", units: await snapshot(g) }
      await save()
    }
  await checked(["daemon-reload"])
  for (const g of selected) {
    const record = state.groups[g.name]!
    if (record.status === "done" || record.status === "cleaned") continue
    if ((record.status === "failed" || record.status === "failed-uncertain") && !retryFailed) {
      failures++
      continue
    }
    try {
      runner.log(`${g.name}: ${record.status === "in-progress" ? "resuming" : "cutting over"}`)
      if (record.status === "in-progress" || record.status === "failed-uncertain") {
        let ready = await inactive(g.legacy)
        for (const old of activeTargets(g, record))
          ready = ready && (await readiness(old.slice(5), old.endsWith(".timer")))
        // Inactive snapshots can also be finished if both sides are quiet.
        for (const old of g.legacy.filter((name) => !activeOriginally(record.units[name]!))) {
          if (!quiet.has(await output(["is-active", old.slice(5)]))) ready = false
        }
        if (ready) {
          await enable(g, record)
          if (!(await statesMatch(g, record))) throw new Error("resumed state verification failed")
          record.status = "done"
          delete record.error
          await save()
          continue
        }
        await rollback(g, record, "interrupted migration")
        failures++
        continue
      }
      // Never stop a working legacy service while its replacement may already run.
      if (!(await inactive(g.replacement))) {
        record.status = "failed-uncertain"
        record.error = "replacement was not inactive before cutover"
        await save()
        failures++
        continue
      }
      record.status = "in-progress"
      delete record.error
      await save()
      let stopFailed = false
      for (const name of ordered(g.legacy)) {
        if ((await systemctl(["stop", name])).code !== 0) {
          stopFailed = true
          break
        }
      }
      if (stopFailed || !(await inactive(g.legacy))) {
        // A failed stop may nevertheless have stopped a unit. Restore only old
        // units that were originally active; never touch the replacement here.
        for (const name of [...ordered(g.legacy)].reverse()) {
          const observed = await output(["is-active", name])
          if (record.units[name] && activeOriginally(record.units[name]) && quiet.has(observed))
            await checked(["start", name])
        }
        record.status = "failed"
        record.error = "legacy stop failed or inactivity not verified"
        await save()
        failures++
        continue
      }
      const timer = g.legacy.find((n) => n.endsWith(".timer"))
      if (timer) await runner.copyStamp(join(timerDir, `stamp-${timer}`), join(timerDir, `stamp-${timer.slice(5)}`))
      const start = timer ? [timer] : g.legacy
      for (const old of start)
        if (record.units[old] && activeOriginally(record.units[old])) {
          const target = old.slice(5)
          await checked(["start", target])
          if (!(await readiness(target, old.endsWith(".timer")))) throw new Error(`${target} readiness timed out`)
        }
      await enable(g, record)
      if (!(await statesMatch(g, record))) throw new Error("cutover state verification failed")
      record.status = "done"
      delete record.error
      await save()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      try {
        await rollback(g, record, message)
      } catch (rollbackError) {
        record.status = "failed-uncertain"
        record.error = `${message}; rollback: ${String(rollbackError)}`
        await save()
      }
      failures++
    }
  }
  const cleaned: Group[] = []
  for (const g of selected) {
    const record = state.groups[g.name]!
    if (record.status !== "done") continue
    try {
      if (!(await statesMatch(g, record))) {
        record.error = "cleanup skipped: unit state drifted"
        runner.log(`${g.name}: WARNING ${record.error}`)
        await save()
        failures++
        continue
      }
      // Re-prove readiness right before removing the legacy fallback.
      let ready = true
      for (const old of activeTargets(g, record))
        ready = ready && (await readiness(old.slice(5), old.endsWith(".timer")))
      if (!ready) {
        record.error = "cleanup skipped: replacement not ready"
        runner.log(`${g.name}: WARNING ${record.error}`)
        await save()
        failures++
        continue
      }
      for (const name of ordered(g.legacy)) {
        // Recheck ownership immediately before destructive cleanup.
        const file = await runner.read(join(unitDir, name))
        if (file === undefined) continue
        if (file.split("\n", 1)[0] !== marker) throw new Error(`Legacy ownership changed: ${name}`)
        await runner.remove(join(unitDir, name))
        await runner.remove(join(unitDir, `${name}.d`))
      }
      runner.log(`${g.name}: legacy files removed`)
      cleaned.push(g)
    } catch (error) {
      record.error = `cleanup: ${String(error)}`
      await save()
      failures++
    }
  }
  if (cleaned.length) {
    await checked(["daemon-reload"])
    for (const g of cleaned) {
      for (const name of g.legacy) await systemctl(["reset-failed", name])
      state.groups[g.name]!.status = "cleaned"
      delete state.groups[g.name]!.error
      await save()
    }
  }
  for (const g of selected) {
    const r = state.groups[g.name]!
    runner.log(
      `${g.name} | ${g.legacy.join(", ")} | ${g.replacement.join(", ")} | ${JSON.stringify(r.units)} | ${r.status}${r.error ? `: ${r.error}` : ""}`,
    )
  }
  return { failures }
}
