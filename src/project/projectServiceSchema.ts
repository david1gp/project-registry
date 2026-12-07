import * as a from "valibot"
import { projectCaddySchema } from "./projectCaddySchema.js"
import { projectServiceDevSchema } from "./projectServiceDevSchema.js"
import { projectServiceManagedSchema } from "./projectServiceManagedSchema.js"
import { projectServiceOwnershipSchema } from "./projectServiceOwnershipSchema.js"

const serviceUnitSchema = a.pipe(a.string(), a.regex(/^[A-Za-z0-9_.@:-]+(?:\.service)?$/))
const projectServiceUnitsSchema = a.pipe(
  a.array(serviceUnitSchema),
  a.check((units) => new Set(units).size === units.length, "service units must be deduplicated"),
)
const projectServiceIdSchema = a.pipe(a.string(), a.regex(/^[a-z0-9][a-z0-9-]*$/))

export const projectServiceSchema = a.strictObject({
  id: projectServiceIdSchema,
  displayName: a.optional(a.pipe(a.string(), a.regex(/\S/))),
  order: a.optional(a.pipe(a.number(), a.finite())),
  units: a.optional(projectServiceUnitsSchema, []),
  // systemd manager that owns the legacy units: "system" or a login username.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejects control characters on purpose
  systemdManager: a.optional(a.pipe(a.string(), a.regex(/^[^\s/:\x00-\x1f\x7f]+$/))),
  caddy: a.optional(a.nullable(projectCaddySchema), null),
  ownership: a.optional(projectServiceOwnershipSchema, "registry"),
  dev: a.optional(projectServiceDevSchema),
  service: a.optional(projectServiceManagedSchema),
})

export type ProjectService = a.InferOutput<typeof projectServiceSchema>
