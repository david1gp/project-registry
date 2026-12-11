import type { PromiseResult } from "#result"
import type { ZoneAuditFix } from "../zone-guard/zoneAuditFixSchema.js"
import type { ZoneAudit } from "../zone-guard/zoneAuditSchema.js"

export type ProjectRegistryDaemonZoneGuard = {
  /** Persist every registry row serving a guarded-zone host publicly as private (idempotent, logged). */
  migrate(actor: string): PromiseResult<ZoneAuditFix[]>
  /** Classify a guarded zone for an operator; with `fix`, correct violations and re-audit. */
  audit(options: { zone: string; fix: boolean; username: string }): PromiseResult<ZoneAudit>
}
