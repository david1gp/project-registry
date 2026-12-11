import * as a from "valibot"

const projectKeySchema = a.object({ owner: a.string(), name: a.string() })

/**
 * One classified observation of a guarded zone.
 * - `cloudflare`: a DNS record in the zone;
 * - `registry`: a registry row that serves a zone host on an enabled non-private route;
 * - `caddy`: a host matcher for a zone host in the live public Caddy config.
 */
export const zoneAuditFindingSchema = a.object({
  source: a.picklist(["cloudflare", "registry", "caddy"]),
  classification: a.picklist(["registry-private", "allowed", "report-only", "violation"]),
  hostname: a.string(),
  reason: a.string(),
  record: a.optional(
    a.object({
      id: a.string(),
      type: a.string(),
      content: a.string(),
      ttl: a.number(),
      proxied: a.boolean(),
    }),
  ),
  project: a.optional(projectKeySchema),
})

export type ZoneAuditFinding = a.InferOutput<typeof zoneAuditFindingSchema>
