import * as a from "valibot"
import { createResult, createResultErrorCode, type PromiseResult, type Result } from "#result"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import type { Project } from "./Project.js"
import type { ProjectMutationOptions } from "./ProjectMutationOptions.js"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import { projectCaddyEntries } from "./projectCaddyEntries.js"
import type { ProjectCanonical } from "./projectCanonicalSchema.js"
import { projectDomainNormalize } from "./projectDomainNormalize.js"
import type { ProjectKey } from "./projectKey.js"
import { projectKeyEqual } from "./projectKeyEqual.js"
import { projectLocalCaddyEntries } from "./projectLocalCaddyEntries.js"
import { projectPagesDomainSchema } from "./projectPagesDomainSchema.js"
import { projectPagesDomainsReplace } from "./projectPagesDomainsReplace.js"
import type { ProjectPagesDomains } from "./projectPagesDomainsSchema.js"

const op = "projectPagesDomainAdd"

function hostnameClaimedByCaddy(projects: readonly Project[], hostname: string, key: ProjectKey): Project | undefined {
  return projects.find((project) =>
    (projectKeyEqual(project, key) ? projectLocalCaddyEntries(project) : projectCaddyEntries(project)).some((entry) =>
      entry.caddy.domains.some((domain) => projectDomainNormalize(domain) === hostname),
    ),
  )
}

function hostnameClaimedByOtherPagesProject(
  projects: readonly Project[],
  hostname: string,
  key: ProjectKey,
): Project | undefined {
  return projects.find(
    (project) =>
      !projectKeyEqual(project, key) && project.pagesDomains?.some((domain) => domain.hostname === hostname) === true,
  )
}

function projectPagesDomainAddDerive(
  key: ProjectKey,
  input: unknown,
  current: ProjectCanonical,
  projects: readonly Project[],
): Result<ProjectPagesDomains> {
  const parsed = a.safeParse(projectPagesDomainSchema, input)
  if (!parsed.success) {
    return createResultErrorCode(
      op,
      `a valid hostname, pagesProject and purpose are required: ${a.summarize(parsed.issues)}`,
      "request.invalid",
    )
  }
  const domain = parsed.output
  const existing = current.pagesDomains ?? []
  const same = existing.find((entry) => entry.hostname === domain.hostname)
  if (same !== undefined) {
    if (same.pagesProject === domain.pagesProject && same.purpose === domain.purpose) return createResult(existing)
    return createResultErrorCode(
      op,
      `Pages domain ${domain.hostname} already exists with a different target or purpose; remove it first`,
      "projects.conflict",
    )
  }
  const caddyClaimant = hostnameClaimedByCaddy(projects, domain.hostname, key)
  if (caddyClaimant !== undefined) {
    return createResultErrorCode(
      op,
      `hostname ${domain.hostname} is already served by project ${caddyClaimant.owner}/${caddyClaimant.name}`,
      "projects.conflict",
    )
  }
  const pagesClaimant = hostnameClaimedByOtherPagesProject(projects, domain.hostname, key)
  if (pagesClaimant !== undefined) {
    return createResultErrorCode(
      op,
      `hostname ${domain.hostname} is already a Pages domain of project ${pagesClaimant.owner}/${pagesClaimant.name}`,
      "projects.conflict",
    )
  }
  return createResult([...existing, domain])
}

/** Add one explicit managed Pages domain to the project's desired state; identical re-adds are no-ops. */
export async function projectPagesDomainAdd(
  options: ProjectUseCaseOptions,
  key: ProjectKey,
  input: unknown,
  mutationOptions: ProjectMutationOptions,
  afterPersistence?: (previous: Project, project: Project) => void,
): PromiseResult<ProjectRepositoryMutation> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return createResultErrorCode(op, "Pages domain input must be an object", "request.invalid")
  }
  const { expectedRevision: _expectedRevision, ...domain } = input as Record<string, unknown>
  return projectPagesDomainsReplace(
    op,
    options,
    key,
    mutationOptions,
    (current, projects) => projectPagesDomainAddDerive(key, domain, current, projects),
    afterPersistence,
  )
}
