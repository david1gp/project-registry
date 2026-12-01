import { describe, expect, test } from "bun:test"
import { devUnitName } from "./devUnitName.js"
import { devUnitNameMatch } from "./devUnitNameMatch.js"

describe("devUnitNameMatch", () => {
  test("matches every name devUnitName can generate", async () => {
    for (const options of [
      { user: "tim", project: "akademie" },
      { user: "david", project: "coding-configurator" },
      { user: "leo", project: "offers", serviceId: "api" },
      { user: "leo", project: "offers", serviceId: "api", instance: "wt12345678" },
      { user: "tim", project: "akademie", instance: "wt12345678" },
      { user: "svc$", project: "web" },
    ]) {
      const unitR = devUnitName(options)
      expect(unitR.success).toBe(true)
      if (!unitR.success) continue
      expect(await devUnitNameMatch(unitR.data)).toEqual({ success: true, data: true })
    }
  })

  test("rejects mounts, foreign services, and garbage", async () => {
    for (const unit of [
      "dev-hugepages.mount",
      "dev-mqueue.mount",
      "some-other.service",
      "proj-tim-akademie.service",
      "proj-tim-akademie-wt12345678.service",
      "caddy.service",
      "dev-.service",
      "dev-tim-.service",
      "dev-tim-akademie",
      "dev-tim-akademie.service ",
      "../dev-tim-akademie.service",
      "",
    ]) {
      expect(await devUnitNameMatch(unit)).toEqual({ success: true, data: false })
    }
  })

  test("non-strings never match", async () => {
    for (const unit of [undefined, null, 42, {}, []] as unknown[]) {
      expect(await devUnitNameMatch(unit)).toEqual({ success: true, data: false })
    }
  })
})
