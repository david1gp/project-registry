import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import {
  managedServiceConfigFixture,
  managedServiceFilesystemFake,
  managedServiceProjectFilesystemFake,
  managedServiceProjectFixture,
  type RunnerCall,
} from "../../test/fixtures/managedServiceFixtures.js"
import type { Actor } from "../access/Actor.js"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"
import { managedServicesCreate } from "./managedServicesCreate.js"

const actor: Actor = { subject: null, username: "leo", role: "own" }
const directory = "/projects/semesterkur"

const aotScript = "cd .preview && bun --aot-program-file aot/web.aot"

function project() {
  return [
    managedServiceProjectFixture("leo", "semesterkur", [
      { id: "preview", port: 3053, service: { autostart: true, command: "bun run preview:start" } },
    ]),
  ]
}

function aotFilesystem(files: Record<string, { mtimeMs: number; content?: string }>): ManagedServiceAotFilesystem {
  return {
    async readFile(path) {
      return files[path]?.content
    },
    async mtimeMs(path) {
      return files[path]?.mtimeMs
    },
  }
}

function setup(options: {
  script?: string
  buildExitCode?: number
  aotFiles?: Record<string, { mtimeMs: number; content?: string }>
}) {
  const calls: RunnerCall[] = []
  const runner: DevProcessRunner = async (command, args) => {
    calls.push({ command, args: [...args] })
    if (args.includes("--revision")) return createResult({ exitCode: 0, stdout: "1.3.1+abc\n", stderr: "" })
    if (args.includes("build"))
      return createResult({ exitCode: options.buildExitCode ?? 0, stdout: "", stderr: "boom" })
    if (command === "systemctl" && args[0] === "show")
      return createResult({
        exitCode: 0,
        stdout: "ActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=42\n",
        stderr: "",
      })
    return createResult({ exitCode: 0, stdout: "", stderr: "" })
  }
  const projectFilesystem = managedServiceProjectFilesystemFake({
    semesterkur: {
      packageJson: { scripts: { "preview:start": options.script ?? aotScript } },
      files: [".preview", ".preview/aot"],
    },
  })
  const services = managedServicesCreate({
    config: managedServiceConfigFixture,
    projectsRead: async () => createResult(project()),
    runner,
    filesystem: managedServiceFilesystemFake(),
    projectFilesystem,
    logStreamer: () => ({ stdout: new Response("").body!, cancel: () => {} }),
    // The script cds into .preview, so the entry is relative to it.
    aotFilesystem: aotFilesystem({
      [`${directory}/.preview/dist/origin/server.js`]: { mtimeMs: 5000 },
      ...(options.aotFiles ?? {}),
    }),
    aotRunAs: undefined,
    clock: () => Date.UTC(2026, 11, 21),
  })
  return { services, calls }
}

const systemctlRestart = (calls: RunnerCall[]) =>
  calls.findIndex(
    (call) =>
      call.command === "systemctl" && call.args[0] === "restart" && call.args[1] === "semesterkur-preview.service",
  )

