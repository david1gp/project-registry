import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** Resolve the package root without relying on Bun's virtual AOT filesystem. */
export function projectRegistryRuntimeRootResolve(
  moduleUrl: string,
  appRoot = process.env.APP_ROOT,
  cwd = process.cwd(),
): string {
  if (appRoot) return resolve(appRoot)
  const modulePath = fileURLToPath(moduleUrl)
  if (modulePath.startsWith("/$bunfs/")) return cwd
  return resolve(dirname(modulePath), "..")
}
