import * as a from "valibot"

const nonBlankTextSchema = a.pipe(a.string(), a.regex(/\S/))

const devLeaseStateSchema = a.picklist(["starting", "active", "stopping"])

// Localhost-only (no hostname/DNS): new records carry no hostname. The
// object strips unknown keys, so stored records from before the cutover that
// still contain `hostname` parse and the field is ignored.
export const devLeaseRecordSchema = a.object({
  projectKey: a.strictObject({
    owner: nonBlankTextSchema,
    name: nonBlankTextSchema,
  }),
  serviceId: a.optional(a.pipe(a.string(), a.regex(/^[a-z0-9][a-z0-9-]*$/))),
  user: nonBlankTextSchema,
  directory: a.optional(nonBlankTextSchema),
  instance: a.optional(a.pipe(a.string(), a.regex(/^(main|wt[0-9a-f]{8})$/))),
  port: a.pipe(a.number(), a.integer(), a.minValue(1), a.maxValue(65535)),
  unit: nonBlankTextSchema,
  state: devLeaseStateSchema,
  startingDeadline: a.optional(a.pipe(a.number(), a.integer(), a.minValue(0))),
  ttlMs: a.pipe(a.number(), a.integer(), a.minValue(1)),
  lastSeenAt: a.pipe(a.number(), a.integer(), a.minValue(0)),
  createdAt: a.pipe(a.number(), a.integer(), a.minValue(0)),
})

export type DevLeaseRecord = a.InferOutput<typeof devLeaseRecordSchema>
