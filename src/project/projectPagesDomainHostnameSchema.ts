import * as a from "valibot"

export const projectPagesDomainHostnameSchema = a.pipe(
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
  a.check((value) => !value.endsWith(".pages.dev"), "hostname must not be a Cloudflare Pages hostname"),
)
