import { projectPrivateOnlyDomainIs } from "./projectPrivateOnlyDomainIs.js"

function routeHolderVisibilityApply(holder: unknown): unknown {
  if (!holder || typeof holder !== "object" || Array.isArray(holder)) return holder
  const holderRecord = holder as Record<string, unknown>
  const caddy = holderRecord.caddy
  if (!caddy || typeof caddy !== "object" || Array.isArray(caddy)) return holder
  const caddyRecord = caddy as Record<string, unknown>
  if (caddyRecord.networkVisibility !== undefined || !Array.isArray(caddyRecord.domains)) return holder
  if (!caddyRecord.domains.some((domain) => projectPrivateOnlyDomainIs(domain))) return holder
  return { ...holderRecord, caddy: { ...caddyRecord, networkVisibility: "private" } }
}

/**
 * Default every route that serves a private-only domain (see
 * `projectPrivateOnlyDomainIs`) to `private` when its visibility is unset,
 * whatever the owner. Explicit visibility is left alone here; the route
 * validator rejects an explicit `public` for these domains.
 */
export function projectPrivateOnlyVisibilityApply<T>(input: T): T {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input
  const record = input as Record<string, unknown>
  if (Array.isArray(record.services)) {
    return { ...record, services: record.services.map((service) => routeHolderVisibilityApply(service)) } as T
  }
  return routeHolderVisibilityApply(record) as T
}
