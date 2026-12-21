const keyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/

function valueParse(raw: string): string {
  const quote = raw[0]
  if ((quote === '"' || quote === "'") && raw.length >= 2 && raw.endsWith(quote)) {
    const inner = raw.slice(1, -1)
    return quote === '"' ? inner.replace(/\\(["\\])/g, "$1") : inner
  }
  // An unquoted value ends at a ` #` comment; no interpolation, no eval.
  const comment = raw.search(/\s#/)
  return (comment === -1 ? raw : raw.slice(0, comment)).trim()
}

/**
 * Parse `.env.preview` content as KEY=value lines. Blank lines and `#`
 * comments are skipped, an optional `export ` prefix is accepted, and quotes
 * are stripped. Nothing is expanded or evaluated. A later key wins.
 */
export function managedServiceAotEnvParse(content: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === "" || line.startsWith("#")) continue
    const assignment = line.startsWith("export ") ? line.slice("export ".length).trimStart() : line
    const equals = assignment.indexOf("=")
    if (equals <= 0) continue
    const key = assignment.slice(0, equals).trim()
    if (!keyPattern.test(key)) continue
    values[key] = valueParse(assignment.slice(equals + 1).trim())
  }
  return values
}
