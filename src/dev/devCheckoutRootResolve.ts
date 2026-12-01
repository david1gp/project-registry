import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import { promisify } from "node:util"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevRoot } from "./DevRoot.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import { devRootDirectoryResolve, type DevRootDirectory } from "./devRootDirectoryResolve.js"

const exec = promisify(execFile)

export async function devCheckoutRootResolve(options: {
  roots: readonly DevRoot[]
  user: string
  project: string
  uid: number
  directory?: string
  rootPath?: string
  filesystem?: DevProjectFilesystem
}): PromiseResult<DevRootDirectory & { checkout: string }> {
  const op = "devCheckoutRootResolve"
  if (options.directory !== undefined) {
    if (!isAbsolute(options.directory) || options.directory.includes("\0"))
      return createResultErrorCode(op, "dev directory must be an absolute path", "request.invalid")
    const execOptions = process.getuid?.() === 0 ? { uid: options.uid } : {}
    let top: string | undefined
    try {
      top = await realpath(
        (await exec("git", ["-C", options.directory, "rev-parse", "--show-toplevel"], execOptions)).stdout.trim(),
      )
    } catch {
      /* outside git: use root selection */
    }
    if (top !== undefined) {
      let common: string
      try {
        common = await realpath(
          resolve(top, (await exec("git", ["-C", top, "rev-parse", "--git-common-dir"], execOptions)).stdout.trim()),
        )
      } catch {
        return createResultErrorCode(op, `cannot validate dev checkout ${top}`, "dev.forbidden")
      }
      for (const root of options.roots) {
        let expected: string
        try {
          expected = await realpath(resolve(root.path, options.project, ".git"))
        } catch {
          continue
        }
        if (common !== expected) continue
        if (root.users !== undefined && !root.users.includes(options.user))
          return createResultErrorCode(op, `dev root ${root.path} is not allowed for ${options.user}`, "dev.forbidden")
        const main = await devRootDirectoryResolve({ ...options, rootPath: root.path })
        if (!main.success) return main
        return createResult({ ...main.data, checkout: top })
      }
      return createResultErrorCode(
        op,
        `dev checkout ${top} is not part of project ${options.project} in an allowed dev root`,
        "dev.forbidden",
      )
    }
  }
  const main = await devRootDirectoryResolve(options)
  if (!main.success) return main
  return createResult({ ...main.data, checkout: main.data.directory })
}
