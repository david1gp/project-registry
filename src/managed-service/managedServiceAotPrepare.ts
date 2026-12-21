import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { DevProjectFilesystem } from "../dev/DevProjectFilesystem.js"
import { devProjectDirectoryResolve } from "../dev/devProjectDirectoryResolve.js"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"
import type { ManagedServiceAotRunAs } from "./ManagedServiceAotRunAs.js"
import type { ManagedServiceEntry } from "./ManagedServiceEntry.js"
import { managedServiceAotCompile } from "./managedServiceAotCompile.js"
import { managedServiceAotEnvParse } from "./managedServiceAotEnvParse.js"
import { managedServiceAotScriptParse } from "./managedServiceAotScriptParse.js"
import { managedServiceAotSettingsResolve } from "./managedServiceAotSettingsResolve.js"

export const managedServiceAotPreviewScript = "preview:start"

export type ManagedServiceAotPrepared = { aot: false } | { aot: true; status: "built" | "skipped"; output: string }

export type ManagedServiceAotPrepareOptions = {
  entry: ManagedServiceEntry
  projectsRoot: string
  projectFilesystem: DevProjectFilesystem
  aotFilesystem: ManagedServiceAotFilesystem
  runner: DevProcessRunner
  runAs?: ManagedServiceAotRunAs
  force: boolean
}

/**
 * Only the preview unit runs `bun run preview:start`; that is the one shape
 * whose script can carry `--aot-program-file`. Scheduled and container
 * services never do.
 */
export function managedServiceAotCandidate(entry: ManagedServiceEntry): boolean {
  const command = entry.managed.command
  if (command === undefined || entry.managed.container !== undefined || entry.managed.schedule !== undefined) {
    return false
  }
  return command.trim().split(/\s+/).join(" ") === `bun run ${managedServiceAotPreviewScript}`
}

/**
 * A service with its own command (e.g. a bash wrapper that does preflight and
 * then `exec bun --aot-program-file <file>`) can declare its AOT program in
 * `.env.preview`: `BUN_AOT_PROGRAM_<SERVICE_ID>=<path>.aot`, relative to the project
 * root (`<SERVICE_ID>`: uppercased, non-alphanumerics as `_`). The compile then runs in the
 * program's directory; `BUN_AOT_ENTRY_<NAME>` is relative to that directory.
 */
export function managedServiceAotProgramEnvKey(serviceId: string): string {
  return `BUN_AOT_PROGRAM_${serviceId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`
}

/** Any service that runs a command and is not a container or scheduled job may declare an AOT program. */
export function managedServiceAotDeclarable(entry: ManagedServiceEntry): boolean {
  return (
    entry.managed.command !== undefined &&
    entry.managed.container === undefined &&
    entry.managed.schedule === undefined &&
    !managedServiceAotCandidate(entry)
  )
}

function underRoot(root: string, candidate: string): boolean {
  const relationship = relative(root, candidate)
  return relationship === "" || (!relationship.startsWith("..") && !isAbsolute(relationship))
}

function scriptBody(manifest: unknown): string | undefined {
  if (typeof manifest !== "object" || manifest === null) return undefined
  const scripts = (manifest as { scripts?: unknown }).scripts
  if (typeof scripts !== "object" || scripts === null) return undefined
  const body = (scripts as Record<string, unknown>)[managedServiceAotPreviewScript]
  return typeof body === "string" ? body : undefined
}

/**
 * Compile the AOT binary of one preview service before it starts or restarts.
 * `{ aot: false }` when the service is not an AOT preview (plain `bun`, or no
 * `preview:start` script), so the caller proceeds unchanged. A failure must
 * stop the caller: the running process keeps serving and nothing restarts.
 */
export async function managedServiceAotPrepare(
  options: ManagedServiceAotPrepareOptions,
): PromiseResult<ManagedServiceAotPrepared> {
  const op = "managedServiceAotPrepare"
  const { entry } = options
  const candidate = managedServiceAotCandidate(entry)
  if (!candidate && !managedServiceAotDeclarable(entry)) return createResult({ aot: false })

  const directoryR = await devProjectDirectoryResolve({
    projectsRoot: options.projectsRoot,
    project: entry.project,
    filesystem: options.projectFilesystem,
  })
  if (!directoryR.success) {
    return candidate
      ? createResultErrorCode(op, directoryR.errorMessage, "services.unavailable")
      : createResult({ aot: false })
  }
  const root = directoryR.data

  let envContent: string | undefined
  try {
    envContent = await options.aotFilesystem.readFile(join(root, ".env.preview"))
  } catch {
    if (!candidate) return createResult({ aot: false })
    return createResultErrorCode(op, `${entry.project}: .env.preview is unreadable`, "services.unavailable")
  }
  const env = managedServiceAotEnvParse(envContent ?? "")

  let scriptBodyText: string
  if (candidate) {
    let manifest: unknown
    try {
      manifest = JSON.parse(await options.projectFilesystem.readFile(join(root, "package.json")))
    } catch {
      return createResultErrorCode(op, `${entry.project}: package.json is unreadable`, "services.unavailable")
    }
    const body = scriptBody(manifest)
    if (body === undefined) return createResult({ aot: false })
    scriptBodyText = body
  } else {
    const declared = env[managedServiceAotProgramEnvKey(entry.serviceId)]?.trim()
    if (declared === undefined || declared === "") return createResult({ aot: false })
    const programDirectory = dirname(declared)
    scriptBodyText = `${programDirectory === "." ? "" : `cd ${programDirectory} && `}bun --aot-program-file ${basename(declared)}`
  }

  const scriptR = managedServiceAotScriptParse(scriptBodyText)
  if (!scriptR.success) return createResultErrorCode(op, `${entry.project}: ${scriptR.errorMessage}`, "request.invalid")
  if (scriptR.data === undefined) return createResult({ aot: false })
  const script = scriptR.data

  let directory = root
  if (script.directory !== undefined) {
    let real: string
    try {
      real = await options.projectFilesystem.realpath(resolve(root, script.directory))
    } catch {
      return createResultErrorCode(
        op,
        `${entry.project}: preview directory ${script.directory} is missing`,
        "services.unavailable",
      )
    }
    if (!underRoot(root, real)) {
      return createResultErrorCode(op, `${entry.project}: preview directory escapes the project`, "request.invalid")
    }
    directory = real
  }

  const settingsR = managedServiceAotSettingsResolve({
    aotProgramFile: script.aotProgramFile,
    env,
  })
  if (!settingsR.success)
    return createResultErrorCode(op, `${entry.project}: ${settingsR.errorMessage}`, "request.invalid")

  const compiledR = await managedServiceAotCompile({
    directory,
    aotProgramFile: script.aotProgramFile,
    entry: settingsR.data.entry,
    compileArgs: settingsR.data.compileArgs,
    force: options.force,
    ...(options.runAs === undefined ? {} : { runAs: options.runAs }),
    runner: options.runner,
    filesystem: options.aotFilesystem,
  })
  if (!compiledR.success)
    return createResultErrorCode(op, `${entry.project}: ${compiledR.errorMessage}`, "services.unavailable")
  return createResult({ aot: true, status: compiledR.data.status, output: compiledR.data.output })
}
