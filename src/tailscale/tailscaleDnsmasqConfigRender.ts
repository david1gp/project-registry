import { isIP } from "node:net"
import { createResult, createResultError, type Result } from "#result"
import type { TailscaleDnsmasqStaticRecord } from "./TailscaleDnsmasqStaticRecord.js"
import { tailscaleAddressIsTailnet } from "./tailscaleAddressIsTailnet.js"
import { tailscaleHostnameNormalize } from "./tailscaleHostnameNormalize.js"

export type TailscaleDnsmasqConfigRenderInput = {
  nodeAddress: string
  hostnames: readonly string[]
  upstreamResolvers: readonly string[]
  listenLoopback?: boolean
  publicPassthroughs?: readonly string[]
  /**
   * Zones whose every subdomain answers A=nodeAddress (so covered private
   * hostnames need no per-host record). Rendered as `address=/*.<zone>/<node>`:
   * the apex and exact public passthroughs (more-specific `server=/host/`)
   * still go upstream.
   */
  wildcardZones?: readonly string[]
  /**
   * Exact hostnames served by other tailnet machines, answered with their
   * tailnet address instead of the node address. Registry hostnames win on
   * collision.
   */
  staticRecords?: readonly TailscaleDnsmasqStaticRecord[]
}

/**
 * Render the private dnsmasq split-horizon config: per-host answers for the
 * approved private hostnames only, AAAA returns NODATA (host-record + local),
 * everything else forwards upstream. Only exact-host `host-record=` and
 * `local=/host/` lines are ever emitted; whole-zone overrides are impossible
 * by construction (wildcards and malformed names are rejected), unless
 * `wildcardZones` explicitly opts a zone's subdomains into the node address.
 *
 * NOTE (DNS-01): private-Caddy `tls { dns ... }` challenge blocks must use
 * explicit public resolvers, never this listener: ACME propagation self-checks
 * answered from split-horizon records diverge from public resolvers.
 */
