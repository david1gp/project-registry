import type { CaddyPagesParseWarning, CaddyPagesRedirect, CaddyPagesRedirectStatus } from "./CaddyPagesRules.js"
import { caddyPagesPatternCompile } from "./caddyPagesPatternCompile.js"

// Cloudflare Pages limits: 2,000 static + 100 dynamic rules, 1,000 characters per rule.
const maximumStatic = 2_000
const maximumDynamic = 100
const maximumLineLength = 1_000

const statuses = new Set<number>([200, 301, 302, 303, 307, 308])

// Targets reach Caddy as placeholder-expanded strings; braces are escaped later,
// backslashes and control characters are refused outright.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are rejected on purpose
const unsafeTarget = /[\\\u0000-\u001f\u007f]/

function targetIsValid(to: string, status: CaddyPagesRedirectStatus): boolean {
  if (unsafeTarget.test(to)) return false
  if (to.startsWith("/")) return !to.startsWith("//")
  if (status === 200) return false
  try {
    const url = new URL(to)
    return (url.protocol === "https:" || url.protocol === "http:") && url.host !== ""
  } catch {
    return false
  }
}

/**
 * Parses a Cloudflare Pages `_redirects` file: `from to [status]` per line,
 * `#` comments and blank lines ignored, status 301/302/303/307/308 (default
 * 302) or 200 (rewrite). First match wins, so order is preserved. Invalid
 * lines and lines past the limits are skipped with a warning (line number and
 * reason only; file content never reaches the log).
 */
export function caddyPagesRedirectsParse(text: string): {
  redirects: CaddyPagesRedirect[]
  warnings: CaddyPagesParseWarning[]
} {
  const redirects: CaddyPagesRedirect[] = []
  const warnings: CaddyPagesParseWarning[] = []
  let staticCount = 0
  let dynamicCount = 0
  const lines = text.split(/\r?\n/)
  for (const [index, raw] of lines.entries()) {
    const line = index + 1
    const trimmed = raw.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    if (trimmed.length > maximumLineLength) {
      warnings.push({ line, reason: "rule longer than 1000 characters" })
      continue
    }
    const fields = trimmed.split(/\s+/)
    if (fields.length < 2 || fields.length > 3) {
      warnings.push({ line, reason: "expected `from to [status]`" })
      continue
    }
    const [from, to, statusText] = fields as [string, string, string | undefined]
    const status = statusText === undefined ? 302 : /^\d{3}$/.test(statusText) ? Number(statusText) : Number.NaN
    if (!statuses.has(status)) {
      warnings.push({ line, reason: "unsupported status (allowed: 200, 301, 302, 303, 307, 308)" })
      continue
    }
    const pattern = caddyPagesPatternCompile(from)
    if (pattern === undefined) {
      warnings.push({ line, reason: "unsupported source pattern" })
      continue
    }
    if (!targetIsValid(to, status as CaddyPagesRedirectStatus)) {
      warnings.push({
        line,
        reason: status === 200 ? "rewrite target must be a site path" : "target must be a path or http(s) URL",
      })
      continue
    }
    if (pattern.dynamic) {
      if (dynamicCount >= maximumDynamic) {
        warnings.push({ line, reason: "more than 100 dynamic rules" })
        continue
      }
      dynamicCount += 1
    } else {
      if (staticCount >= maximumStatic) {
        warnings.push({ line, reason: "more than 2000 static rules" })
        continue
      }
      staticCount += 1
    }
    redirects.push({ from, to, status: status as CaddyPagesRedirectStatus })
  }
  return { redirects, warnings }
}
