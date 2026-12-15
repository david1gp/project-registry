import { createResult, createResultErrorCode, type PromiseResult, type Result } from "#result"
import type { Project } from "./Project.js"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import type { ProjectKey } from "./projectKey.js"
import { projectKeyEqual } from "./projectKeyEqual.js"
import { projectMigrate } from "./projectMigrate.js"
import { projectOwnerWriteAuthorize } from "./projectOwnerWriteAuthorize.js"
import type { ProjectPagesDomain } from "./projectPagesDomainSchema.js"

/**
 * Queue explicit adoption of an existing Cloudflare CNAME that already matches a desired Pages domain.
 *
 * Nothing is persisted: adoption only tells the DNS queue to take ownership of the matching record on its next
 * reconcile. Conflicts surface in the DNS queue status, never as an overwrite.
 */
export async function projectPagesDomainAdopt(
  options: ProjectUseCaseOptions,
  key: ProjectKey,
  hostname: string,
  adopt: ((project: Project, hostname: string) => Result<void>) | undefined,
): PromiseResult<{ key: ProjectKey; domain: ProjectPagesDomain; queued: true }> {
  const op = "projectPagesDomainAdopt"
  const actorR = await options.access.actorResolve()
  if (!actorR.success) return actorR

  const authorizationR = await projectOwnerWriteAuthorize(options.access, actorR.data, key.owner)
  if (!authorizationR.success) return authorizationR

  const snapshotR = await options.repository.read()
  if (!snapshotR.success) return snapshotR
  const existing = snapshotR.data.projects.find((project) => projectKeyEqual(project, key))
  if (existing === undefined) return createResultErrorCode(op, "project not found", "projects.not-found")
  const canonicalR = projectMigrate(existing)
  if (!canonicalR.success) return canonicalR

  const domain = canonicalR.data.pagesDomains?.find((entry) => entry.hostname === hostname)
  if (domain === undefined) return createResultErrorCode(op, `Pages domain ${hostname} not found`, "projects.not-found")
  if (adopt === undefined) {
    return createResultErrorCode(op, "Pages DNS adoption is unavailable", "projects.disabled")
  }
  const adoptR = adopt(canonicalR.data, hostname)
  if (!adoptR.success) return createResultErrorCode(op, adoptR.errorMessage, "projects.disabled")
  return createResult({ key: { owner: key.owner, name: key.name }, domain, queued: true })
}
