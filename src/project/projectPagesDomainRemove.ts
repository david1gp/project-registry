import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import type { Project } from "./Project.js"
import type { ProjectMutationOptions } from "./ProjectMutationOptions.js"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import type { ProjectKey } from "./projectKey.js"
import { projectPagesDomainsReplace } from "./projectPagesDomainsReplace.js"

const op = "projectPagesDomainRemove"

/** Remove one managed Pages domain from the project's desired state; the DNS queue then deletes its managed CNAME. */
export async function projectPagesDomainRemove(
  options: ProjectUseCaseOptions,
  key: ProjectKey,
  hostname: string,
  mutationOptions: ProjectMutationOptions,
  afterPersistence?: (previous: Project, project: Project) => void,
): PromiseResult<ProjectRepositoryMutation> {
  return projectPagesDomainsReplace(
    op,
    options,
    key,
    mutationOptions,
    (current) => {
      const existing = current.pagesDomains ?? []
      if (!existing.some((domain) => domain.hostname === hostname)) {
        return createResultErrorCode(op, `Pages domain ${hostname} not found`, "projects.not-found")
      }
      return createResult(existing.filter((domain) => domain.hostname !== hostname))
    },
    afterPersistence,
  )
}
