import { describe, expect, test } from "bun:test"
import { createResult } from "#result"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"
import { type ManagedServiceAotCompileOptions, managedServiceAotCompile } from "./managedServiceAotCompile.js"

type Call = { command: string; args: string[] }

const directory = "/projects/semesterkur/.preview"

function filesystemFake(initial: Record<string, { mtimeMs: number; content?: string }>) {
  const files = new Map(Object.entries(initial))
  const filesystem: ManagedServiceAotFilesystem = {
    async readFile(path) {
      return files.get(path)?.content
    },
    async mtimeMs(path) {
      return files.get(path)?.mtimeMs
    },
  }
  return filesystem
}

function runnerFake(
  calls: Call[],
  failing: (argv: string[]) => { exitCode: number; stderr?: string } | undefined = () => undefined,
) {
  const runner: DevProcessRunner = async (command, args) => {
    calls.push({ command, args: [...args] })
    // The real argv follows `sh -c <script> sh <dir>`; runuser prefixes its own words.
    const base = command === "runuser" ? args.indexOf("sh") + 1 : 0
    const argv = args.slice(base + 4)
    if (argv[0] === "bun" && argv[1] === "--revision") {
      return createResult({ exitCode: 0, stdout: "1.3.1+abc\n", stderr: "" })
    }
    const outcome = failing(argv)
    return createResult({ exitCode: outcome?.exitCode ?? 0, stdout: "", stderr: outcome?.stderr ?? "" })
  }
  return runner
}

function options(overrides: Partial<ManagedServiceAotCompileOptions>): ManagedServiceAotCompileOptions {
  return {
    directory,
    aotProgramFile: "aot/web.aot",
    entry: "dist/origin/server.js",
    compileArgs: [],
    force: false,
    runner: runnerFake([]),
    filesystem: filesystemFake({
      [`${directory}/dist/origin/server.js`]: { mtimeMs: 5000 },
    }),
    ...overrides,
  }
}

describe("managedServiceAotCompile", () => {
  test("compiles with the exact bun build argv, then renames and stamps", async () => {
    const calls: Call[] = []
    const result = await managedServiceAotCompile(
      options({
        compileArgs: ["--aot-allow-code-from-disk"],
        runner: runnerFake(calls),
      }),
    )
    expect(result).toEqual({ success: true, data: { status: "built", output: `${directory}/aot/web.aot` } })
    const build = calls.find((call) => call.args.includes("build"))!
    expect(build.command).toBe("sh")
    expect(build.args).toEqual([
      "-c",
      'cd "$1" && umask 0002 && shift && exec "$@"',
      "sh",
      directory,
      "bun",
      "build",
      "--compile",
      "--aot",
      "--no-compile-runtime",
      "--aot-allow-code-from-disk",
      "dist/origin/server.js",
      "--outfile",
      `${directory}/aot/web.aot.tmp`,
    ])
    // Rename happens after the build, and the stamp last.
    const mv = calls.findIndex((call) => call.args.includes("mv"))
    const buildIndex = calls.indexOf(build)
    expect(mv).toBeGreaterThan(buildIndex)
    expect(calls.at(-1)!.args).toContain(`${directory}/aot/web.aot.bun-revision`)
    expect(calls.at(-1)!.args).toContain("1.3.1+abc")
  })

  test("runs every step as the service user through runuser with the unit's PATH and HOME", async () => {
    const calls: Call[] = []
    await managedServiceAotCompile(
      options({
        runner: runnerFake(calls),
        runAs: { user: "projects", group: "projects", homeDirectory: "/home/projects", pathValue: "/usr/bin:/bin" },
      }),
    )
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(call.command).toBe("runuser")
      expect(call.args.slice(0, 7)).toEqual(["-u", "projects", "-g", "projects", "--", "env", "PATH=/usr/bin:/bin"])
      expect(call.args).toContain("HOME=/home/projects")
    }
  })

  test("a fresh binary is skipped without compiling", async () => {
    const calls: Call[] = []
    const result = await managedServiceAotCompile(
      options({
        runner: runnerFake(calls),
        filesystem: filesystemFake({
          [`${directory}/dist/origin/server.js`]: { mtimeMs: 1000 },
          [`${directory}/aot/web.aot`]: { mtimeMs: 2000 },
          [`${directory}/aot/web.aot.bun-revision`]: { mtimeMs: 2000, content: "1.3.1+abc\n" },
        }),
      }),
    )
    expect(result).toEqual({ success: true, data: { status: "skipped", output: `${directory}/aot/web.aot` } })
    expect(calls.some((call) => call.args.includes("build"))).toBe(false)
  })

  test("force compiles even when the binary is fresh", async () => {
    const calls: Call[] = []
    const result = await managedServiceAotCompile(
      options({
        force: true,
        runner: runnerFake(calls),
        filesystem: filesystemFake({
          [`${directory}/dist/origin/server.js`]: { mtimeMs: 1000 },
          [`${directory}/aot/web.aot`]: { mtimeMs: 2000 },
          [`${directory}/aot/web.aot.bun-revision`]: { mtimeMs: 2000, content: "1.3.1+abc" },
        }),
      }),
    )
    expect(result).toMatchObject({ success: true, data: { status: "built" } })
    expect(calls.some((call) => call.args.includes("build"))).toBe(true)
  })

  test("a failed build removes the temp file, does not rename, and does not stamp", async () => {
    const calls: Call[] = []
    const result = await managedServiceAotCompile(
      options({
        runner: runnerFake(calls, (argv) =>
          argv.includes("build") ? { exitCode: 1, stderr: "error: boom" } : undefined,
        ),
      }),
    )
    expect(result.success).toBe(false)
    if (!result.success) expect(result.errorMessage).toContain("bun build failed (exit 1): error: boom")
    expect(calls.some((call) => call.args.includes("mv"))).toBe(false)
    expect(calls.some((call) => call.args.includes("rm"))).toBe(true)
    expect(calls.some((call) => call.args.some((arg) => arg.endsWith(".bun-revision")))).toBe(false)
  })

  test("a missing entry is an error before anything is built", async () => {
    const calls: Call[] = []
    const result = await managedServiceAotCompile(
      options({
        runner: runnerFake(calls),
        filesystem: filesystemFake({}),
      }),
    )
    expect(result.success).toBe(false)
    expect(calls.some((call) => call.args.includes("build"))).toBe(false)
  })
})
