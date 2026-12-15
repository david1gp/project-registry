import * as a from "valibot"

const hostnameSchema = a.pipe(
  a.string(),
  a.check(
    (value) =>
      value.length <= 253 &&
      value.split(".").length >= 2 &&
      value
        .split(".")
        .every((label) => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)),
    "hostname must be a lowercase DNS name",
  ),
)
const pagesProjectSchema = a.pipe(a.string(), a.regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/))

export const projectPagesDomainsSchema = a.pipe(
  a.array(
    a.strictObject({
      hostname: hostnameSchema,
      pagesProject: pagesProjectSchema,
      purpose: a.picklist(["primary", "www-redirect"]),
    }),
  ),
  a.check(
    (domains) => new Set(domains.map((domain) => domain.hostname)).size === domains.length,
    "Pages hostnames must be unique",
  ),
)

export type ProjectPagesDomains = a.InferOutput<typeof projectPagesDomainsSchema>
