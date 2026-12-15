import { createResult, createResultError, createResultErrorCode, type PromiseResult } from "#result"
import type { CaddyApplication } from "../caddy/CaddyApplication.js"
import type { CaddyConfig } from "../caddy/CaddyConfig.js"
import type { CaddyFetch } from "../caddy/CaddyFetch.js"
import { caddyAdminConfigRead } from "../caddy/caddyAdminConfigRead.js"
import { caddyConfigHostnames } from "../caddy/caddyConfigHostnames.js"
import type { CloudflareDnsFetch } from "../cloudflare/CloudflareDnsFetch.js"
import type { CloudflareDnsZoneRecords } from "../cloudflare/CloudflareDnsZoneRecords.js"
import { cloudflareDnsDeleteById } from "../cloudflare/cloudflareDnsDeleteById.js"
import { cloudflareDnsZoneRecordsList } from "../cloudflare/cloudflareDnsZoneRecordsList.js"
import type { Project } from "../project/Project.js"
import { projectDomainNormalize } from "../project/projectDomainNormalize.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ZoneGuardConfig } from "../zone-guard/ZoneGuardConfig.js"
import { zoneAuditClassify } from "../zone-guard/zoneAuditClassify.js"
import type { ZoneAuditFinding } from "../zone-guard/zoneAuditFindingSchema.js"
import type { ZoneAuditFix } from "../zone-guard/zoneAuditFixSchema.js"
import type { ZoneAudit } from "../zone-guard/zoneAuditSchema.js"
import { zoneGuardProjectPrivatize } from "../zone-guard/zoneGuardProjectPrivatize.js"
import type { ProjectRegistryDaemonCloudflareDnsTrackingState } from "./ProjectRegistryDaemonCloudflareDnsTrackingState.js"
import type { ProjectRegistryDaemonZoneGuard } from "./ProjectRegistryDaemonZoneGuard.js"

type ZoneGuardOptions = {
  config: ZoneGuardConfig
  repository: Pick<ProjectRepository, "read" | "transact">
  trackingRead: () => PromiseResult<ProjectRegistryDaemonCloudflareDnsTrackingState>
  /** Resolve the Cloudflare token for a hostname (zone-aware credential choice). */
  tokenResolve: (owner: string, hostname: string) => PromiseResult<string | undefined>
  /** Admin URL of the public Caddy whose live config must not serve guarded zones. */
  publicCaddyAdminUrl: string
  caddyFetch?: CaddyFetch
  caddyApplication: Pick<CaddyApplication, "projectChange" | "regenerate">
  projectEditAfterPersistence: (previous: Project, project: Project) => void
  timeoutMs: number
  cloudflareFetch?: CloudflareDnsFetch
  logger?: (message: string) => void
}

type ZoneState = {
  zoneRecords: CloudflareDnsZoneRecords
  projects: Project[]
  findings: ZoneAuditFinding[]
}

function fieldEscape(value: string): string {
  return value.replace(/[\s=]+/g, "_")
}

function auditCreate(zone: string, fix: boolean, findings: ZoneAuditFinding[]): ZoneAudit {
  return {
    zone,
    fix,
    violations: findings.filter((finding) => finding.classification === "violation"),
    fixed: [],
    reportOnly: findings.filter((finding) => finding.classification === "report-only"),
    allowed: findings.filter((finding) => finding.classification === "allowed"),
    registryPrivate: findings.filter((finding) => finding.classification === "registry-private"),
    errors: [],
  }
}

function caddyLiveHostnames(config: unknown): string[] {
  if (!config || typeof config !== "object") return []
  const apps = (config as { apps?: unknown }).apps
  if (!apps || typeof apps !== "object") return []
  const http = (apps as { http?: unknown }).http
  if (!http || typeof http !== "object") return []
  const servers = (http as { servers?: unknown }).servers
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return []
  return caddyConfigHostnames(config as CaddyConfig)
}

/**
 * Tailscale-only zone guard: migrates public registry rows in guarded zones to private and audits/fixes
 * a guarded zone across Cloudflare DNS, all owners' registry rows, and the live public Caddy. Audits run
 * one at a time so two `--fix` runs never race on the same records.
 */
