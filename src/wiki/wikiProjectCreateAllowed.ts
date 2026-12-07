import type { ProjectCanonical } from "../project/projectCanonicalSchema.js"
import type { WikiCreateRootsByOwner } from "./WikiCreateRootsByOwner.js"

function wikiRootNormalize(root: string): string {
  return root.length > 1 ? root.replace(/\/+$/, "") : root
}

export function wikiProjectCreateAllowed(
  project: Pick<ProjectCanonical, "owner" | "labels">,
  createRootsByOwner: WikiCreateRootsByOwner | undefined,
): boolean {
  const roots = createRootsByOwner?.[project.owner]
  if (roots === undefined) return true
  const sourcePath = project.labels.sourcePath
  if (sourcePath === undefined) return false
  return roots.some((root) => {
    const normalized = wikiRootNormalize(root)
    return sourcePath === normalized || sourcePath.startsWith(`${normalized}/`)
  })
}
