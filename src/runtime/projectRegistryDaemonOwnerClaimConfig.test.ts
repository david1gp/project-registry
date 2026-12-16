import { describe, expect, test } from "bun:test"
import { projectRegistryDaemonConfigFromEnv } from "./projectRegistryDaemonConfigFromEnv.js"
import { projectRegistryDaemonConfigValidate } from "./projectRegistryDaemonConfigValidate.js"

const base = {
  PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
  ZITADEL_ISSUER: "https://identity.example",
  ZITADEL_ORG_ID: "org",
  ZITADEL_PROJECT_ID: "project",
  ZITADEL_MANAGEMENT_TOKEN: "read-token",
}
const claim = {
  PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_TOKEN: "claim-token",
  PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS: "alice=org:subject,bob=org2:subject2",
}

describe("owner claim daemon configuration", () => {
  test("is absent when not configured and parses mappings with a default lifetime", () => {
    const disabled = projectRegistryDaemonConfigFromEnv(base)
    expect(disabled.success && disabled.data.ownerClaim).toBeUndefined()
    const result = projectRegistryDaemonConfigFromEnv({ ...base, ...claim })
    expect(result).toMatchObject({
      success: true,
      data: {
        ownerClaim: {
          issuer: base.ZITADEL_ISSUER,
          token: "claim-token",
          maxAgeMinutes: 30,
          subjects: { alice: { orgId: "org", subjectId: "subject" }, bob: { orgId: "org2", subjectId: "subject2" } },
        },
      },
    })
  })

  test("accepts a dedicated issuer without configuring the read-only identity client", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_ISSUER: "https://identity.example",
      ...claim,
    })
    expect(result).toMatchObject({ success: true, data: { ownerClaim: { issuer: "https://identity.example" } } })
  })

  test("rejects incomplete or malformed claim settings", () => {
    for (const overrides of [
      { PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_TOKEN: undefined },
      { PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS: undefined },
      { ZITADEL_ISSUER: undefined },
      { PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS: "alice=org:subject,alice=org:other" },
      { PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS: "alice=org:" },
      { PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS: "invalid/user=org:subject" },
      ...["", "0", "-1", "1.5", "NaN", "9007199254740992"].map((value) => ({
        PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES: value,
      })),
    ])
      expect(projectRegistryDaemonConfigFromEnv({ ...base, ...claim, ...overrides }).success).toBe(false)
  })

  test("validates direct configuration as well as environment input", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      ...base,
      ...claim,
      PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES: "15",
    })
    expect(result.success).toBe(true)
    if (!result.success || !result.data.ownerClaim) return
    expect(result.data.ownerClaim.maxAgeMinutes).toBe(15)
    expect(
      projectRegistryDaemonConfigValidate({ ...result.data, ownerClaim: { ...result.data.ownerClaim, subjects: {} } })
        .success,
    ).toBe(false)
  })
})
