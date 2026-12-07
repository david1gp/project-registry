import { type SharedRootsPolicyEntry, sharedRootsPolicy } from "./sharedRootsPolicy.js"

/**
 * Resolves the shared root (and its Linux group) that contains `path`, for projects
 * stored under registry owner `shared`. Only strict descendants match: the root
 * itself and look-alike siblings such as `/projects-other` do not.
 * Callers validate the path first; dot and empty segments are rejected here too.
 */
export function sharedOwnerRootResolve(
  path: string,
  roots: readonly SharedRootsPolicyEntry[] = sharedRootsPolicy,
): SharedRootsPolicyEntry | undefined {
  for (const entry of roots) {
    if (!entry.sharedOwner || !path.startsWith(`${entry.root}/`)) continue
    const segments = path.slice(entry.root.length + 1).split("/")
    if (segments.some((segment) => !segment || segment === "." || segment === "..")) return undefined
    return entry
  }
  return undefined
}
