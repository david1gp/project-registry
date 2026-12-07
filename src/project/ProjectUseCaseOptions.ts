import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ProjectPortRange } from "./projectPortNext.js"

export type ProjectUseCaseOptions = {
  repository: ProjectRepository
  access: ProjectAccess
  portRange?: ProjectPortRange
  defaultUserDomains?: Readonly<Record<string, string>>
  /** Operator-listed exact private hostnames (privateDns.grandfatheredHostnames) that a create may claim outside the zone policy, e.g. a pre-policy bare apex. */
  privateDnsGrandfatheredHostnames?: readonly string[]
}
