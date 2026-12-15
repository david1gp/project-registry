import type { CloudflareDnsRecord } from "../cloudflare/CloudflareDnsRecord.js"
import { projectDomainNormalize } from "../project/projectDomainNormalize.js"
import type { ProjectKey } from "../project/projectKey.js"
import type { ZoneAuditClassifyInput } from "./ZoneAuditClassifyInput.js"
import type { ZoneAuditFinding } from "./zoneAuditFindingSchema.js"
import { zoneGuardAddressIsPublic } from "./zoneGuardAddressIsPublic.js"
import { zoneGuardHostnameInZone } from "./zoneGuardHostnameInZone.js"
import { zoneGuardProjectHostnames } from "./zoneGuardProjectHostnames.js"

const addressTypes = new Set(["A", "AAAA", "CNAME"])
const apexNonAddressTypes = new Set(["TXT", "MX", "CAA", "NS", "SRV"])

function contentNormalize(content: string): string {
  return projectDomainNormalize(content)
}

function cnameIsR2(content: string): boolean {
  const target = contentNormalize(content)
  return target === "r2.dev" || target.endsWith(".r2.dev")
}

function cnameIsTunnel(content: string): boolean {
  const target = contentNormalize(content)
  return target === "cfargotunnel.com" || target.endsWith(".cfargotunnel.com")
}

function recordFinding(
  record: CloudflareDnsRecord,
  classification: ZoneAuditFinding["classification"],
  reason: string,
  project?: ProjectKey,
): ZoneAuditFinding {
  return {
    source: "cloudflare",
    classification,
    hostname: record.name,
    reason,
    record: {
      id: record.id,
      type: record.type.toUpperCase(),
      content: record.content,
      ttl: record.ttl,
      proxied: record.proxied,
    },
    ...(project === undefined ? {} : { project }),
  }
}

function recordClassify(
  record: CloudflareDnsRecord,
  input: ZoneAuditClassifyInput,
  zone: string,
  tracked: ReadonlySet<string>,
  privateRows: ReadonlyMap<string, ProjectKey>,
  publicRows: ReadonlyMap<string, ProjectKey>,
): ZoneAuditFinding {
  const name = projectDomainNormalize(record.name)
  const type = record.type.toUpperCase()
  if (input.reportOnlyHostnames.includes(name))
    return recordFinding(record, "report-only", "configured report-only host")
  if (input.allowedHostnames.includes(name)) return recordFinding(record, "allowed", "configured allow-list entry")
  if (type === "CNAME" && cnameIsR2(record.content)) return recordFinding(record, "allowed", "R2 bucket custom domain")
  if (type === "CNAME") {
    const target = contentNormalize(record.content)
    const trackedRecord = input.trackedRecords?.find(
      (entry) =>
        entry.id === record.id &&
        projectDomainNormalize(entry.zoneName) === zone &&
        entry.type.toUpperCase() === "CNAME" &&
        projectDomainNormalize(entry.name) === name &&
        contentNormalize(entry.content) === target,
    )
    const project = input.projects.find(
      (candidate) =>
        trackedRecord?.projectKeys.some((key) => key.owner === candidate.owner && key.name === candidate.name) &&
        candidate.pagesDomains?.some(
          (domain) => projectDomainNormalize(domain.hostname) === name && `${domain.pagesProject}.pages.dev` === target,
        ),
    )
    if (project !== undefined)
      return recordFinding(record, "allowed", "tracked registry-managed Pages CNAME", {
        owner: project.owner,
        name: project.name,
      })
  }
  if (!addressTypes.has(type)) {
    if (name === zone && apexNonAddressTypes.has(type))
      return recordFinding(record, "allowed", "apex non-address record")
    if (type === "TXT" && name.split(".")[0]!.startsWith("_"))
      return recordFinding(record, "allowed", "service-label TXT record (ACME/DMARC/DKIM)")
    return recordFinding(record, "violation", "non-address record outside the zone apex")
  }
  if (type === "CNAME" && cnameIsTunnel(record.content))
    return recordFinding(record, "violation", "Cloudflare tunnel CNAME")
  if (record.proxied) return recordFinding(record, "violation", "proxied record")
  const publicAddress = type !== "CNAME" && zoneGuardAddressIsPublic(record.content)
  const privateRow = privateRows.get(name)
  if (privateRow !== undefined) {
    if (publicAddress) return recordFinding(record, "violation", "private row points to a public address", privateRow)
    if (type !== "CNAME" && tracked.has(record.id))
      return recordFinding(record, "registry-private", "tracked record for a private row", privateRow)
    return recordFinding(record, "violation", "untracked record for a private row", privateRow)
  }
  const publicRow = publicRows.get(name)
  if (publicRow !== undefined) return recordFinding(record, "violation", "record for a public registry row", publicRow)
  if (publicAddress) return recordFinding(record, "violation", "untracked record pointing to a public address")
  return recordFinding(record, "violation", `untracked ${type} record`)
}

/**
 * Classify a guarded zone: every Cloudflare record, every registry row that still serves a zone host
 * publicly, and every zone host matcher of the live public Caddy. Pure; ordering follows the input.
 */
export function zoneAuditClassify(input: ZoneAuditClassifyInput): ZoneAuditFinding[] {
  const zone = projectDomainNormalize(input.zone)
  const tracked = new Set(input.trackedRecordIds)
  const privateRows = new Map<string, ProjectKey>()
  const publicRows = new Map<string, ProjectKey>()
  const findings: ZoneAuditFinding[] = []
  for (const project of input.projects) {
    const key = { owner: project.owner, name: project.name }
    const hostnames = zoneGuardProjectHostnames(project, zone)
    for (const hostname of hostnames.privateHostnames) if (!privateRows.has(hostname)) privateRows.set(hostname, key)
    for (const hostname of hostnames.publicHostnames) {
      if (!publicRows.has(hostname)) publicRows.set(hostname, key)
      findings.push({
        source: "registry",
        classification: "violation",
        hostname,
        reason: "registry row serves the zone host publicly",
        project: key,
      })
    }
  }
  const recordFindings = input.records
    .filter((record) => zoneGuardHostnameInZone(record.name, zone))
    .map((record) => recordClassify(record, input, zone, tracked, privateRows, publicRows))
  const caddyFindings = [...new Set(input.caddyPublicHostnames.map(projectDomainNormalize))]
    .filter((hostname) => zoneGuardHostnameInZone(hostname, zone))
    .sort()
    .map(
      (hostname): ZoneAuditFinding => ({
        source: "caddy",
        classification: "violation",
        hostname,
        reason: "public Caddy serves the zone host",
        ...(publicRows.has(hostname) ? { project: publicRows.get(hostname)! } : {}),
      }),
    )
  return [...recordFindings, ...findings, ...caddyFindings]
}
