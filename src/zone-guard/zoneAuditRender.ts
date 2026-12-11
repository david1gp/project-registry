import type { ZoneAuditFinding } from "./zoneAuditFindingSchema.js"
import type { ZoneAudit } from "./zoneAuditSchema.js"

function findingTarget(finding: ZoneAuditFinding): string {
  if (finding.record !== undefined) {
    return `${finding.record.type} ${finding.record.content}${finding.record.proxied ? " (proxied)" : ""}`
  }
  if (finding.project !== undefined) return `${finding.project.owner}/${finding.project.name}`
  return "-"
}

function table(rows: readonly string[][]): string {
  const widths = rows[0]!.map((_cell, column) => Math.max(...rows.map((row) => row[column]!.length)))
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n")
}

/** Human table for `zone audit`: one line per finding, then fixes, errors and a summary. */
export function zoneAuditRender(audit: ZoneAudit): string {
  const findings = [...audit.violations, ...audit.reportOnly, ...audit.allowed, ...audit.registryPrivate]
  const lines: string[] = []
  if (findings.length === 0) lines.push(`zone ${audit.zone}: no records or hosts found`)
  if (findings.length > 0) {
    lines.push(
      table([
        ["CLASSIFICATION", "SOURCE", "HOSTNAME", "TARGET", "REASON"],
        ...findings.map((finding) => [
          finding.classification,
          finding.source,
          finding.hostname,
          findingTarget(finding),
          finding.reason,
        ]),
      ]),
    )
  }
  for (const fix of audit.fixed) {
    const project = fix.project === undefined ? "" : ` (${fix.project.owner}/${fix.project.name})`
    lines.push(`fixed: ${fix.action} ${fix.hostnames.join(",")}${project}`)
  }
  for (const error of audit.errors) lines.push(`fix error: ${error}`)
  lines.push(
    `zone ${audit.zone}: ${audit.violations.length} violation(s)${audit.fix ? " remaining" : ""}, ` +
      `${audit.fixed.length} fixed, ${audit.reportOnly.length} report-only, ${audit.allowed.length} allowed, ` +
      `${audit.registryPrivate.length} registry-private`,
  )
  return `${lines.join("\n")}\n`
}
