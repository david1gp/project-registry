import { expect, test } from "bun:test"
import { projectOwnerClaim } from "./projectOwnerClaim.js"

const config = {
  issuer: "https://fixture.invalid",
  token: "fixture-token",
  maxAgeMinutes: 30,
  subjects: { tim: { orgId: "fixture-org", subjectId: "fixture-subject" } },
}
const actor = { username: "tim", subject: null, role: undefined }

test("serializes concurrent claims and reads owners again before granting", async () => {
  let owner = false
  let grants = 0
  const http = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/members/_search"))
      return Response.json(
        owner
          ? { details: { totalResult: "1" }, result: [{ userId: "fixture-subject", roles: ["PROJECT_OWNER"] }] }
          : { details: {} },
      )
    if (url.endsWith("/members")) {
      grants++
      owner = true
      return Response.json({ details: {} })
    }
    return Response.json({
      project: { id: "123", details: { resourceOwner: "fixture-org", creationDate: new Date().toISOString() } },
    })
  }
  const results = await Promise.all([
    projectOwnerClaim({ actor, config, projectId: "123", http }),
    projectOwnerClaim({ actor, config, projectId: "123", http }),
  ])
  expect(results.map((result) => result.success && result.data.outcome)).toEqual(["granted", "already-owner"])
  expect(grants).toBe(1)
})
