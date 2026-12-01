import { realpath } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { DevRoot } from "./DevRoot.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import { devCheckoutFilesystemResolve } from "./devCheckoutFilesystemResolve.js"
import { devRootDirectoryResolve, type DevRootDirectory } from "./devRootDirectoryResolve.js"

export async function devCheckoutRootResolve(options: {
  roots: readonly DevRoot[]
  user: string
  project: string
  uid: number
  directory?: string
  directoryExplicit?: boolean
  rootPath?: string
  filesystem?: DevProjectFilesystem
}): PromiseResult<DevRootDirectory & { checkout: string }> {
  const op = "devCheckoutRootResolve"
  if (options.directory !== undefined) {
    if (!isAbsolute(options.directory) || options.directory.includes("\0"))
      return createResultErrorCode(op, "dev directory must be an absolute path", "request.invalid")
    let checkout: Awaited<ReturnType<typeof devCheckoutFilesystemResolve>>
    try {
      checkout = await devCheckoutFilesystemResolve(options.directory, options.uid, options.user)
    } catch {
      if (options.directoryExplicit)
        return createResultErrorCode(op, `cannot read or validate dev checkout ${options.directory}`, "dev.forbidden")
      checkout = null
    }
    if (checkout !== null) {
      for (const root of options.roots) {
        if (root.users !== undefined && !root.users.includes(options.user)) continue
        let expected: string
        try {
          expected = await realpath(resolve(root.path, options.project, ".git"))
        } catch {
          continue
        }
        if (checkout.common !== expected) continue
        const main = await devRootDirectoryResolve({ ...options, rootPath: root.path })
        if (!main.success) return main
        return createResult({ ...main.data, checkout: checkout.top })
      }
    }
    if (options.directoryExplicit)
      return createResultErrorCode(
        op,
        `dev checkout ${options.directory} is not part of project ${options.project} in an allowed dev root`,
        "dev.forbidden",
      )
  }
  const main = await devRootDirectoryResolve(options)
  if (!main.success) return main
  if (options.filesystem === undefined) {
    try {
      await devCheckoutFilesystemResolve(main.data.directory, options.uid, options.user)
    } catch {
      return createResultErrorCode(op, `cannot read or validate dev checkout ${main.data.directory}`, "dev.forbidden")
    }
  }
  return createResult({ ...main.data, checkout: main.data.directory })
}
