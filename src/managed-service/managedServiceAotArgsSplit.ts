import { createResult, createResultErrorCode, type Result } from "#result"

/**
 * Split an env value such as `BUN_AOT_COMPILE_ARGS` into argv. Whitespace
 * separates arguments; single or double quotes group them. There is no
 * expansion and no shell: the result is passed to `bun` as an argv array.
 */
export function managedServiceAotArgsSplit(value: string): Result<string[]> {
  const op = "managedServiceAotArgsSplit"
  const args: string[] = []
  let current = ""
  let started = false
  let quote: '"' | "'" | undefined
  for (const char of value) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) args.push(current)
      current = ""
      started = false
      continue
    }
    current += char
    started = true
  }
  if (quote !== undefined)
    return createResultErrorCode(op, "unterminated quote in BUN_AOT_COMPILE_ARGS", "request.invalid")
  if (started) args.push(current)
  return createResult(args)
}
