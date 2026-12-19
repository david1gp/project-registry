import type { CaddyPagesHeaderRule, CaddyPagesRedirect, CaddyPagesRules } from "./CaddyPagesRules.js"
import { caddyPagesPatternCompile } from "./caddyPagesPatternCompile.js"
import { caddyPagesRewrittenVar } from "./caddyPagesRewrittenVar.js"

// Var set by a 200 rewrite: later `_redirects` rules must not match the
// rewritten path (Pages evaluates the list once, first match wins). A Caddy
// `terminal` route cannot be used: inside a subroute it ends the whole
// handler chain, so the rewritten request would never reach file_server.
const rewrittenVar = caddyPagesRewrittenVar
// "?<query>" when the request has a query string, else unset (empty).
const queryVar = "pages_query"

// File text reaches Caddy as placeholder-expanded strings: escape braces so a
// rule can never read `{env.*}` or `{file.*}`; then map the pattern's `:name`
// / `:splat` references to the matcher's capture groups.
function templateRender(text: string, names: readonly string[], matcherName: string): string {
  return text
    .replace(/[{}]/g, "\\$&")
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (token, name: string) =>
      names.includes(name) ? `{http.regexp.${matcherName}.${name}}` : token,
    )
}

function redirectRoute(redirect: CaddyPagesRedirect, index: number): Record<string, unknown> | undefined {
  const pattern = caddyPagesPatternCompile(redirect.from)
  if (pattern === undefined) return undefined
  const matcherName = `pages_r${index}`
  const match = [
    {
      not: [{ vars: { [rewrittenVar]: ["1"] } }],
      path_regexp: { name: matcherName, pattern: pattern.regex },
    },
  ]
  const target = templateRender(redirect.to, pattern.names, matcherName)
  if (redirect.status === 200) {
    return {
      match,
      handle: [
        { handler: "vars", [rewrittenVar]: "1" },
        { handler: "rewrite", uri: target },
      ],
    }
  }
  // Like Pages, keep the request query unless the target sets its own query or fragment.
  const location = /[?#]/.test(redirect.to) ? target : `${target}{http.vars.${queryVar}}`
  return {
    match,
    handle: [{ handler: "static_response", status_code: redirect.status, headers: { Location: [location] } }],
  }
}

function headerRoute(rule: CaddyPagesHeaderRule, index: number): Record<string, unknown> | undefined {
  const pattern = caddyPagesPatternCompile(rule.pattern)
  if (pattern === undefined) return undefined
  const matcherName = `pages_h${index}`
  const handle: Record<string, unknown>[] = []
  if (rule.set.length > 0) {
    const add: Record<string, string[]> = {}
    for (const [name, value] of rule.set) {
      add[name] = [...(add[name] ?? []), templateRender(value, pattern.names, matcherName)]
    }
    // Immediate: applied before file_server and before the require-guarded
    // default Cache-Control handlers, so `_headers` values win over defaults.
    handle.push({ handler: "headers", response: { add } })
  }
  if (rule.detach.length > 0) {
    // Deferred: removes headers file_server (or an earlier rule) sets later.
    handle.push({ handler: "headers", response: { deferred: true, delete: [...rule.detach] } })
  }
  return {
    // The original request path: `_headers` match the URL the client asked for, also after a 200 rewrite.
    match: [{ vars_regexp: { "{http.request.orig_uri.path}": { name: matcherName, pattern: pattern.regex } } }],
    handle,
  }
}

/**
 * Caddy JSON for a static root's `_redirects` and `_headers`:
 * - `redirects`: route(s) placed after the health route: one subroute with the
 *   redirects (3xx → static_response with Location, 200 → rewrite that falls
 *   through to static file handling);
 * - `headers`: a subroute handler inserted right before file_server on the
 *   routes that serve an existing file (not the 404 page, not redirects); all
 *   matching rules apply, in file order.
 */
export function caddyPagesRoutes(rules: CaddyPagesRules | undefined): {
  redirects: Record<string, unknown>[]
  headers: Record<string, unknown> | undefined
} {
  if (rules === undefined) return { redirects: [], headers: undefined }
  const redirects: Record<string, unknown>[] = []
  const redirectRoutes = rules.redirects
    .map(redirectRoute)
    .filter((route): route is Record<string, unknown> => route !== undefined)
  if (redirectRoutes.length > 0) {
    const queryRoute = {
      match: [{ vars_regexp: { "{http.request.uri.query}": { pattern: "." } } }],
      handle: [{ handler: "vars", [queryVar]: "?{http.request.uri.query}" }],
    }
    const needsQuery = rules.redirects.some((redirect) => redirect.status !== 200)
    redirects.push({
      handle: [{ handler: "subroute", routes: [...(needsQuery ? [queryRoute] : []), ...redirectRoutes] }],
    })
  }
  const headerRoutes = rules.headers
    .map(headerRoute)
    .filter((route): route is Record<string, unknown> => route !== undefined)
  return { redirects, headers: headerRoutes.length > 0 ? { handler: "subroute", routes: headerRoutes } : undefined }
}
