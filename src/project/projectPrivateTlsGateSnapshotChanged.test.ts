import { describe, expect, test } from "bun:test"
import type { ProjectPrivateTlsGateSnapshot } from "./projectPrivateTlsGate.js"
import { projectPrivateTlsGateSnapshotChanged } from "./projectPrivateTlsGateSnapshotChanged.js"

const empty: ProjectPrivateTlsGateSnapshot = { enrolled: [], wildcardCovered: [], proven: [] }
const served: ProjectPrivateTlsGateSnapshot = {
  enrolled: ["api.preview.example.test"],
  wildcardCovered: ["app.example.test"],
  proven: ["api.preview.example.test", "app.example.test"],
}

describe("projectPrivateTlsGateSnapshotChanged", () => {
  test("a first drain proving names changes what the private Caddy serves", () => {
    expect(projectPrivateTlsGateSnapshotChanged(empty, served)).toBe(true)
  })

  test("losing a proof or an enrollment is a change", () => {
    expect(projectPrivateTlsGateSnapshotChanged(served, { ...served, proven: ["app.example.test"] })).toBe(true)
    expect(projectPrivateTlsGateSnapshotChanged(served, { ...served, enrolled: [] })).toBe(true)
  })

  test("a repeated drain with the same names in another order is no change", () => {
    const reordered: ProjectPrivateTlsGateSnapshot = {
      enrolled: [...served.enrolled],
      wildcardCovered: [...served.wildcardCovered],
      proven: [...served.proven].reverse(),
    }
    expect(projectPrivateTlsGateSnapshotChanged(served, reordered)).toBe(false)
  })
})