describe("managedServicesCreate AOT previews", () => {
  test("svc restart compiles before any systemctl call and then restarts", async () => {
    const { services, calls } = setup({})
    const result = await services.act(actor, "restart", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(true)
    const build = calls.findIndex((call) => call.args.includes("build"))
    const firstSystemctl = calls.findIndex((call) => call.command === "systemctl")
    expect(build).toBeGreaterThanOrEqual(0)
    expect(firstSystemctl).toBeGreaterThan(build)
    expect(systemctlRestart(calls)).toBeGreaterThan(build)
  })

  test("svc restart recompiles even a binary that looks fresh (other chunks may have changed)", async () => {
    const { services, calls } = setup({
      aotFiles: {
        [`${directory}/.preview/aot/web.aot`]: { mtimeMs: 6000 },
        [`${directory}/.preview/aot/web.aot.bun-revision`]: { mtimeMs: 6000, content: "1.3.1+abc" },
      },
    })
    const result = await services.act(actor, "restart", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(true)
    expect(calls.some((call) => call.args.includes("build"))).toBe(true)
    expect(systemctlRestart(calls)).toBeGreaterThan(calls.findIndex((call) => call.args.includes("build")))
  })

  test("svc start recompiles a fresh binary too", async () => {
    const { services, calls } = setup({
      aotFiles: {
        [`${directory}/.preview/aot/web.aot`]: { mtimeMs: 6000 },
        [`${directory}/.preview/aot/web.aot.bun-revision`]: { mtimeMs: 6000, content: "1.3.1+abc" },
      },
    })
    const result = await services.act(actor, "start", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(true)
    expect(calls.some((call) => call.args.includes("build"))).toBe(true)
  })

  test("a failed compile never touches the unit: no reconcile, no systemctl, the error is returned", async () => {
    const { services, calls } = setup({ buildExitCode: 1 })
    const result = await services.act(actor, "restart", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("bun build failed (exit 1): boom")
    expect(calls.some((call) => call.command === "systemctl")).toBe(false)
  })

  test("a plain (non-AOT) preview restarts exactly as before, with no compile", async () => {
    const { services, calls } = setup({ script: "cd .preview && bun dist/origin/server.js" })
    const result = await services.act(actor, "restart", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(true)
    expect(calls.some((call) => call.args.includes("build") || call.args.includes("--revision"))).toBe(false)
    expect(systemctlRestart(calls)).toBeGreaterThanOrEqual(0)
  })

  test("stop does not compile", async () => {
    const { services, calls } = setup({ buildExitCode: 1 })
    const result = await services.act(actor, "stop", { project: "semesterkur", service: "preview" })
    expect(result.success).toBe(true)
    expect(calls.some((call) => call.args.includes("build"))).toBe(false)
  })

  test("aot rebuild compiles a stale binary and restarts it", async () => {
    const { services, calls } = setup({})
    const result = await services.aotRebuild(actor, { force: false })
    expect(result).toEqual({
      success: true,
      data: [
        {
          project: "semesterkur",
          service: "preview",
          status: "ok",
          detail: `compiled ${directory}/.preview/aot/web.aot and restarted`,
        },
      ],
    })
    expect(systemctlRestart(calls)).toBeGreaterThan(calls.findIndex((call) => call.args.includes("build")))
  })

  test("aot rebuild skips a fresh binary and restarts nothing", async () => {
    const { services, calls } = setup({
      aotFiles: {
        [`${directory}/.preview/aot/web.aot`]: { mtimeMs: 6000 },
        [`${directory}/.preview/aot/web.aot.bun-revision`]: { mtimeMs: 6000, content: "1.3.1+abc" },
      },
    })
    const result = await services.aotRebuild(actor, { project: "semesterkur", force: false })
    expect(result.success && result.data[0]?.status).toBe("skipped")
    expect(calls.some((call) => call.command === "systemctl" && call.args[0] === "restart")).toBe(false)
  })

  test("aot rebuild with --force compiles a fresh binary", async () => {
    const { services, calls } = setup({
      aotFiles: {
        [`${directory}/.preview/aot/web.aot`]: { mtimeMs: 6000 },
        [`${directory}/.preview/aot/web.aot.bun-revision`]: { mtimeMs: 6000, content: "1.3.1+abc" },
      },
    })
    const result = await services.aotRebuild(actor, { force: true })
    expect(result.success && result.data[0]?.status).toBe("ok")
    expect(calls.some((call) => call.args.includes("build"))).toBe(true)
  })

  test("aot rebuild reports a failed compile and restarts nothing", async () => {
    const { services, calls } = setup({ buildExitCode: 2 })
    const result = await services.aotRebuild(actor, { force: false })
    expect(result.success && result.data[0]?.status).toBe("failed")
    expect(calls.some((call) => call.command === "systemctl" && call.args[0] === "restart")).toBe(false)
  })

  test("aot rebuild for a project with no AOT preview is an empty result", async () => {
    const { services } = setup({ script: "cd .preview && bun dist/origin/server.js" })
    const result = await services.aotRebuild(actor, { force: false })
    expect(result).toEqual({ success: true, data: [] })
  })

  describe("declared AOT program of a service with its own command", () => {
    const workerRoot = "/projects/archive"
    function workerSetup(envContent: string | undefined) {
      const calls: RunnerCall[] = []
      const runner: DevProcessRunner = async (command, args) => {
        calls.push({ command, args: [...args] })
        if (args.includes("--revision")) return createResult({ exitCode: 0, stdout: "1.3.1+abc\n", stderr: "" })
        if (command === "systemctl" && args[0] === "show")
          return createResult({
            exitCode: 0,
            stdout: "ActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=42\n",
            stderr: "",
          })
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      }
      const services = managedServicesCreate({
        config: managedServiceConfigFixture,
        projectsRead: async () =>
          createResult([
            managedServiceProjectFixture("leo", "archive", [
              {
                id: "preview-worker",
                port: undefined,
                service: { autostart: true, command: "bash ops/worker/preview-native-run.bash" },
              },
            ]),
          ]),
        runner,
        filesystem: managedServiceFilesystemFake(),
        projectFilesystem: managedServiceProjectFilesystemFake({
          archive: { packageJson: { scripts: {} }, files: [".preview", ".preview/dist", ".preview/dist/worker"] },
        }),
        logStreamer: () => ({ stdout: new Response("").body!, cancel: () => {} }),
        aotFilesystem: aotFilesystem({
          ...(envContent === undefined ? {} : { [`${workerRoot}/.env.preview`]: { mtimeMs: 1, content: envContent } }),
          [`${workerRoot}/.preview/dist/worker/src/worker.ts`]: { mtimeMs: 5000 },
        }),
        aotRunAs: undefined,
        clock: () => Date.UTC(2026, 11, 21),
      })
      return { services, calls }
    }
    const declared =
      "BUN_AOT_PROGRAM_PREVIEW_WORKER=.preview/dist/worker/worker.aot\nBUN_AOT_ENTRY_WORKER=src/worker.ts\n"

    test("aot rebuild lists, compiles in the program directory and restarts it", async () => {
      const { services, calls } = workerSetup(declared)
      const result = await services.aotRebuild(actor, { force: false })
      expect(result.success && result.data[0]).toMatchObject({
        project: "archive",
        service: "preview-worker",
        status: "ok",
      })
      const build = calls.find((call) => call.args.includes("build"))
      expect(build?.args).toContain(`${workerRoot}/.preview/dist/worker`)
      expect(build?.args).toContain("src/worker.ts")
      expect(calls.some((call) => call.command === "systemctl" && call.args[0] === "restart")).toBe(true)
    })

    test("svc restart compiles it first", async () => {
      const { services, calls } = workerSetup(declared)
      const result = await services.act(actor, "restart", { project: "archive", service: "preview-worker" })
      expect(result.success).toBe(true)
      const build = calls.findIndex((call) => call.args.includes("build"))
      expect(build).toBeGreaterThanOrEqual(0)
      expect(calls.findIndex((call) => call.command === "systemctl")).toBeGreaterThan(build)
    })

    test("an undeclared command service is untouched", async () => {
      const { services, calls } = workerSetup("BUN_AOT_ENTRY=x.ts\n")
      expect(await services.aotRebuild(actor, { force: false })).toEqual({ success: true, data: [] })
      expect(await services.act(actor, "restart", { project: "archive", service: "preview-worker" })).toMatchObject({
        success: true,
      })
      expect(calls.some((call) => call.args.includes("build"))).toBe(false)
    })

    test("a declared path outside the project is rejected", async () => {
      const { services } = workerSetup("BUN_AOT_PROGRAM_PREVIEW_WORKER=../x/worker.aot\n")
      const result = await services.aotRebuild(actor, { force: false })
      expect(result.success && result.data[0]?.status).toBe("failed")
    })
  })
})
