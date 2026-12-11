import * as a from "valibot"
import { createResult, createResultError, type PromiseResult } from "#result"
import type { CloudflareDnsFetch } from "./CloudflareDnsFetch.js"
import type { CloudflareDnsZoneRecords } from "./CloudflareDnsZoneRecords.js"

const defaultTimeoutMs = 30_000
const defaultApiBaseUrl = "https://api.cloudflare.com/client/v4"
const pageSize = 1_000
const maximumPages = 20
const nonBlankTextSchema = a.pipe(a.string(), a.regex(/\S/))
const zoneListSchema = a.object({
  success: a.literal(true),
  result: a.array(a.object({ id: nonBlankTextSchema, name: nonBlankTextSchema })),
})
const recordPageSchema = a.object({
  success: a.literal(true),
  result: a.array(
    a.object({
      id: nonBlankTextSchema,
      name: nonBlankTextSchema,
      type: nonBlankTextSchema,
      content: a.string(),
      ttl: a.pipe(a.number(), a.integer(), a.minValue(1)),
      proxied: a.optional(a.boolean(), false),
    }),
  ),
  result_info: a.optional(a.object({ total_pages: a.optional(a.number()) })),
})

export type CloudflareDnsZoneRecordsListOptions = {
  token: string
  zone: string
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: CloudflareDnsFetch
  apiBaseUrl?: string
}

function nameNormalize(value: string): string {
  const lower = value.trim().toLowerCase()
  return lower.endsWith(".") ? lower.slice(0, -1) : lower
}

/**
 * List every DNS record of one Cloudflare zone by its exact name (`GET /zones?name=`, then all
 * `GET /zones/:id/dns_records` pages). Read-only; failure messages never contain the token or response body.
 */
export async function cloudflareDnsZoneRecordsList(
  options: CloudflareDnsZoneRecordsListOptions,
): PromiseResult<CloudflareDnsZoneRecords> {
  const op = "cloudflareDnsZoneRecordsList"
  if (typeof options !== "object" || options === null) return createResultError(op, "Cloudflare options are required")
  if (typeof options.token !== "string" || options.token.length === 0 || options.token.trim() !== options.token) {
    return createResultError(op, "Cloudflare API token is invalid")
  }
  const zoneName = typeof options.zone === "string" ? nameNormalize(options.zone) : ""
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(zoneName)) return createResultError(op, "Cloudflare zone name is invalid")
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
  if (options.signal?.aborted) return createResultError(op, "Cloudflare zone record list cancelled")

  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  options.signal?.addEventListener("abort", onExternalAbort, { once: true })
  const timeoutHandle = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? defaultTimeoutMs)

  async function getJson(url: string): PromiseResult<unknown> {
    const aborted = new Promise<"aborted">((resolve) =>
      controller.signal.addEventListener("abort", () => resolve("aborted"), { once: true }),
    )
    const request = Promise.resolve()
      .then(() =>
        fetcher(url, {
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
      return createResultError(op, "Cloudflare zone record list request failed")
    }
    if (response === "aborted") return createResultError(op, "Cloudflare zone record list timed out or was cancelled")
    if (response.status < 200 || response.status >= 300) {
      return createResultError(op, `Cloudflare zone record list failed (status ${response.status})`)
    }
    try {
      return createResult(JSON.parse(response.text) as unknown)
    } catch {
      return createResultError(op, "Cloudflare zone record list response was invalid")
    }
  }

  try {
    const zonesR = await getJson(`${base}/zones?name=${encodeURIComponent(zoneName)}&per_page=50`)
    if (!zonesR.success) return zonesR
    const zonesParsedR = a.safeParse(zoneListSchema, zonesR.data)
    if (!zonesParsedR.success) return createResultError(op, "Cloudflare zone lookup response was invalid")
    const zones = zonesParsedR.output.result.filter((zone) => nameNormalize(zone.name) === zoneName)
    if (zones.length !== 1) return createResultError(op, `Cloudflare zone ${zoneName} is not accessible`)
    const zone = { id: zones[0]!.id, name: zoneName }

    const records: CloudflareDnsZoneRecords["records"] = []
    for (let page = 1; page <= maximumPages; page += 1) {
      const pageR = await getJson(
        `${base}/zones/${encodeURIComponent(zone.id)}/dns_records?per_page=${pageSize}&page=${page}`,
      )
      if (!pageR.success) return pageR
      const parsedR = a.safeParse(recordPageSchema, pageR.data)
      if (!parsedR.success) return createResultError(op, "Cloudflare zone record list response was invalid")
      for (const record of parsedR.output.result) records.push({ ...record, name: nameNormalize(record.name) })
      const totalPages = parsedR.output.result_info?.total_pages
      const last = totalPages === undefined ? parsedR.output.result.length < pageSize : page >= totalPages
      if (last) return createResult({ zone, records })
    }
    return createResultError(op, "Cloudflare zone record list exceeded the page limit")
  } finally {
    globalThis.clearTimeout(timeoutHandle)
    options.signal?.removeEventListener("abort", onExternalAbort)
  }
}
