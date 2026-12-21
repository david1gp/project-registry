import { dirname, join } from "node:path"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"
import type { ManagedServiceAotRunAs } from "./ManagedServiceAotRunAs.js"
import { managedServiceAotIsStale } from "./managedServiceAotIsStale.js"

export type ManagedServiceAotCompileOptions = {
  /** Absolute directory the compile runs in (the `cd` of `preview:start`, else the project root). */
  directory: string
  /** `.aot` path relative to `directory`. */
  aotProgramFile: string
  /** Source entry relative to `directory`. */
  entry: string
  compileArgs: readonly string[]
  force: boolean
  runAs?: ManagedServiceAotRunAs
  runner: DevProcessRunner
  filesystem: ManagedServiceAotFilesystem
}

export type ManagedServiceAotCompileResult = {
  status: "built" | "skipped"
  /** Absolute path of the `.aot` file. */
  output: string
}

type Command = { command: string; args: string[] }

/**
 * Every step is one argv: `sh -c` only runs fixed text with paths passed as
 * positional parameters. With `runAs`, the step runs through `runuser` as the
 * service user, with its PATH, HOME, and umask 0002 (matching the unit).
 */
function asCommand(options: ManagedServiceAotCompileOptions, argv: readonly string[]): Command {
  const shell = ["sh", "-c", 'cd "$1" && umask 0002 && shift && exec "$@"', "sh", options.directory, ...argv]
  if (options.runAs === undefined) return { command: shell[0]!, args: shell.slice(1) }
  const { user, group, homeDirectory, pathValue } = options.runAs
  return {
    command: "runuser",
    args: ["-u", user, "-g", group, "--", "env", `PATH=${pathValue}`, `HOME=${homeDirectory}`, ...shell],
  }
}

function tail(text: string): string {
  return text.trim().split("\n").slice(-5).join("\n")
}

/**
 * Compile `<directory>/<entry>` into `<directory>/<aotProgramFile>` as
 * `bun build --compile --aot --no-compile-runtime <args> <entry> --outfile <tmp>`,
 * rename it over the target, then write the stamp `bun --revision`. Skips
 * when the binary is fresh (see `managedServiceAotIsStale`) unless forced.
 * A failure leaves the previous binary and stamp untouched.
 */
export async function managedServiceAotCompile(
  options: ManagedServiceAotCompileOptions,
): PromiseResult<ManagedServiceAotCompileResult> {
  const op = "managedServiceAotCompile"
  const output = join(options.directory, options.aotProgramFile)
  const stamp = `${output}.bun-revision`
  const temporary = `${output}.tmp`
  const run = async (argv: readonly string[]) => {
    const { command, args } = asCommand(options, argv)
    try {
      return await options.runner(command, args, "")
    } catch {
      return createResultErrorCode(op, `${argv[0]} could not be started`, "services.unavailable")
    }
  }
  const failure = (message: string) => createResultErrorCode(op, message, "services.unavailable")

  const revisionR = await run(["bun", "--revision"])
  if (!revisionR.success) return failure(revisionR.errorMessage)
  if (revisionR.data.exitCode !== 0) return failure(`bun --revision exited ${revisionR.data.exitCode}`)
  const revision = revisionR.data.stdout.trim()
  if (revision === "") return failure("bun --revision printed nothing")

  let entryMtimeMs: number | undefined
  try {
    entryMtimeMs = await options.filesystem.mtimeMs(join(options.directory, options.entry))
  } catch (error) {
    return failure(`AOT entry stat failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (entryMtimeMs === undefined) return failure(`AOT entry ${options.entry} is missing`)

  let outputMtimeMs: number | undefined
  let stampContent: string | undefined
  try {
    outputMtimeMs = await options.filesystem.mtimeMs(output)
    stampContent = (await options.filesystem.readFile(stamp))?.trim()
  } catch (error) {
    return failure(`AOT output check failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const stale = managedServiceAotIsStale({
    ...(outputMtimeMs === undefined ? {} : { outputMtimeMs }),
    ...(stampContent === undefined ? {} : { stamp: stampContent }),
    entryMtimeMs,
    revision,
  })
  if (!options.force && !stale) return createResult({ status: "skipped", output })

  const mkdirR = await run(["mkdir", "-p", dirname(output)])
  if (!mkdirR.success || mkdirR.data.exitCode !== 0) return failure(`could not create ${dirname(output)}`)

  const buildR = await run([
    "bun",
    "build",
    "--compile",
    "--aot",
    "--no-compile-runtime",
    ...options.compileArgs,
    options.entry,
    "--outfile",
    temporary,
  ])
  if (!buildR.success) return failure(buildR.errorMessage)
  if (buildR.data.exitCode !== 0) {
    await run(["rm", "-f", temporary])
    return failure(`bun build failed (exit ${buildR.data.exitCode}): ${tail(buildR.data.stderr)}`)
  }

  const renameR = await run(["mv", "-f", temporary, output])
  if (!renameR.success || renameR.data.exitCode !== 0) {
    await run(["rm", "-f", temporary])
    return failure(`could not replace ${output}`)
  }

  const stampR = await run(["sh", "-c", 'umask 0002 && printf "%s\\n" "$1" > "$2"', "sh", revision, stamp])
  if (!stampR.success || stampR.data.exitCode !== 0) return failure(`could not write ${stamp}`)
  return createResult({ status: "built", output })
}
