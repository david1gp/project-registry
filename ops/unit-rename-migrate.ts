#!/usr/bin/env bun
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, utimes } from "node:fs/promises"
import { dirname } from "node:path"
import { unitRenameRun } from "../src/unit-rename/unitRenameRun.js"
import type { UnitRenameRunner } from "../src/unit-rename/unitRenameRunner.js"

const args = process.argv.slice(2)
const options = {
  unitDir: "/etc/systemd/system",
  stateFile: "/var/lib/project-registry/unit-rename-state.json",
  timerDir: "/var/lib/systemd/timers",
  apply: false,
  retryFailed: false,
  timeout: 60,
  only: undefined as string | undefined,
}
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === "--apply") options.apply = true
  else if (arg === "--dry-run") options.apply = false
  else if (arg === "--retry-failed") options.retryFailed = true
  else if (arg === "--unit-dir" || arg === "--state-file" || arg === "--only" || arg === "--timeout") {
    const value = args[++i]
    if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`)
    if (arg === "--unit-dir") options.unitDir = value
    if (arg === "--state-file") options.stateFile = value
    if (arg === "--only") options.only = value
    if (arg === "--timeout") options.timeout = Number(value)
  } else throw new Error(`Unknown argument: ${arg}`)
}
if (!Number.isFinite(options.timeout) || options.timeout <= 0)
  throw new Error("--timeout must be a positive number of seconds")
if (options.apply && process.getuid?.() !== 0) throw new Error("--apply must be run as root")
const read = async (path: string) => {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined
    throw error
  }
}
const atomic = async (path: string, value: string) => {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  const file = await open(temp, "w", 0o600)
  try {
    await file.writeFile(value)
    await file.sync()
  } finally {
    await file.close()
  }
  await rename(temp, path)
}
const runner: UnitRenameRunner = {
  list: readdir,
  read,
  writeAtomic: atomic,
  remove: (path) => rm(path, { recursive: true, force: true }),
  copyStamp: async (from, to) => {
    let source: Awaited<ReturnType<typeof stat>>
    try {
      source = await stat(from)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    await mkdir(dirname(to), { recursive: true })
    const temp = `${to}.${process.pid}.tmp`
    try {
      await copyFile(from, temp)
      await utimes(temp, source.atime, source.mtime)
      await rename(temp, to)
    } finally {
      await rm(temp, { force: true })
    }
  },
  command: async (program, argv) => {
    const proc = Bun.spawn([program, ...argv], { stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { code, stdout: stdout || stderr }
  },
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: console.log,
}
try {
  const result = await unitRenameRun(runner, options)
  if (result.failures) process.exitCode = 1
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
