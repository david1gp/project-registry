import { describe, expect, test } from "bun:test"
import { zoneGuardAddressIsPublic } from "./zoneGuardAddressIsPublic.js"

describe("zoneGuardAddressIsPublic", () => {
  test("tailnet, private and loopback addresses are not public", () => {
    for (const address of ["100.122.200.114", "10.0.0.1", "192.168.1.1", "127.0.0.1", "fd7a:115c:a1e0::1", "::1"]) {
      expect(zoneGuardAddressIsPublic(address)).toBe(false)
    }
  })

  test("internet addresses and non-IP content count as public", () => {
    for (const address of ["192.0.2.1", "100.128.0.1", "2001:db8::1", "not-an-ip"]) {
      expect(zoneGuardAddressIsPublic(address)).toBe(true)
    }
  })
})
