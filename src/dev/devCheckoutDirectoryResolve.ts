import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import { promisify } from "node:util"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"

const exec = promisify(execFile)

/** Resolve a requested checkout, rejecting checkouts belonging to other repositories. */
export async function devCheckoutDirectoryResolve(options: {
  directory?: string
  mainDirectory: string
  uid: number
}): PromiseResult<string> {
  const op = "devCheckoutDirectoryResolve"
  if (options.directory === undefined) return createResult(options.mainDirectory)
  if (!isAbsolute(options.directory) || options.directory.includes("\0")) {
    return createResultErrorCode(op, "dev directory must be an absolute path", "request.invalid")
  }
  const execOptions = process.getuid?.() === 0 ? { uid: options.uid } : {}
  let top: string
  try {
    const result = await exec("git", ["-C", options.directory, "rev-parse", "--show-toplevel"], execOptions)
    top = await realpath(result.stdout.trim())
  } catch {
    return createResult(options.mainDirectory)
  }
  try {
    const common = await exec("git", ["-C", top, "rev-parse", "--git-common-dir"], execOptions)
    const actual = await realpath(resolve(top, common.stdout.trim()))
    const expected = await realpath(resolve(options.mainDirectory, ".git"))
    if (actual !== expected) {
      return createResultErrorCode(
        op,
        `dev checkout ${top} is not part of repository ${options.mainDirectory}`,
        "dev.forbidden",
      )
    }
    return createResult(top)
  } catch {
    return createResultErrorCode(
      op,
      `cannot validate dev checkout ${top} against repository ${options.mainDirectory}`,
      "dev.forbidden",
    )
  }
}
