import * as a from "valibot"
import { createResult, createResultErrorCode, type Result } from "#result"

const aotRebuildResponseSchema = a.object({
  results: a.array(
    a.object({
      project: a.string(),
      service: a.string(),
      status: a.picklist(["ok", "skipped", "failed"]),
      detail: a.string(),
    }),
  ),
})

/** One line per service (`ok|skipped|failed`); `failed` makes the CLI exit 1. */
export function projectRegistryCliAotRebuildRender(data: unknown): Result<{ text: string; failed: boolean }> {
  const op = "projectRegistryCliAotRebuildRender"
  const parsed = a.safeParse(aotRebuildResponseSchema, data)
  if (!parsed.success) return createResultErrorCode(op, "aot rebuild response is invalid", "cli.protocol")
  const { results } = parsed.output
  if (results.length === 0) return createResult({ text: "nothing to do\n", failed: false })
  const text = results.map((line) => `${line.status} ${line.project} ${line.service}: ${line.detail}\n`).join("")
  return createResult({ text, failed: results.some((line) => line.status === "failed") })
}
