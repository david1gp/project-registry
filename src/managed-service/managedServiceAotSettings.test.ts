import { describe, expect, test } from "bun:test"
import { managedServiceAotArgsSplit } from "./managedServiceAotArgsSplit.js"
import { managedServiceAotEnvParse } from "./managedServiceAotEnvParse.js"
import { managedServiceAotName } from "./managedServiceAotName.js"
import { managedServiceAotSettingsResolve } from "./managedServiceAotSettingsResolve.js"

describe("managedServiceAotEnvParse", () => {
  test("parses KEY=value lines, skipping blanks and comments", () => {
    expect(
      managedServiceAotEnvParse(
        [
          "# comment",
          "",
          "BUN_AOT_ENTRY=src/server.ts",
          "export BUN_AOT_COMPILE_ARGS=--aot-allow-code-from-disk",
          "  ",
        ].join("\n"),
      ),
    ).toEqual({ BUN_AOT_ENTRY: "src/server.ts", BUN_AOT_COMPILE_ARGS: "--aot-allow-code-from-disk" })
  })

  test("strips matching quotes and does not expand or evaluate", () => {
    expect(
      managedServiceAotEnvParse(
        ['A="hello world"', "B='$HOME stays literal'", 'C="say \\"hi\\""', "D=$(rm -rf /)"].join("\n"),
      ),
    ).toEqual({ A: "hello world", B: "$HOME stays literal", C: 'say "hi"', D: "$(rm -rf /)" })
  })

  test("an unquoted value ends at a space-hash comment; a hash inside a word stays", () => {
    expect(managedServiceAotEnvParse("A=dist/server.js # entry\nB=abc#def")).toEqual({
      A: "dist/server.js",
      B: "abc#def",
    })
  })

  test("invalid keys are ignored and a later key wins", () => {
    expect(managedServiceAotEnvParse("1BAD=x\nbad-key=y\nGOOD=1\nGOOD=2")).toEqual({ GOOD: "2" })
  })
})

describe("managedServiceAotName", () => {
  test("uppercases the basename without .aot and maps non-alphanumerics to _", () => {
    expect(managedServiceAotName("aot/web.aot")).toBe("WEB")
    expect(managedServiceAotName(".bun-aot/worker.aot")).toBe("WORKER")
    expect(managedServiceAotName("aot/my-worker.v2.aot")).toBe("MY_WORKER_V2")
  })
})

describe("managedServiceAotArgsSplit", () => {
  test("splits on whitespace and groups quoted arguments", () => {
    expect(managedServiceAotArgsSplit(`--aot-allow-code-from-disk --asset "public dir" 'a b'`)).toEqual({
      success: true,
      data: ["--aot-allow-code-from-disk", "--asset", "public dir", "a b"],
    })
    expect(managedServiceAotArgsSplit("   ")).toEqual({ success: true, data: [] })
  })

  test("an unterminated quote is an error", () => {
    expect(managedServiceAotArgsSplit(`--asset "public`).success).toBe(false)
  })
})

describe("managedServiceAotSettingsResolve", () => {
  test("defaults: entry dist/origin/server.js and no compile args", () => {
    expect(managedServiceAotSettingsResolve({ aotProgramFile: "aot/web.aot", env: {} })).toEqual({
      success: true,
      data: { entry: "dist/origin/server.js", compileArgs: [] },
    })
  })

  test("BUN_AOT_ENTRY overrides the default; BUN_AOT_ENTRY_<NAME> overrides both", () => {
    const env = { BUN_AOT_ENTRY: "src/shared.ts", BUN_AOT_ENTRY_WORKER: "src/worker.ts" }
    expect(managedServiceAotSettingsResolve({ aotProgramFile: ".bun-aot/web.aot", env })).toMatchObject({
      data: { entry: "src/shared.ts" },
    })
    expect(managedServiceAotSettingsResolve({ aotProgramFile: ".bun-aot/worker.aot", env })).toMatchObject({
      data: { entry: "src/worker.ts" },
    })
  })

  test("an empty per-name entry falls through to the shared entry", () => {
    expect(
      managedServiceAotSettingsResolve({
        aotProgramFile: "aot/web.aot",
        env: { BUN_AOT_ENTRY_WEB: "  ", BUN_AOT_ENTRY: "src/shared.ts" },
      }),
    ).toMatchObject({ data: { entry: "src/shared.ts" } })
  })

  test("BUN_AOT_COMPILE_ARGS_<NAME> replaces the shared compile args", () => {
    const env = { BUN_AOT_COMPILE_ARGS: "--aot-allow-code-from-disk", BUN_AOT_COMPILE_ARGS_WORKER: "--asset x" }
    expect(managedServiceAotSettingsResolve({ aotProgramFile: "aot/web.aot", env })).toMatchObject({
      data: { compileArgs: ["--aot-allow-code-from-disk"] },
    })
    expect(managedServiceAotSettingsResolve({ aotProgramFile: "aot/worker.aot", env })).toMatchObject({
      data: { compileArgs: ["--asset", "x"] },
    })
  })

  test("an entry that escapes the project or looks like a flag is rejected", () => {
    for (const entry of ["../outside.ts", "/abs/entry.ts", "-flag.ts", "src/a b.ts"]) {
      expect(
        managedServiceAotSettingsResolve({ aotProgramFile: "aot/web.aot", env: { BUN_AOT_ENTRY: entry } }).success,
      ).toBe(false)
    }
  })
})
