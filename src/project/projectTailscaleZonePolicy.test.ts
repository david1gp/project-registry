import { describe, expect, test } from "bun:test"
import {
  projectTailscaleZoneClaimValidate,
  projectTailscaleZonePolicy,
  projectTailscaleZoneTokenEnvVars,
} from "./projectTailscaleZonePolicy.js"

describe("projectTailscaleZonePolicy", () => {
  test("pins explicitly allowed zones per owner", () => {
    expect(projectTailscaleZonePolicy).toEqual({
      leo: ["wonder1.de"],
      shared: ["david-siewert.com", "wonder1.de"],
      david: ["david-siewert.com", "wonder1.de"],
      musa: ["covux-design.de"],
      tim: ["wonder1.de"],
      mit: ["wonder1.de"],
      andres: ["wonder1.de"],
      moses: ["wonder1.de"],
    })
  })
})

describe("projectTailscaleZoneTokenEnvVars", () => {
  test("binds a DNS-01 credential to every zone an owner can claim except unbound ones", () => {
    const claimable = new Set(Object.values(projectTailscaleZonePolicy).flat())
    for (const zone of claimable) {
      if (zone === "covux-design.de") continue
      expect(projectTailscaleZoneTokenEnvVars[zone]).toBeDefined()
    }
  })
})

describe("projectTailscaleZoneClaimValidate", () => {
  test("lets shared claim exact hosts in david-siewert.com but not its apex or wildcards", () => {
    expect(projectTailscaleZoneClaimValidate("shared", "authworks.david-siewert.com")).toMatchObject({
      success: true,
      data: "david-siewert.com",
    })
    expect(projectTailscaleZoneClaimValidate("shared", "david-siewert.com").success).toBe(false)
    expect(projectTailscaleZoneClaimValidate("shared", "*.david-siewert.com").success).toBe(false)
    expect(projectTailscaleZoneClaimValidate("shared", "app.covux-design.de").success).toBe(false)
  })

  test("allows david exact hosts in both zones without granting apex, wildcard, or foreign claims", () => {
    for (const [hostname, zone] of [
      ["coding-configurator.wonder1.de", "wonder1.de"],
      ["preview.coding-configurator.wonder1.de", "wonder1.de"],
      ["preview.coding-configurator.david-siewert.com", "david-siewert.com"],
    ]) {
      expect(projectTailscaleZoneClaimValidate("david", hostname)).toMatchObject({ success: true, data: zone })
    }
    for (const hostname of [
      "wonder1.de",
      "david-siewert.com",
      "*.wonder1.de",
      "*.david-siewert.com",
      "evilwonder1.de",
      "wonder1.de.evil.com",
      "app.covux-design.de",
    ]) {
      expect(projectTailscaleZoneClaimValidate("david", hostname).success).toBe(false)
    }
  })

  test("accepts exact hosts inside the owner's zone and returns the owning zone", () => {
    expect(projectTailscaleZoneClaimValidate("shared", "checkout.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
    expect(projectTailscaleZoneClaimValidate("leo", "checkout.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
    expect(projectTailscaleZoneClaimValidate("david", "app.david-siewert.com")).toMatchObject({
      success: true,
      data: "david-siewert.com",
    })
    expect(projectTailscaleZoneClaimValidate("musa", "site.covux-design.de")).toMatchObject({
      success: true,
      data: "covux-design.de",
    })
    expect(projectTailscaleZoneClaimValidate("tim", "t3code-tim.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
    expect(projectTailscaleZoneClaimValidate("mit", "opencode-mit.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
    expect(projectTailscaleZoneClaimValidate("andres", "t3code-andres.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
  })

  test("accepts multi-level names and tolerates case, whitespace, and trailing dots", () => {
    expect(projectTailscaleZoneClaimValidate("leo", "api.preview.sales.wonder1.de")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
    expect(projectTailscaleZoneClaimValidate("leo", "  Checkout.Wonder1.De. ")).toMatchObject({
      success: true,
      data: "wonder1.de",
    })
  })

  test("rejects cross-zone claims naming the owner's allowed zones", () => {
    const result = projectTailscaleZoneClaimValidate("musa", "x.wonder1.de")
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toContain("covux-design.de")
    expect(result.errorMessage).toContain("x.wonder1.de")
  })

  test("rejects lookalike suffixes that are not inside the zone", () => {
    for (const hostname of ["evilwonder1.de", "wonder1.de.evil.com", "wonder1.de-fake.example"]) {
      const result = projectTailscaleZoneClaimValidate("leo", hostname)
      expect(result.success).toBe(false)
    }
  })

  test("rejects apex and bare-zone names", () => {
    const apex = projectTailscaleZoneClaimValidate("leo", "wonder1.de")
    expect(apex.success).toBe(false)
    if (apex.success) return
    expect(apex.errorMessage).toContain("apex")
    expect(apex.errorMessage).toContain("wonder1.de")

    const trailingDot = projectTailscaleZoneClaimValidate("leo", "wonder1.de.")
    expect(trailingDot.success).toBe(false)

    const foreignApex = projectTailscaleZoneClaimValidate("musa", "wonder1.de")
    expect(foreignApex.success).toBe(false)
    if (foreignApex.success) return
    expect(foreignApex.errorMessage).toContain("covux-design.de")
  })

  test("rejects wildcard inputs", () => {
    const result = projectTailscaleZoneClaimValidate("leo", "*.wonder1.de")
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toContain("wildcard")
    expect(result.errorMessage).toContain("wonder1.de")
  })

  test("rejects private claims for owners without Tailscale zones", () => {
    const result = projectTailscaleZoneClaimValidate("alice", "site.example")
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toContain("no Tailscale zones")
  })

  test("rejects missing owners and empty hostnames", () => {
    expect(projectTailscaleZoneClaimValidate("  ", "x.wonder1.de").success).toBe(false)
    expect(projectTailscaleZoneClaimValidate("leo", "   ").success).toBe(false)
    expect(projectTailscaleZoneClaimValidate("leo", 42).success).toBe(false)
    expect(projectTailscaleZoneClaimValidate("leo", undefined).success).toBe(false)
  })
})
