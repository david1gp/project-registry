import { createResult, type PromiseResult } from "#result"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import { projectGetUseCase } from "./projectGetUseCase.js"
import type { ProjectKey } from "./projectKey.js"
import type { ProjectPagesDomains } from "./projectPagesDomainsSchema.js"

/** Read the project's explicit managed Pages domains (read authorization, same as project get). */
export async function projectPagesDomainList(
  options: ProjectUseCaseOptions,
  key: ProjectKey,
): PromiseResult<{ revision: string; pagesDomains: ProjectPagesDomains }> {
  const projectR = await projectGetUseCase(options, key)
  if (!projectR.success) return projectR
  return createResult({ revision: projectR.data.revision, pagesDomains: projectR.data.project.pagesDomains ?? [] })
}
