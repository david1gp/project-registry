import type { Project } from "../project/Project.js"
import { projectDomainNormalize } from "../project/projectDomainNormalize.js"
import { zoneGuardHostnameInZone } from "./zoneGuardHostnameInZone.js"

type CaddyHolder = { caddy?: unknown }

function caddyPrivatize(
  holder: CaddyHolder,
  zones: readonly string[],
  hostnames: Set<string>,
): CaddyHolder | undefined {
  const caddy = holder.caddy
  if (!caddy || typeof caddy !== "object" || Array.isArray(caddy)) return undefined
  const caddyRecord = caddy as Record<string, unknown>
  if (caddyRecord.networkVisibility === "private" || !Array.isArray(caddyRecord.domains)) return undefined
  const zoneHostnames = caddyRecord.domains
    .filter((domain): domain is string => typeof domain === "string")
    .map(projectDomainNormalize)
    .filter((hostname) => zones.some((zone) => zoneGuardHostnameInZone(hostname, zone)))
  if (zoneHostnames.length === 0) return undefined
  for (const hostname of zoneHostnames) hostnames.add(hostname)
  return { ...holder, caddy: { ...caddyRecord, networkVisibility: "private" } }
}

/**
 * Migrate a registry row so no route serving a guarded-zone host stays public: every route (enabled or
 * disabled) with a zone domain and a `public` or unset visibility becomes `private`. Returns `undefined`
 * when the row is already compliant, which makes the migration idempotent.
 */
export function zoneGuardProjectPrivatize(
  project: Project,
  zones: readonly string[],
): { project: Project; hostnames: string[] } | undefined {
  const hostnames = new Set<string>()
  let changed = false
  let next: Project = project
  if (Array.isArray(project.services)) {
    const services = (project.services as readonly unknown[]).map((service) => {
      if (!service || typeof service !== "object" || Array.isArray(service)) return service
      const privatized = caddyPrivatize(service as CaddyHolder, zones, hostnames)
      if (privatized === undefined) return service
      changed = true
      return privatized
    })
    if (changed) next = { ...next, services } as Project
  }
  const topLevel = caddyPrivatize(next as CaddyHolder, zones, hostnames)
  if (topLevel !== undefined) {
    changed = true
    next = topLevel as Project
  }
  if (!changed) return undefined
  return { project: next, hostnames: [...hostnames].sort() }
}