export function projectRegistryDaemonZoneGuardCreate(options: ZoneGuardOptions): ProjectRegistryDaemonZoneGuard {
  const logger = options.logger ?? ((message: string) => console.info(message))
  let queue: Promise<unknown> = Promise.resolve()

  function log(message: string): void {
    try {
      logger(message)
    } catch {
      // Logging must not affect the guard.
    }
  }

  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }

  async function migrate(actor: string): PromiseResult<ZoneAuditFix[]> {
    const op = "projectRegistryDaemonZoneGuardMigrate"
    const snapshotR = await options.repository.read()
    if (!snapshotR.success) {
      log(`zone guard migration outcome=failure reason=${fieldEscape(snapshotR.errorMessage)}`)
      return snapshotR
    }
    const changes: { previous: Project; project: Project; hostnames: string[] }[] = []
    for (const project of snapshotR.data.projects) {
      const privatized = zoneGuardProjectPrivatize(project, options.config.zones)
      if (privatized !== undefined) changes.push({ previous: project, ...privatized })
    }
    if (changes.length === 0) return createResult([])
    const transactionR = await options.repository.transact({
      actor,
      expectedRevision: snapshotR.data.revision,
      writes: changes.map((change) => change.project),
      removals: [],
    })
    if (!transactionR.success) {
      log(`zone guard migration outcome=failure reason=${fieldEscape(transactionR.errorMessage)}`)
      return createResultError(op, `zone guard migration failed: ${transactionR.errorMessage}`)
    }
    const fixes: ZoneAuditFix[] = []
    for (const change of changes) {
      const project = { owner: change.project.owner, name: change.project.name }
      log(
        `zone guard migration outcome=privatized owner=${fieldEscape(project.owner)} ` +
          `project=${fieldEscape(project.name)} hostnames=${change.hostnames.join(",")} actor=${fieldEscape(actor)}`,
      )
      try {
        options.projectEditAfterPersistence(change.previous, change.project)
      } catch {
        // Post-persistence integrations must not fail the migration.
      }
      fixes.push({ action: "registry-row-privatized", hostnames: change.hostnames, project })
    }
    return createResult(fixes)
  }

  async function zoneStateRead(zone: string, username: string): PromiseResult<ZoneState> {
    const op = "projectRegistryDaemonZoneGuardRead"
    const tokenR = await options.tokenResolve(username, zone)
    if (!tokenR.success) return tokenR
    if (tokenR.data === undefined) return createResultError(op, `no Cloudflare credential can read zone ${zone}`)
    const recordsR = await cloudflareDnsZoneRecordsList({
      token: tokenR.data,
      zone,
      timeoutMs: options.timeoutMs,
      ...(options.cloudflareFetch === undefined ? {} : { fetch: options.cloudflareFetch }),
    })
    if (!recordsR.success) return recordsR
    const snapshotR = await options.repository.read()
    if (!snapshotR.success) return snapshotR
    const trackingR = await options.trackingRead()
    if (!trackingR.success) return trackingR
    const caddyR = await caddyAdminConfigRead({
      adminUrl: options.publicCaddyAdminUrl,
      fetch: options.caddyFetch,
      timeoutMs: options.timeoutMs,
    })
    if (!caddyR.success) return createResultError(op, `public Caddy live config is unreadable: ${caddyR.errorMessage}`)
    const zoneId = recordsR.data.zone.id
    const findings = zoneAuditClassify({
      zone,
      records: recordsR.data.records,
      trackedRecordIds: trackingR.data.records.filter((record) => record.zoneId === zoneId).map((record) => record.id),
      trackedRecords: trackingR.data.records.filter((record) => record.zoneId === zoneId),
      projects: snapshotR.data.projects,
      caddyPublicHostnames: caddyLiveHostnames(caddyR.data),
      allowedHostnames: options.config.allowedHostnames,
      reportOnlyHostnames: options.config.reportOnlyHostnames,
    })
    return createResult({ zoneRecords: recordsR.data, projects: snapshotR.data.projects, findings })
  }

  async function violationsFix(
    zone: string,
    username: string,
    state: ZoneState,
  ): Promise<{ fixed: ZoneAuditFix[]; errors: string[] }> {
    const fixed: ZoneAuditFix[] = []
    const errors: string[] = []
    const violations = state.findings.filter((finding) => finding.classification === "violation")

    if (violations.some((finding) => finding.source === "registry")) {
      const migrationR = await migrate(`${username}:zone-audit`)
      if (migrationR.success) fixed.push(...migrationR.data)
      if (!migrationR.success) errors.push(migrationR.errorMessage)
    }

    const tokenR = await options.tokenResolve(username, zone)
    const token = tokenR.success ? tokenR.data : undefined
    for (const finding of violations) {
      if (finding.source !== "cloudflare" || finding.record === undefined) continue
      if (token === undefined) {
        errors.push(`no Cloudflare credential can delete ${finding.hostname}`)
        continue
      }
      const record = finding.record
      const deleteR = await cloudflareDnsDeleteById({
        token,
        record: {
          zoneId: state.zoneRecords.zone.id,
          zoneName: state.zoneRecords.zone.name,
          id: record.id,
          name: finding.hostname,
          type: record.type,
          content: record.content,
          ttl: record.ttl,
          proxied: record.proxied,
          projectKeys: [],
        },
        timeoutMs: options.timeoutMs,
        ...(options.cloudflareFetch === undefined ? {} : { fetch: options.cloudflareFetch }),
      })
      if (!deleteR.success) {
        log(
          `zone guard fix outcome=failure zone=${zone} hostname=${finding.hostname} record=${record.id} ` +
            `reason=${fieldEscape(deleteR.errorMessage)}`,
        )
        errors.push(`delete ${record.type} ${finding.hostname}: ${deleteR.errorMessage}`)
        continue
      }
      log(
        `zone guard fix outcome=${deleteR.data.action} zone=${zone} hostname=${finding.hostname} type=${record.type} ` +
          `record=${record.id} reason=${fieldEscape(finding.reason)} actor=${fieldEscape(username)}`,
      )
      fixed.push({
        action: "cloudflare-record-deleted",
        hostnames: [finding.hostname],
        recordId: record.id,
        ...(finding.project === undefined ? {} : { project: finding.project }),
      })
    }

    const caddyHostnames = violations.filter((finding) => finding.source === "caddy").map((finding) => finding.hostname)
    const rowsChanged = fixed.some((fix) => fix.action === "registry-row-privatized")
    if (caddyHostnames.length > 0 || rowsChanged) {
      const caddyR =
        caddyHostnames.length > 0
          ? await options.caddyApplication.regenerate({ allowRouteDrop: false })
          : await options.caddyApplication.projectChange()
      if (!caddyR.success) errors.push(`Caddy regeneration: ${caddyR.errorMessage}`)
      if (caddyR.success && caddyHostnames.length > 0) {
        log(`zone guard fix outcome=caddy-regenerated zone=${zone} hostnames=${caddyHostnames.join(",")}`)
        fixed.push({ action: "caddy-regenerated", hostnames: caddyHostnames })
      }
    }
    return { fixed, errors }
  }

  async function auditRun(input: { zone: string; fix: boolean; username: string }): PromiseResult<ZoneAudit> {
    const op = "projectRegistryDaemonZoneGuardAudit"
    if (!options.config.operators.includes(input.username)) {
      return createResultErrorCode(op, "zone audit requires a configured zone guard operator", "zones.forbidden")
    }
    const zone = projectDomainNormalize(input.zone)
    if (!options.config.zones.some((guarded) => guarded === zone)) {
      return createResultErrorCode(op, `zone ${zone} is not a guarded zone`, "zones.not-guarded")
    }
    const stateR = await zoneStateRead(zone, input.username)
    if (!stateR.success) return createResultErrorCode(op, stateR.errorMessage, "zones.unavailable")
    if (!input.fix) return createResult(auditCreate(zone, false, stateR.data.findings))
    if (!stateR.data.findings.some((finding) => finding.classification === "violation")) {
      return createResult(auditCreate(zone, true, stateR.data.findings))
    }

    const { fixed, errors } = await violationsFix(zone, input.username, stateR.data)
    const afterR = await zoneStateRead(zone, input.username)
    if (!afterR.success) return createResultErrorCode(op, afterR.errorMessage, "zones.unavailable")
    return createResult({ ...auditCreate(zone, true, afterR.data.findings), fixed, errors })
  }

  return {
    migrate: (actor) => serialized(() => migrate(actor)),
    audit: (input) => serialized(() => auditRun(input)),
  }
}
