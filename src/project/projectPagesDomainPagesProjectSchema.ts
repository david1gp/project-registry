import * as a from "valibot"

export const projectPagesDomainPagesProjectSchema = a.pipe(
  a.string(),
  a.regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
)
