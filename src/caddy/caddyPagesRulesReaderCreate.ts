import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"
import type { CaddyPagesParseWarning, CaddyPagesRules } from "./CaddyPagesRules.js"
import { caddyPagesHeadersParse } from "./caddyPagesHeadersParse.js"
import { caddyPagesRedirectsParse } from "./caddyPagesRedirectsParse.js"

export type CaddyPagesFileRead = (
  path: string,
) => Promise<
  { kind: "missing" } | { kind: "file"; signature: string; text: string } | { kind: "error"; reason: string }
>

type CacheEntry = { signature: string; value: unknown }

// A Pages `_redirects` with 2,100 rules of 1,000 characters is ~2 MiB; real files are a few KiB.
const maximumFileBytes = 2 * 1024 * 1024

/**
 * Reads a control file as the daemon (root): the final component must not be
 * a symlink (O_NOFOLLOW) and must be a regular file below the size cap.
 */
async function fileReadDefault(
  path: string,
): Promise<
  { kind: "missing" } | { kind: "file"; signature: string; text: string } | { kind: "error"; reason: string }
> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) return { kind: "error", reason: "not a regular file" }
    if (stat.size > maximumFileBytes) return { kind: "error", reason: "file larger than 2 MiB" }
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    const text = await handle.readFile({ encoding: "utf8" })
    return { kind: "file", signature, text }
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" }
    if (code === "ELOOP") return { kind: "error", reason: "symlinks are not followed" }
    return { kind: "error", reason: typeof code === "string" ? code : "read failed" }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/**
 * Returns a reader for the Cloudflare Pages `_redirects` and `_headers` files
 * of `kind: static` roots, used on every Caddy generation (project change,
 * `project reload`, and the periodic regeneration). Parsed results are cached
 * per file signature (device, inode, size, mtime, ctime), so unchanged files
 * are not reparsed and their warnings are logged once per change, not on
 * every periodic regeneration.
 */
export function caddyPagesRulesReaderCreate(
  options: { log?: (message: string) => void; fileRead?: CaddyPagesFileRead } = {},
): (roots: readonly string[]) => Promise<ReadonlyMap<string, CaddyPagesRules>> {
  const log = options.log ?? ((message: string) => console.warn(message))
  const fileRead = options.fileRead ?? fileReadDefault
  const cache = new Map<string, CacheEntry>()
  const failures = new Map<string, string>()

  async function parsedRead<T>(
    path: string,
    parse: (text: string) => { warnings: CaddyPagesParseWarning[] } & T,
    summary: (value: T) => string,
  ): Promise<T | undefined> {
    const read = await fileRead(path)
    if (read.kind !== "file") {
      cache.delete(path)
      const failure = read.kind === "error" ? read.reason : undefined
      if (failure !== undefined && failures.get(path) !== failure) log(`pages rules: ${path} ignored: ${failure}`)
      if (failure === undefined) failures.delete(path)
      else failures.set(path, failure)
      return undefined
    }
    failures.delete(path)
    const cached = cache.get(path)
    if (cached !== undefined && cached.signature === read.signature) return cached.value as T
    const parsed = parse(read.text)
    for (const warning of parsed.warnings) log(`pages rules: ${path}:${warning.line} skipped: ${warning.reason}`)
    log(`pages rules: ${path} loaded ${summary(parsed)}, ${parsed.warnings.length} skipped`)
    cache.set(path, { signature: read.signature, value: parsed })
    return parsed
  }

  return async (roots) => {
    const rules = new Map<string, CaddyPagesRules>()
    const seen = new Set<string>()
    for (const root of new Set(roots)) {
      if (!root.startsWith("/")) continue
      const redirectsPath = join(root, "_redirects")
      const headersPath = join(root, "_headers")
      seen.add(redirectsPath)
      seen.add(headersPath)
      const redirects = await parsedRead(redirectsPath, caddyPagesRedirectsParse, (value) => {
        return `${value.redirects.length} redirects`
      })
      const headers = await parsedRead(headersPath, caddyPagesHeadersParse, (value) => {
        return `${value.headers.length} header rules`
      })
      if (redirects === undefined && headers === undefined) continue
      rules.set(root, { redirects: redirects?.redirects ?? [], headers: headers?.headers ?? [] })
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
    for (const path of failures.keys()) if (!seen.has(path)) failures.delete(path)
    return rules
  }
}
