import { createResultErrorCode, type PromiseResult, type Result } from "#result"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import type { Project } from "./Project.js"
import type { ProjectMutationOptions } from "./ProjectMutationOptions.js"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import type { ProjectCanonical } from "./projectCanonicalSchema.js"
import type { ProjectKey } from "./projectKey.js"
import { projectKeyEqual } from "./projectKeyEqual.js"
import { projectMigrate } from "./projectMigrate.js"
import { projectMutationExpectedRevision } from "./projectMutationExpectedRevision.js"
import { projectOwnerWriteAuthorize } from "./projectOwnerWriteAuthorize.js"
import type { ProjectPagesDomains } from "./projectPagesDomainsSchema.js"

/**
 * Persist a new managed Pages domain list for one project.
 *
 * Authorization is the project metadata write check that `projectEdit` uses, so a caller may change Pages domains
 * exactly when it may already modify the project (including shared-owner rules). `derive` receives the current
 * canonical project plus every project and returns the complete next list.
 */
export async function projectPagesDomainsReplace(
  op: string,
  options: ProjectUseCaseOptions,
  key: ProjectKey,
  mutationOptions: ProjectMutationOptions,
  derive: (current: ProjectCanonical, projects: readonly Project[]) => Result<ProjectPagesDomains>,
  afterPersistence?: (previous: Project, project: Project) => void,
): PromiseResult<ProjectRepositoryMutation> {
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

  const expectedRevisionR = projectMutationExpectedRevision(mutationOptions, snapshotR.data.revision, op)
  if (!expectedRevisionR.success) return expectedRevisionR

  const pagesDomainsR = derive(canonicalR.data, snapshotR.data.projects)
  if (!pagesDomainsR.success) return pagesDomainsR

  const { pagesDomains: _previous, ...withoutPagesDomains } = canonicalR.data
  const project: ProjectCanonical = {
    ...withoutPagesDomains,
    ...(pagesDomainsR.data.length === 0 ? {} : { pagesDomains: pagesDomainsR.data }),
  }
  const mutationR = await options.repository.edit(key, project, {
    actor: actorR.data.username,
    expectedRevision: expectedRevisionR.data,
  })
  if (!mutationR.success) return mutationR
  if (mutationR.data.changed) {
    try {
      afterPersistence?.(existing, project)
    } catch {
      // Background integrations must not turn a successful persistence into a failed edit.
    }
  }
  return mutationR
}
