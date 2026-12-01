import { realpath } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import { devCheckoutFilesystemResolve } from "./devCheckoutFilesystemResolve.js"

/** Resolve a requested checkout, rejecting checkouts belonging to other repositories. */
export async function devCheckoutDirectoryResolve(options: {
  directory?: string
  mainDirectory: string
  uid: number
}): PromiseResult<string> {
  const op = "devCheckoutDirectoryResolve"
  if (options.directory === undefined) return createResult(options.mainDirectory)
  if (!isAbsolute(options.directory) || options.directory.includes("\0"))
    return createResultErrorCode(op, "dev directory must be an absolute path", "request.invalid")
  try {
    const checkout = await devCheckoutFilesystemResolve(options.directory, options.uid, process.env.USER ?? "")
    if (checkout === null) return createResult(options.mainDirectory)
    if (checkout.common === (await realpath(resolve(options.mainDirectory, ".git")))) return createResult(checkout.top)
    return createResultErrorCode(
      op,
      `dev checkout ${checkout.top} is not part of repository ${options.mainDirectory}`,
      "dev.forbidden",
    )
  } catch {
    return createResultErrorCode(
      op,
      `cannot validate dev checkout ${options.directory} against repository ${options.mainDirectory}`,
      "dev.forbidden",
    )
  }
}
