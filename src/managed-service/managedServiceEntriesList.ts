import type { Project } from "../project/Project.js"
import { projectMigrate } from "../project/projectMigrate.js"
import type { ManagedServiceEntry } from "./ManagedServiceEntry.js"
import { managedServiceUnitName } from "./managedServiceUnitName.js"

export type ManagedServiceEntries = {
  entries: ManagedServiceEntry[]
  /** Unit names claimed by more than one row (same project name, different owners): never rendered. */
  conflicts: string[]
  /** Registry rows participating in a name collision. */
  conflictEntries: ManagedServiceEntry[]
  /** Rows that declare a managed service but cannot run one (external ownership, bad names). */
  invalid: string[]
}

/**
 * Flatten every row service with a `service` definition into reconcile
 * entries. Pure. A service without a Caddy route is a background worker:
 * it runs without a port or domains. Different owners or project/service pairs
 * can generate the same unit name; all conflicting rows are skipped.
 */
export function managedServiceEntriesList(projects: readonly Project[]): ManagedServiceEntries {
  const byUnit = new Map<string, ManagedServiceEntry[]>()
  const invalid: string[] = []
  for (const project of projects) {
    const canonicalR = projectMigrate(project)
    if (!canonicalR.success) continue
    for (const service of canonicalR.data.services) {
      if (service.service === undefined) continue
      const label = `${project.owner}/${project.name}/${service.id}`
      const unit = managedServiceUnitName(project.name, service.id)
      const caddy = service.caddy ?? undefined
      if (unit === undefined || service.ownership === "external") {
        invalid.push(label)
        continue
      }
      const entry: ManagedServiceEntry = {
        owner: project.owner,
        project: project.name,
        serviceId: service.id,
        unit,
        ...(caddy === undefined ? {} : { port: caddy.port }),
        domains: caddy === undefined ? [] : [...caddy.domains],
        managed: service.service,
      }
      byUnit.set(unit, [...(byUnit.get(unit) ?? []), entry])
    }
  }
  const entries: ManagedServiceEntry[] = []
  const conflicts: string[] = []
  const conflictEntries: ManagedServiceEntry[] = []
  for (const [unit, claimed] of byUnit) {
    if (claimed.length === 1) entries.push(claimed[0]!)
    else {
      conflicts.push(unit)
      conflictEntries.push(...claimed)
    }
  }
  entries.sort((left, right) => left.unit.localeCompare(right.unit))
  return { entries, conflicts: conflicts.sort(), conflictEntries, invalid: invalid.sort() }
}
