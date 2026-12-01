import { describe, expect, test } from "bun:test"
import * as a from "valibot"
import { devLeaseRecordSchema } from "./devLeaseRecordSchema.js"

describe("devLeaseRecordSchema", () => {
  test("parses a current record without a hostname", () => {
    const parsed = a.safeParse(devLeaseRecordSchema, {
      projectKey: { owner: "tim", name: "akademie" },
      user: "tim",
      port: 4400,
      unit: "dev-tim-akademie.service",
      state: "active",
      ttlMs: 14_400_000,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    })

    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.output).not.toHaveProperty("hostname")
  })

  test("parses a legacy record that still contains a hostname and ignores it", () => {
    const parsed = a.safeParse(devLeaseRecordSchema, {
      projectKey: { owner: "tim", name: "akademie" },
      user: "tim",
      port: 4400,
      unit: "dev-tim-akademie.service",
      hostname: "tim-akademie.wonder1.de",
      state: "active",
      ttlMs: 14_400_000,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    })

    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.output).not.toHaveProperty("hostname")
    expect(parsed.output).toMatchObject({
      projectKey: { owner: "tim", name: "akademie" },
      port: 4400,
      unit: "dev-tim-akademie.service",
    })
  })
})
