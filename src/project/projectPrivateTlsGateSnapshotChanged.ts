import type { ProjectPrivateTlsGateSnapshot } from "./projectPrivateTlsGate.js"

function listsEqual(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  if (leftSet.size !== rightSet.size) return false
  for (const entry of leftSet) {
    if (!rightSet.has(entry)) return false
  }
  return true
}

/**
 * Whether a newly published gate snapshot can change what the private Caddy serves: any difference in
 * enrolled, wildcard-covered or proven names changes the rendered TLS automation or the withheld routes.
 * Order and duplicates are irrelevant; an unchanged drain must not trigger a regenerate.
 */
export function projectPrivateTlsGateSnapshotChanged(
  previous: ProjectPrivateTlsGateSnapshot,
  next: ProjectPrivateTlsGateSnapshot,
): boolean {
  return (
    !listsEqual(previous.enrolled, next.enrolled) ||
    !listsEqual(previous.wildcardCovered, next.wildcardCovered) ||
    !listsEqual(previous.proven, next.proven)
  )
}
