import { createHash } from "node:crypto"
import { createResult, createResultError, type PromiseResult, type Result } from "#result"
import type { CloudflareDnsFetch } from "../cloudflare/CloudflareDnsFetch.js"
import { cloudflareZonesList } from "../cloudflare/cloudflareZonesList.js"

const defaultZonesTtlMs = 10 * 60_000
const defaultFailureRetryMs = 30_000

type ZoneEntry = {
  tokenHash: string
  zones: ReadonlySet<string>
  expiresAt: number
}

function tokenHashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

function fieldEscape(value: string): string {
  return value.replace(/[\s=]+/g, "_")
}

function hostnameNormalize(value: string): string {
  const lower = value.trim().toLowerCase()
  return lower.endsWith(".") ? lower.slice(0, -1) : lower
}

function zoneContains(zone: string, hostname: string): boolean {
  return hostname === zone || hostname.endsWith(`.${zone}`)
}

/**
 * Resolve the Cloudflare credential for one hostname by the zones each credential can see.
 *
 * Every candidate credential lists its zones through `GET /zones` (cached, refreshed after a TTL or when the
 * token changes). The credential owning the longest zone suffix of the hostname wins; when two credentials
 * claim the same zone the project owner's own (alias-resolved) credential wins, then credential name order.
 * When no credential claims the zone, or a listing fails, the owner's own credential is returned, which keeps
 * the previous per-owner behaviour. Token values are never logged.
 */
export function projectRegistryDaemonCloudflareZoneCredentialsCreate(options: {
  /** Unaliased per-credential token lookup (credential file name without `.env`). */
  tokenResolve: (credential: string) => PromiseResult<string | undefined>
  aliases: Readonly<Record<string, string>>
  /** Owner or credential names whose zones may serve other owners' hostnames. */
  candidates: readonly string[]
  timeoutMs: number
  fetch?: CloudflareDnsFetch
  logger?: (message: string) => void
  clock?: () => number
  zonesTtlMs?: number
  failureRetryMs?: number
}): Result<{ tokenResolve(owner: string, hostname: string): PromiseResult<string | undefined> }> {
  const op = "projectRegistryDaemonCloudflareZoneCredentialsCreate"
  if (typeof options !== "object" || options === null)
    return createResultError(op, "zone credentials options are required")
  if (typeof options.tokenResolve !== "function") return createResultError(op, "zone credentials resolver is required")
  if (!Array.isArray(options.candidates)) return createResultError(op, "zone credentials candidates are invalid")
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1) {
    return createResultError(op, "zone credentials timeout is invalid")
  }

  const aliasOf = (owner: string): string => (Object.hasOwn(options.aliases, owner) ? options.aliases[owner]! : owner)
  const names = [...new Set(options.candidates.map(aliasOf))].sort()
  const clock = options.clock ?? Date.now
  const zonesTtlMs = options.zonesTtlMs ?? defaultZonesTtlMs
  const failureRetryMs = options.failureRetryMs ?? defaultFailureRetryMs
  const logger = options.logger ?? ((message: string) => console.info(message))
  const entries = new Map<string, ZoneEntry>()
  const inflight = new Map<string, Promise<ReadonlySet<string>>>()

  function log(message: string): void {
    try {
      logger(message)
    } catch {
      // Logging must not affect DNS work.
    }
  }

  async function zonesFor(credential: string, token: string): Promise<ReadonlySet<string>> {
    const tokenHash = tokenHashOf(token)
    const now = clock()
    const current = entries.get(credential)
    if (current !== undefined && current.tokenHash === tokenHash && current.expiresAt > now) return current.zones
    const pending = inflight.get(`${credential}\u0000${tokenHash}`)
    if (pending !== undefined) return pending
    const request = (async (): Promise<ReadonlySet<string>> => {
      let listR: Awaited<ReturnType<typeof cloudflareZonesList>>
      try {
        listR = await cloudflareZonesList({
          token,
          timeoutMs: options.timeoutMs,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        })
      } catch {
        listR = createResultError(op, "Cloudflare zone list request failed")
      }
      if (listR.success) {
        const zones = new Set(listR.data)
        entries.set(credential, { tokenHash, zones, expiresAt: clock() + zonesTtlMs })
        return zones
      }
      // Keep serving the last zone set for the same token while Cloudflare is unreachable; otherwise the
      // credential claims nothing until the retry delay passes.
      const stale = current !== undefined && current.tokenHash === tokenHash ? current.zones : new Set<string>()
      entries.set(credential, { tokenHash, zones: stale, expiresAt: clock() + failureRetryMs })
      log(
        `cloudflare zone credentials outcome=failure credential=${fieldEscape(credential)} ` +
          `reason=${fieldEscape(listR.errorMessage)} zones=${stale.size}`,
      )
      return stale
    })().finally(() => inflight.delete(`${credential}\u0000${tokenHash}`))
    inflight.set(`${credential}\u0000${tokenHash}`, request)
    return request
  }

  async function tokenResolve(owner: string, hostname: string): PromiseResult<string | undefined> {
    const ownerCredential = aliasOf(owner)
    const normalized = hostnameNormalize(hostname)
    const ownerTokenR = await options.tokenResolve(ownerCredential)
    // Candidates in tie-break order: the owner's own credential first, then the rest by name. Credentials
    // sharing one token count once.
    const available: { credential: string; token: string }[] = []
    for (const credential of [ownerCredential, ...names.filter((name) => name !== ownerCredential)]) {
      const tokenR = credential === ownerCredential ? ownerTokenR : await options.tokenResolve(credential)
      if (!tokenR.success || tokenR.data === undefined) continue
      if (available.some((entry) => entry.token === tokenR.data)) continue
      available.push({ credential, token: tokenR.data })
    }
    // Without a second credential there is nothing to choose between: skip zone discovery entirely.
    if (available.length < 2) return ownerTokenR
    const zoneSets = await Promise.all(available.map((entry) => zonesFor(entry.credential, entry.token)))
    let best: { token: string; zoneLength: number } | undefined
    for (const [index, zones] of zoneSets.entries()) {
      for (const zone of zones) {
        if (!zoneContains(zone, normalized)) continue
        // Strictly longer wins; equal length keeps the earlier candidate.
        if (best === undefined || zone.length > best.zoneLength) {
          best = { token: available[index]!.token, zoneLength: zone.length }
        }
      }
    }
    return best === undefined ? ownerTokenR : createResult(best.token)
  }

  return createResult({ tokenResolve })
}
