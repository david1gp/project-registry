// Compiles a Cloudflare Pages path pattern (`_redirects` source or `_headers`
// path) into an anchored RE2 regular expression for Caddy's path_regexp /
// vars_regexp matchers:
// - `*` is the splat (greedy, may be empty), captured as group `splat`; at most one;
// - `:name` matches one path segment (`[^/]+`), captured as group `name`;
// - everything else is literal.
// Returns undefined for patterns that cannot be served safely: not starting
// with `/`, containing a query/fragment, whitespace, control characters,
// braces/backslashes (Caddy placeholder syntax) or duplicate names.

export type CaddyPagesPattern = {
  regex: string
  names: string[]
  dynamic: boolean
}

const placeholderPattern = /^:([A-Za-z_][A-Za-z0-9_]*)/
const regexMeta = /[.*+?^${}()|[\]\\]/g

export function caddyPagesPatternCompile(pattern: string): CaddyPagesPattern | undefined {
  if (!pattern.startsWith("/")) return undefined
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are rejected on purpose
  if (/[\s?#{}\\\u0000-\u001f\u007f]/.test(pattern)) return undefined
  const names: string[] = []
  let regex = "^"
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]!
    if (char === "*") {
      if (names.includes("splat")) return undefined
      names.push("splat")
      regex += "(?P<splat>.*)"
      index += 1
      continue
    }
    if (char === ":") {
      const match = placeholderPattern.exec(pattern.slice(index))
      if (match !== null) {
        const name = match[1]!
        if (name === "splat" || names.includes(name)) return undefined
        names.push(name)
        regex += `(?P<${name}>[^/]+)`
        index += match[0].length
        continue
      }
    }
    regex += char.replace(regexMeta, "\\$&")
    index += 1
  }
  return { regex: `${regex}$`, names, dynamic: names.length > 0 }
}
