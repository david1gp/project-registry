import type { CaddyPagesHeaderRule, CaddyPagesParseWarning } from "./CaddyPagesRules.js"
import { caddyPagesPatternCompile } from "./caddyPagesPatternCompile.js"

// Cloudflare Pages limits: 100 header rules, 2,000 characters per line.
const maximumRules = 100
const maximumLineLength = 2_000

// RFC 9110 token.
const headerNamePattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are rejected on purpose
const unsafeValue = /[\\\u0000-\u0008\u000a-\u001f\u007f]/

/**
 * Parses a Cloudflare Pages `_headers` file: an unindented path pattern line,
 * followed by indented `Name: value` lines (added to the response) and
 * `! Name` lines (header removed). `#` comments and blank lines are ignored.
 * Invalid lines are skipped with a warning; an invalid pattern skips its whole
 * block. Rules without headers are dropped.
 */
export function caddyPagesHeadersParse(text: string): {
  headers: CaddyPagesHeaderRule[]
  warnings: CaddyPagesParseWarning[]
} {
  const headers: CaddyPagesHeaderRule[] = []
  const warnings: CaddyPagesParseWarning[] = []
  // undefined: no block yet; null: current block skipped (invalid pattern or over the limit).
  let current: CaddyPagesHeaderRule | null | undefined
  let rules = 0
  const lines = text.split(/\r?\n/)
  for (const [index, raw] of lines.entries()) {
    const line = index + 1
    const trimmed = raw.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    if (raw.length > maximumLineLength) {
      warnings.push({ line, reason: "line longer than 2000 characters" })
      continue
    }
    if (!/^\s/.test(raw)) {
      if (caddyPagesPatternCompile(trimmed) === undefined) {
        warnings.push({ line, reason: "unsupported path pattern" })
        current = null
        continue
      }
      if (rules >= maximumRules) {
        warnings.push({ line, reason: "more than 100 header rules" })
        current = null
        continue
      }
      rules += 1
      current = { pattern: trimmed, set: [], detach: [] }
      headers.push(current)
      continue
    }
    if (current === null) continue
    if (current === undefined) {
      warnings.push({ line, reason: "header line before any path pattern" })
      continue
    }
    if (trimmed.startsWith("!")) {
      const name = trimmed.slice(1).trim()
      if (!headerNamePattern.test(name)) {
        warnings.push({ line, reason: "invalid header name" })
        continue
      }
      current.detach.push(name)
      continue
    }
    const separator = trimmed.indexOf(":")
    if (separator <= 0) {
      warnings.push({ line, reason: "expected `Name: value`" })
      continue
    }
    const name = trimmed.slice(0, separator).trim()
    const value = trimmed.slice(separator + 1).trim()
    if (!headerNamePattern.test(name)) {
      warnings.push({ line, reason: "invalid header name" })
      continue
    }
    if (unsafeValue.test(value)) {
      warnings.push({ line, reason: "invalid header value" })
      continue
    }
    current.set.push([name, value])
  }
  return { headers: headers.filter((rule) => rule.set.length > 0 || rule.detach.length > 0), warnings }
}
