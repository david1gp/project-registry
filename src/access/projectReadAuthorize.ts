import { createResult, createResultErrorCode, type Result } from "#result"
import type { Actor } from "./Actor.js"
import { projectAuthorize } from "./projectAuthorize.js"
import type { Role } from "./Role.js"

const actorRoles: readonly Role[] = ["own", "admin", "superadmin"]

// Read-only access. `reader-all` may read any owner's projects but never passes
// a write check: writers use projectAuthorize, which rejects `reader-all` as an
// unknown owner role.
export function projectReadAuthorize(
  actor: Actor,
  owner: string,
  ownerRole: Role | "shared-member" | "reader-all" | "writer-all" | undefined,
): Result<void> {
  const op = "projectReadAuthorize"
  if (ownerRole !== "reader-all" && ownerRole !== "writer-all") return projectAuthorize(actor, owner, ownerRole)
  if (
    typeof actor !== "object" ||
    actor === null ||
    typeof actor.username !== "string" ||
    actor.username.length === 0 ||
    !(actor.subject === null || (typeof actor.subject === "string" && actor.subject.length > 0)) ||
    !actorRoles.includes(actor.role as Role) ||
    typeof owner !== "string" ||
    owner.length === 0
  ) {
    return createResultErrorCode(op, "actor is not authorized for project owner", "projects.forbidden")
  }
  return createResult(undefined)
}
