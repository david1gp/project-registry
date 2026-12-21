import { isAbsolute } from "node:path"
import { createResult, createResultErrorCode, type Result } from "#result"
import { managedServiceAotArgsSplit } from "./managedServiceAotArgsSplit.js"
import { managedServiceAotName } from "./managedServiceAotName.js"

export const managedServiceAotDefaultEntry = "dist/origin/server.js"

export type ManagedServiceAotSettings = {
  /** Source entry, relative to the directory the compile runs in. */
  entry: string
  compileArgs: string[]
}

const entryPattern = /^[A-Za-z0-9._/-]+$/

/**
 * Resolve the compile entry and flags for one `--aot-program-file` from the
 * project's `.env.preview` values. Per-binary keys win over shared ones:
 * `BUN_AOT_ENTRY_<NAME>` > `BUN_AOT_ENTRY` > `dist/origin/server.js`, and
 * `BUN_AOT_COMPILE_ARGS_<NAME>` replaces `BUN_AOT_COMPILE_ARGS` (default empty).
 */
export function managedServiceAotSettingsResolve(options: {
  aotProgramFile: string
  env: Readonly<Record<string, string>>
}): Result<ManagedServiceAotSettings> {
  const op = "managedServiceAotSettingsResolve"
  const name = managedServiceAotName(options.aotProgramFile)
  const env = options.env
  const entryCandidates = [env[`BUN_AOT_ENTRY_${name}`], env.BUN_AOT_ENTRY]
  const entry = entryCandidates.find((value) => value !== undefined && value.trim() !== "")?.trim()
  const resolvedEntry = entry ?? managedServiceAotDefaultEntry
  const entryIsSafe =
    entryPattern.test(resolvedEntry) &&
    !isAbsolute(resolvedEntry) &&
    !resolvedEntry.startsWith("-") &&
    !resolvedEntry.split("/").includes("..")
  if (!entryIsSafe) {
    return createResultErrorCode(
      op,
      `AOT entry ${resolvedEntry} must be a relative path inside the project`,
      "request.invalid",
    )
  }
  const argsValue = env[`BUN_AOT_COMPILE_ARGS_${name}`] ?? env.BUN_AOT_COMPILE_ARGS ?? ""
  const argsR = managedServiceAotArgsSplit(argsValue)
  if (!argsR.success) return argsR
  return createResult({ entry: resolvedEntry, compileArgs: argsR.data })
}
