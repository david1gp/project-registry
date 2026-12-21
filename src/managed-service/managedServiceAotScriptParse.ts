import { isAbsolute } from "node:path"
import { createResult, createResultErrorCode, type Result } from "#result"
import type { ManagedServiceAotScript } from "./ManagedServiceAotScript.js"

const flag = "--aot-program-file"
// Every token must be shell-inert: no quoting, no operators, no expansions.
// Only a leading `cd <dir> &&` may carry the `&&` operator (checked below).
const inertTokenPattern = /^[A-Za-z0-9._/:=@%+,-]+$/
const relativePathPattern = /^[A-Za-z0-9._/-]+$/

function relativePathIsSafe(path: string): boolean {
  return (
    path !== "" &&
    relativePathPattern.test(path) &&
    !isAbsolute(path) &&
    !path.startsWith("-") &&
    !path.split("/").includes("..")
  )
}

/**
 * Parse a `preview:start` script body. Pure: no shell, no eval. Returns
 * `undefined` when the script has no `--aot-program-file` (plain Bun), and an
 * error when it asks for AOT in a shape this parser does not support, so a
 * half-understood script never starts a service without its compile step.
 */
export function managedServiceAotScriptParse(script: string): Result<ManagedServiceAotScript | undefined> {
  const op = "managedServiceAotScriptParse"
  const tokens = script.trim().split(/\s+/)
  if (!tokens.some((token) => token === flag || token.startsWith(`${flag}=`))) return createResult(undefined)

  const invalid = (reason: string) =>
    createResultErrorCode(op, `preview:start is not a supported AOT command: ${reason}`, "request.invalid")

  let index = 0
  let directory: string | undefined
  if (tokens[0] === "cd") {
    const candidate = tokens[1]
    if (candidate === undefined || tokens[2] !== "&&") return invalid("expected `cd <dir> && …`")
    if (!relativePathIsSafe(candidate))
      return invalid(`cd directory ${candidate} must be a relative path inside the project`)
    directory = candidate
    index = 3
  }
  if (tokens[index] === "exec") index += 1
  if (tokens[index] !== "bun") return invalid("expected `bun`")

  const bunTokens = tokens.slice(index)
  const unsupported = bunTokens.find((token) => !inertTokenPattern.test(token))
  if (unsupported !== undefined) return invalid(`unsupported token ${unsupported}`)

  // Bun only accepts --aot-program-file as the first argument; other Bun flags
  // belong in BUN_OPTIONS (env). Arguments after the path are the program's own.
  const args = bunTokens.slice(1)
  const first = args[0] ?? ""
  const inline = first.startsWith(`${flag}=`)
  if (first !== flag && !inline) return invalid(`${flag} must be the first argument after bun`)
  if (args.slice(1).some((token) => token === flag || token.startsWith(`${flag}=`))) {
    return invalid(`exactly one ${flag} is allowed`)
  }
  const aotProgramFile = inline ? first.slice(flag.length + 1) : (args[1] ?? "")
  if (!relativePathIsSafe(aotProgramFile)) {
    return invalid(`${flag} path ${aotProgramFile} must be a relative path inside the project`)
  }
  if (!/(^|\/)[^/]+\.aot$/.test(aotProgramFile)) return invalid(`${flag} path must end in .aot`)

  return createResult({
    ...(directory === undefined ? {} : { directory }),
    aotProgramFile,
  })
}
