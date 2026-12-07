import * as a from "valibot"
import { createResult, createResultError, type PromiseResult } from "#result"
import type { CloudflareDnsFetch } from "./CloudflareDnsFetch.js"

const defaultTimeoutMs = 30_000
const defaultApiBaseUrl = "https://api.cloudflare.com/client/v4"
const pageSize = 50
const maximumPages = 40
const zonePageSchema = a.object({
  success: a.literal(true),
  result: a.array(a.object({ name: a.pipe(a.string(), a.regex(/\S/)) })),
  result_info: a.optional(a.object({ total_pages: a.optional(a.number()) })),
})

export type CloudflareZonesListOptions = {
  token: string
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: CloudflareDnsFetch
  apiBaseUrl?: string
}

function zoneNameNormalize(value: string): string {
  const lower = value.toLowerCase()
  return lower.endsWith(".") ? lower.slice(0, -1) : lower
}

/**
 * List the lowercase zone names a Cloudflare API token can see (`GET /zones`, all pages).
 * Failure messages never contain the token or the response body.
 */
export async function cloudflareZonesList(options: CloudflareZonesListOptions): PromiseResult<string[]> {
  const op = "cloudflareZonesList"
  if (typeof options !== "object" || options === null)
    return createResultError(op, "Cloudflare zone list options are required")
  if (typeof options.token !== "string" || options.token.length === 0 || options.token.trim() !== options.token) {
    return createResultError(op, "Cloudflare API token is invalid")
  }
  const fetcher = options.fetch ?? globalThis.fetch
  if (typeof fetcher !== "function") return createResultError(op, "Cloudflare fetch is unavailable")
  let apiBase: URL
  try {
    apiBase = new URL(options.apiBaseUrl ?? defaultApiBaseUrl)
  } catch {
    return createResultError(op, "Cloudflare API URL is invalid")
  }
  if (apiBase.protocol !== "https:" || apiBase.username !== "" || apiBase.password !== "" || apiBase.search !== "") {
    return createResultError(op, "Cloudflare API URL is invalid")
  }
  const base = `${apiBase.origin}${apiBase.pathname.replace(/\/+$/, "")}`
  if (options.signal?.aborted) return createResultError(op, "Cloudflare zone list cancelled")

  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  options.signal?.addEventListener("abort", onExternalAbort, { once: true })
  const timeoutHandle = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? defaultTimeoutMs)
  const names = new Set<string>()
  try {
    for (let page = 1; page <= maximumPages; page += 1) {
      const aborted = new Promise<"aborted">((resolve) =>
        controller.signal.addEventListener("abort", () => resolve("aborted"), { once: true }),
      )
      const request = Promise.resolve()
        .then(() =>
          fetcher(`${base}/zones?per_page=${pageSize}&page=${page}`, {
            method: "GET",
            headers: { accept: "application/json", authorization: `Bearer ${options.token}` },
            signal: controller.signal,
          }),
        )
        .then(async (response) => ({ status: response.status, text: await response.text() }))
      request.catch(() => undefined)
      let response: Awaited<typeof request> | "aborted"
      try {
        response = await Promise.race([request, aborted])
      } catch {
        return createResultError(op, "Cloudflare zone list request failed")
      }
      if (response === "aborted") return createResultError(op, "Cloudflare zone list timed out or was cancelled")
      if (response.status < 200 || response.status >= 300) {
        return createResultError(op, `Cloudflare zone list failed (status ${response.status})`)
      }
      let body: unknown
      try {
        body = JSON.parse(response.text)
      } catch {
        return createResultError(op, "Cloudflare zone list response was invalid")
      }
      const parsedR = a.safeParse(zonePageSchema, body)
      if (!parsedR.success) return createResultError(op, "Cloudflare zone list response was invalid")
      for (const zone of parsedR.output.result) names.add(zoneNameNormalize(zone.name))
      const totalPages = parsedR.output.result_info?.total_pages
      const last = totalPages === undefined ? parsedR.output.result.length < pageSize : page >= totalPages
      if (last) return createResult([...names].sort())
    }
    return createResultError(op, "Cloudflare zone list exceeded the page limit")
  } finally {
    globalThis.clearTimeout(timeoutHandle)
    options.signal?.removeEventListener("abort", onExternalAbort)
  }
}
