/**
 * Guards against publishing a config that silently drops most of the live routes (for example an empty
 * generated config after a bad registry read). The guard refuses the load; the daemon keeps the old config.
 *
 * Metric: the number of top-level `routes` entries across every `apps.http.servers` entry of one Caddy instance.
 */

/** A previous config with fewer routes than this is never guarded: small or empty configs apply normally. */
export const caddyRouteDropMinPreviousRoutes = 3

/** Refuse when the new route count is below this fraction of the previous count. */
export const caddyRouteDropMinRetainedRatio = 0.5

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function caddyConfigRouteCount(config: unknown): number {
  const servers = recordValue(recordValue(recordValue(config)?.apps)?.http)?.servers
  const serverMap = recordValue(servers)
  if (serverMap === undefined) return 0
  let count = 0
  for (const server of Object.values(serverMap)) {
    const routes = recordValue(server)?.routes
    if (Array.isArray(routes)) count += routes.length
  }
  return count
}

/** Returns a refusal message when loading `next` routes over `previous` routes is a sharp drop, else undefined. */
export function caddyRouteDropRefusal(previous: number, next: number): string | undefined {
  if (previous < caddyRouteDropMinPreviousRoutes) return undefined
  if (next >= previous * caddyRouteDropMinRetainedRatio) return undefined
  return `Caddy route-drop guard refused: route count fell from ${previous} to ${next}; run "project-registry regenerate --force" to apply anyway`
}
