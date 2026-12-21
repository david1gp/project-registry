import { describe, expect, test } from "bun:test"
import { managedServiceAotScriptParse } from "./managedServiceAotScriptParse.js"

function parsed(script: string) {
  const result = managedServiceAotScriptParse(script)
  if (!result.success) throw new Error(result.errorMessage)
  return result.data
}

describe("managedServiceAotScriptParse", () => {
  test("a script without --aot-program-file is plain Bun, not an error", () => {
    expect(parsed("cd .preview && BUILD_SHA=$(cat dist/.build-sha) bun dist/origin/server.js")).toBeUndefined()
    expect(parsed("bun run start")).toBeUndefined()
  })

  test("bare bun with an AOT program file and no cd prefix", () => {
    expect(parsed("bun --no-env-file --aot-program-file aot/web.aot")).toEqual({
      aotProgramFile: "aot/web.aot",
      runtimeArgs: ["--no-env-file"],
    })
  })

  test("cd prefix sets the directory the program file is relative to", () => {
    expect(parsed("cd .preview && bun --no-env-file --aot-program-file aot/web.aot")).toEqual({
      directory: ".preview",
      aotProgramFile: "aot/web.aot",
      runtimeArgs: ["--no-env-file"],
    })
  })

  test("exec is accepted after the cd prefix", () => {
    expect(parsed("cd .preview && exec bun --aot-program-file aot/web.aot")).toEqual({
      directory: ".preview",
      aotProgramFile: "aot/web.aot",
      runtimeArgs: [],
    })
  })

  test("extra args before and after the flag are kept as runtime args, the flag pair is not", () => {
    expect(parsed("bun --no-env-file --aot-program-file aot/web.aot --port 3053 --verbose")).toEqual({
      aotProgramFile: "aot/web.aot",
      runtimeArgs: ["--no-env-file", "--port", "3053", "--verbose"],
    })
  })

  test("the --aot-program-file=<path> form is accepted", () => {
    expect(parsed("bun --aot-program-file=aot/worker.aot")).toEqual({
      aotProgramFile: "aot/worker.aot",
      runtimeArgs: [],
    })
  })

  test("an AOT script in an unsupported shape is an error, never silently plain", () => {
    for (const script of [
      "if command -v bun-aot-run; then bun --aot-program-file aot/web.aot; fi",
      "cd .preview; bun --aot-program-file aot/web.aot",
      "bun --aot-program-file aot/web.aot && echo done",
      "bun --aot-program-file aot/web.aot $PORT",
      "node --aot-program-file aot/web.aot",
      "bun --aot-program-file /abs/web.aot",
      "bun --aot-program-file ../web.aot",
      "bun --aot-program-file aot/web.js",
      "bun --aot-program-file",
      "bun --aot-program-file aot/a.aot --aot-program-file aot/b.aot",
      "cd /etc && bun --aot-program-file aot/web.aot",
      "cd ../other && bun --aot-program-file aot/web.aot",
    ]) {
      const result = managedServiceAotScriptParse(script)
      expect(result.success).toBe(false)
    }
  })
})
