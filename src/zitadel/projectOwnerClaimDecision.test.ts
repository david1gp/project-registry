import { describe, expect, test } from "bun:test"
import { projectOwnerClaimDecision } from "./projectOwnerClaimDecision.js"

const input = {
  orgId: "fixture-org",
  expectedOrgId: "fixture-org",
  creationDate: "2026-01-01T00:00:00Z",
  now: Date.parse("2026-01-01T00:20:00Z"),
  maxAgeMinutes: 30,
  ownerIds: [] as string[],
  subjectId: "fixture-subject",
}

describe("project owner claim decision", () => {
  test("grants a recent unowned project", () =>
    expect(projectOwnerClaimDecision(input)).toMatchObject({ success: true, data: "grant" }))
  test("returns idempotent success for the mapped owner", () =>
    expect(projectOwnerClaimDecision({ ...input, ownerIds: [input.subjectId] })).toMatchObject({
      success: true,
      data: "already-owner",
    }))
  test("rejects another owner even when the caller is also an owner", () =>
    expect(projectOwnerClaimDecision({ ...input, ownerIds: [input.subjectId, "other"] })).toMatchObject({
      success: false,
      code: "owner-claim.owner-exists",
    }))
  test("rejects an incorrect organization", () =>
    expect(projectOwnerClaimDecision({ ...input, orgId: "other" })).toMatchObject({
      success: false,
      code: "owner-claim.wrong-organization",
    }))
  test("rejects old, future and malformed creation dates", () => {
    for (const creationDate of ["2025-12-31T23:00:00Z", "2026-01-01T01:00:00Z", "invalid"])
      expect(projectOwnerClaimDecision({ ...input, creationDate })).toMatchObject({
        success: false,
        code: "owner-claim.project-too-old",
      })
  })
})
