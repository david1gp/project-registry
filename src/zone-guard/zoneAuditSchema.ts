import * as a from "valibot"
import { zoneAuditFindingSchema } from "./zoneAuditFindingSchema.js"
import { zoneAuditFixSchema } from "./zoneAuditFixSchema.js"

/** Result of `zone audit`; with `fix`, the findings are re-read after the corrections. */
export const zoneAuditSchema = a.object({
  zone: a.string(),
  fix: a.boolean(),
  /** Violations that remain (after `--fix`, the ones it could not correct). */
  violations: a.array(zoneAuditFindingSchema),
  fixed: a.array(zoneAuditFixSchema),
  reportOnly: a.array(zoneAuditFindingSchema),
  allowed: a.array(zoneAuditFindingSchema),
  registryPrivate: a.array(zoneAuditFindingSchema),
  /** Corrections that failed; their violations stay in `violations`. */
  errors: a.array(a.string()),
})

export type ZoneAudit = a.InferOutput<typeof zoneAuditSchema>
