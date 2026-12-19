// Cloudflare Pages `_redirects` / `_headers` rules of a `kind: static` root,
// parsed by caddyPagesRedirectsParse / caddyPagesHeadersParse and rendered
// into Caddy routes by caddyPagesRoutes.

export type CaddyPagesRedirectStatus = 200 | 301 | 302 | 303 | 307 | 308

export type CaddyPagesRedirect = {
  /** Path pattern: literal path, optional single `*` splat and `:name` placeholders. */
  from: string
  /** Target path or absolute http(s) URL; may reference `:splat` and the `:name` placeholders of `from`. */
  to: string
  /** 200 = rewrite (serve `to` under the requested URL), 3xx = redirect. */
  status: CaddyPagesRedirectStatus
}

export type CaddyPagesHeaderRule = {
  /** Path pattern, same syntax as a redirect `from`. */
  pattern: string
  /** `Name: value` lines in file order; values may reference the pattern's placeholders. */
  set: Array<[string, string]>
  /** `! Name` lines: header names removed from the response. */
  detach: string[]
}

export type CaddyPagesRules = {
  redirects: CaddyPagesRedirect[]
  headers: CaddyPagesHeaderRule[]
}

export type CaddyPagesParseWarning = {
  line: number
  reason: string
}
