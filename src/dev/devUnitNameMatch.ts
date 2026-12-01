import { createResult, type Result } from "#result"

const registryUnitPattern =
  /^dev-[A-Za-z_][A-Za-z0-9_.-]*\$?-[a-z0-9][a-z0-9-]*(--[a-z0-9][a-z0-9-]*)?(\.wt[0-9a-f]{8})?\.service$/

/**
 * Registry-ownership gate for the orphan sweep: matches exactly the names
 * `devUnitName` can generate (`dev-<user>-<project>.service`, optionally
 * `dev-<user>-<project>--<service>.service`). Anything else — mounts like
 * `dev-hugepages.mount`, foreign `dev-*.service` units, garbage — is never
 * touched, so the sweep cannot stop units the registry did not create.
 */
export function devUnitNameMatch(unit: unknown): Result<boolean> {
  if (typeof unit !== "string") return createResult(false)
  try {
    return createResult(registryUnitPattern.test(unit))
  } catch {
    return createResult(false)
  }
}
