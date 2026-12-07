import type { PromiseResult } from "#result"
import type { Actor } from "../access/Actor.js"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import { projectAuthorize } from "../access/projectAuthorize.js"
import { projectReadAuthorize } from "../access/projectReadAuthorize.js"

// Only project metadata writes use this grant; owner administration stays strict.
export async function projectOwnerWriteAuthorize(
  access: ProjectAccess,
  actor: Actor,
  owner: string,
): PromiseResult<void> {
  const ownerRoleR = await access.ownerRoleResolve(owner)
  if (!ownerRoleR.success) return ownerRoleR
  if (ownerRoleR.data === "writer-all") return projectReadAuthorize(actor, owner, ownerRoleR.data)
  return projectAuthorize(actor, owner, ownerRoleR.data)
}
