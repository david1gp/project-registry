import { createResult, createResultErrorCode, type Result } from "#result"

/** Decide only from a complete, validated project and member listing. */
export function projectOwnerClaimDecision(input: {
  orgId: string
  expectedOrgId: string
  creationDate: string
  now: number
  maxAgeMinutes: number
  ownerIds: readonly string[]
  subjectId: string
}): Result<"grant" | "already-owner"> {
  const op = "projectOwnerClaimDecision"
  if (input.orgId !== input.expectedOrgId)
    return createResultErrorCode(op, "Project is not in the caller's organization", "owner-claim.wrong-organization")
  const created = Date.parse(input.creationDate)
  if (!Number.isFinite(created) || created > input.now || input.now - created > input.maxAgeMinutes * 60_000) {
    return createResultErrorCode(op, "Project is not recent enough to claim", "owner-claim.project-too-old")
  }
  if (input.ownerIds.some((id) => id !== input.subjectId))
    return createResultErrorCode(op, "Project already has another owner", "owner-claim.owner-exists")
  if (input.ownerIds.includes(input.subjectId)) return createResult("already-owner")
  return createResult("grant")
}
