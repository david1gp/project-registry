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

  test("bun --aot-program-file <path> with no cd prefix", () => {
    expect(parsed("bun --aot-program-file aot/web.aot")).toEqual({ aotProgramFile: "aot/web.aot" })
  })

  test("cd prefix sets the directory the program file is relative to", () => {
    expect(parsed("cd .preview && bun --aot-program-file aot/web.aot")).toEqual({
      directory: ".preview",
      aotProgramFile: "aot/web.aot",
    })
  })

  test("exec is accepted after the cd prefix", () => {
    expect(parsed("cd .preview && exec bun --aot-program-file aot/web.aot")).toEqual({
      directory: ".preview",
      aotProgramFile: "aot/web.aot",
    })
  })

  test("arguments after the path belong to the program and are not parsed", () => {
    expect(parsed("bun --aot-program-file aot/web.aot --port 3053 --verbose")).toEqual({
      aotProgramFile: "aot/web.aot",
    })
  })

  test("the --aot-program-file=<path> form is accepted", () => {
    expect(parsed("bun --aot-program-file=aot/worker.aot")).toEqual({ aotProgramFile: "aot/worker.aot" })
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
      // Bun rejects any flag before --aot-program-file at startup: fail here, not after a restart.
      "bun --no-env-file --aot-program-file aot/web.aot",
      "bun --aot-program-file --no-env-file aot/web.aot",
      "cd /etc && bun --aot-program-file aot/web.aot",
      "cd ../other && bun --aot-program-file aot/web.aot",
    ]) {
      const result = managedServiceAotScriptParse(script)
      expect(result.success).toBe(false)
    }
  })
})
