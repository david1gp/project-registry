import * as a from "valibot"
import { projectPagesDomainHostnameSchema } from "./projectPagesDomainHostnameSchema.js"
import { projectPagesDomainPagesProjectSchema } from "./projectPagesDomainPagesProjectSchema.js"

export const projectPagesDomainSchema = a.strictObject({
  hostname: projectPagesDomainHostnameSchema,
  pagesProject: projectPagesDomainPagesProjectSchema,
  purpose: a.picklist(["primary", "www-redirect"]),
})

export type ProjectPagesDomain = a.InferOutput<typeof projectPagesDomainSchema>