export function tailscaleDnsmasqConfigRender(input: unknown): Result<string> {
  const op = "tailscaleDnsmasqConfigRender"
  if (typeof input !== "object" || input === null) {
    return createResultError(op, "dnsmasq config input is required")
  }
  const candidate = input as Partial<TailscaleDnsmasqConfigRenderInput>
  if (typeof candidate.nodeAddress !== "string" || isIP(candidate.nodeAddress) !== 4) {
    return createResultError(op, "dnsmasq node address must be an IPv4 address")
  }
  if (!Array.isArray(candidate.hostnames)) {
    return createResultError(op, "dnsmasq hostnames are invalid")
  }
  if (!Array.isArray(candidate.upstreamResolvers) || candidate.upstreamResolvers.length === 0) {
    return createResultError(op, "dnsmasq requires at least one upstream resolver")
  }
  for (const resolver of candidate.upstreamResolvers) {
    if (typeof resolver !== "string" || isIP(resolver) !== 4) {
      return createResultError(op, "dnsmasq upstream resolvers must be IPv4 addresses")
    }
  }
  if (candidate.listenLoopback !== undefined && typeof candidate.listenLoopback !== "boolean") {
    return createResultError(op, "dnsmasq listenLoopback must be a boolean")
  }
  if (candidate.publicPassthroughs !== undefined && !Array.isArray(candidate.publicPassthroughs)) {
    return createResultError(op, "dnsmasq public passthroughs are invalid")
  }
  if (candidate.wildcardZones !== undefined && !Array.isArray(candidate.wildcardZones)) {
    return createResultError(op, "dnsmasq wildcard zones are invalid")
  }
  const wildcardZones: string[] = []
  for (const zone of candidate.wildcardZones ?? []) {
    const normalized = tailscaleHostnameNormalize(zone)
    if (normalized === undefined) {
      return createResultError(op, `dnsmasq wildcard zone ${JSON.stringify(zone)} is not an exact FQDN`)
    }
    if (!wildcardZones.includes(normalized)) wildcardZones.push(normalized)
  }
  wildcardZones.sort()
  const hostnames: string[] = []
  const seen = new Set<string>()
  for (const hostname of candidate.hostnames) {
    const normalized = tailscaleHostnameNormalize(hostname)
    if (normalized === undefined) {
      return createResultError(op, `dnsmasq hostname ${JSON.stringify(hostname)} is not an exact FQDN`)
    }
    if (seen.has(normalized)) continue
    seen.add(normalized)
    hostnames.push(normalized)
  }
  hostnames.sort()
  if (candidate.staticRecords !== undefined && !Array.isArray(candidate.staticRecords)) {
    return createResultError(op, "dnsmasq static records are invalid")
  }
  const staticRecords = new Map<string, string>()
  for (const record of candidate.staticRecords ?? []) {
    const normalized = tailscaleHostnameNormalize(record?.hostname)
    if (normalized === undefined) {
      return createResultError(op, `dnsmasq static record ${JSON.stringify(record?.hostname)} is not an exact FQDN`)
    }
    if (!tailscaleAddressIsTailnet(record.address)) {
      return createResultError(op, `dnsmasq static record ${normalized} must point at a tailnet IPv4 address`)
    }
    const existing = staticRecords.get(normalized)
    if (existing !== undefined && existing !== record.address) {
      return createResultError(op, `dnsmasq static record ${normalized} has conflicting addresses`)
    }
    if (!seen.has(normalized)) staticRecords.set(normalized, record.address)
  }
  const staticHostnames = [...staticRecords.keys()].sort()
  const passthroughs: string[] = []
  const passthroughSeen = new Set<string>()
  for (const passthrough of candidate.publicPassthroughs ?? []) {
    const normalized = tailscaleHostnameNormalize(passthrough)
    if (normalized === undefined) {
      return createResultError(op, `dnsmasq passthrough ${JSON.stringify(passthrough)} is not an exact FQDN`)
    }
    if (seen.has(normalized) || staticRecords.has(normalized) || passthroughSeen.has(normalized)) continue
    passthroughSeen.add(normalized)
    passthroughs.push(normalized)
  }
  passthroughs.sort()
  const listenAddresses =
    candidate.listenLoopback === false ? candidate.nodeAddress : `${candidate.nodeAddress},127.0.0.1`
  const lines = [
    "# Generated by project-registry private DNS (split-horizon dnsmasq). Do not hand-edit.",
    "# Private A answers for the approved private hostnames only; AAAA returns NODATA (host-record + local).",
    "# Public passthroughs stay public: most-specific server=/name/upstream forwards",
    "# keep those exact names on upstream resolvers.",
    "# Everything else forwards upstream; never widen hostnames to whole zones.",
    "# NOTE (DNS-01): Caddy tls dns challenges must use explicit public resolvers, never this listener.",
    "port=53",
    "interface=tailscale0",
    "bind-interfaces",
    `listen-address=${listenAddresses}`,
    "no-resolv",
    "bogus-priv",
    "domain-needed",
    ...candidate.upstreamResolvers.map((resolver) => `server=${resolver}`),
    ...passthroughs.flatMap((passthrough) =>
      (candidate.upstreamResolvers as readonly string[]).map((resolver) => `server=/${passthrough}/${resolver}`),
    ),
    ...hostnames.flatMap((hostname) => [`host-record=${hostname},${candidate.nodeAddress}`, `local=/${hostname}/`]),
    ...staticHostnames.flatMap((hostname) => [
      `host-record=${hostname},${staticRecords.get(hostname)}`,
      `local=/${hostname}/`,
    ]),
    // `*.` matches subdomains only (dnsmasq >= 2.86): the zone apex keeps its
    // public answers (MX/TXT/A) via upstream.
    ...wildcardZones.map((zone) => `address=/*.${zone}/${candidate.nodeAddress}`),
  ]
  return createResult(`${lines.join("\n")}\n`)
}
