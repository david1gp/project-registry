import * as a from "valibot"
import { projectPagesDomainSchema } from "./projectPagesDomainSchema.js"

export const projectPagesDomainsSchema = a.pipe(
  a.array(projectPagesDomainSchema),
  a.check(
    (domains) => new Set(domains.map((domain) => domain.hostname)).size === domains.length,
    "Pages hostnames must be unique",
  ),
)

export type ProjectPagesDomains = a.InferOutput<typeof projectPagesDomainsSchema>
