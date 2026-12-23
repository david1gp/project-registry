import type { PromiseResult } from "#result"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ProjectPortRange } from "./projectPortNext.js"

export type ProjectUseCaseOptions = {
  repository: ProjectRepository
  access: ProjectAccess
  portRange?: ProjectPortRange
  /**
   * Live TCP listener ports on this machine, read at allocation time. A port in this list is never
   * given to a new or edited service, so a port held by another process cannot be assigned.
   */
  listeningPorts?: () => PromiseResult<readonly number[]>
  defaultUserDomains?: Readonly<Record<string, string>>
  /** Operator-listed exact private hostnames (privateDns.grandfatheredHostnames) that a create may claim outside the zone policy, e.g. a pre-policy bare apex. */
  privateDnsGrandfatheredHostnames?: readonly string[]
}
