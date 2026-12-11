import { describe, expect, test } from "bun:test"
import type { Project } from "../project/Project.js"
import { zoneGuardProjectPrivatize } from "./zoneGuardProjectPrivatize.js"

const zones = ["fixture.example"]

function row(services: unknown[]): Project {
  return { schemaVersion: 2, owner: "fixture-owner", name: "app", services } as unknown as Project
}

describe("zoneGuardProjectPrivatize", () => {
  test("makes explicit-public, unset and disabled routes on guarded hosts private and leaves other services alone", () => {
    const other = { id: "other", caddy: { port: 3002, domains: ["app.other.example"], networkVisibility: "public" } }
    const result = zoneGuardProjectPrivatize(
      row([
        { id: "web", caddy: { port: 3000, domains: ["App.Fixture.Example."], networkVisibility: "public" } },
        { id: "api", caddy: { port: 3001, domains: ["api.fixture.example"] } },
        { id: "old", caddy: { port: 3003, domains: ["old.fixture.example"], disabled: true } },
        other,
        { id: "worker", caddy: null },
      ]),
      zones,
    )
    expect(result?.hostnames).toEqual(["api.fixture.example", "app.fixture.example", "old.fixture.example"])
    const services = (result?.project.services ?? []) as Array<{ id: string; caddy: { networkVisibility?: string } }>
    expect(services.map((service) => [service.id, service.caddy?.networkVisibility])).toEqual([
      ["web", "private"],
      ["api", "private"],
      ["old", "private"],
      ["other", "public"],
      ["worker", undefined],
    ])
    expect(services[3]).toBe(other as never)
  })

  test("migrates a legacy top-level caddy route", () => {
    const legacy = {
      schemaVersion: 1,
      owner: "fixture-owner",
      name: "legacy",
      caddy: { port: 3000, domains: ["fixture.example"], networkVisibility: "public" },
    } as unknown as Project
    expect(zoneGuardProjectPrivatize(legacy, zones)?.project.caddy?.networkVisibility).toBe("private")
  })

  test("is idempotent: compliant rows and rows outside guarded zones are not rewritten", () => {
    const migrated = zoneGuardProjectPrivatize(
      row([{ id: "web", caddy: { port: 3000, domains: ["a.fixture.example"] } }]),
      zones,
    )
    expect(migrated).toBeDefined()
    expect(zoneGuardProjectPrivatize(migrated!.project, zones)).toBeUndefined()
    expect(
      zoneGuardProjectPrivatize(row([{ id: "web", caddy: { port: 3000, domains: ["a.notfixture.example"] } }]), zones),
    ).toBeUndefined()
  })
})
