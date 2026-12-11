import * as a from "valibot"

/** One correction applied by `zone audit --fix`. */
export const zoneAuditFixSchema = a.object({
  action: a.picklist(["cloudflare-record-deleted", "registry-row-privatized", "caddy-regenerated"]),
  hostnames: a.array(a.string()),
  recordId: a.optional(a.string()),
  project: a.optional(a.object({ owner: a.string(), name: a.string() })),
})

export type ZoneAuditFix = a.InferOutput<typeof zoneAuditFixSchema>
