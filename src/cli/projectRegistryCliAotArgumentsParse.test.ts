import { describe, expect, test } from "bun:test"
import { projectRegistryCliAotRebuildRender } from "./projectRegistryCliAotRebuildRender.js"
import { projectRegistryCliArgumentsParse } from "./projectRegistryCliArgumentsParse.js"

describe("projectRegistryCliArgumentsParse: aot rebuild", () => {
  test.each([
    [["aot", "rebuild", "semesterkur"], { kind: "aot-rebuild", name: "semesterkur" }],
    [["aot", "rebuild", "--all"], { kind: "aot-rebuild", all: true }],
    [["aot", "rebuild", "--all", "--force"], { kind: "aot-rebuild", all: true, force: true }],
    [["aot", "rebuild", "semesterkur", "--force"], { kind: "aot-rebuild", name: "semesterkur", force: true }],
  ])("%j", (args, command) => {
    expect(projectRegistryCliArgumentsParse(args)).toMatchObject({ success: true, data: { command } })
  })

  test("needs exactly one of <project> or --all, and nothing else", () => {
    for (const args of [
      ["aot", "rebuild"],
      ["aot", "rebuild", "semesterkur", "--all"],
      ["aot", "rebuild", "semesterkur", "extra"],
      ["aot", "compile", "semesterkur"],
      ["aot", "rebuild", "Bad_Name"],
      ["aot", "rebuild", "semesterkur", "--service", "preview"],
    ]) {
      expect(projectRegistryCliArgumentsParse(args).success).toBe(false)
    }
  })

  test("--all is rejected for unrelated subjects, --force for unrelated subjects", () => {
    expect(projectRegistryCliArgumentsParse(["svc", "restart", "archive", "--all"]).success).toBe(false)
    expect(projectRegistryCliArgumentsParse(["svc", "restart", "archive", "--force"]).success).toBe(false)
  })
})

describe("projectRegistryCliAotRebuildRender", () => {
  test("one line per service, nothing to do when empty, failed flags exit 1", () => {
    expect(projectRegistryCliAotRebuildRender({ results: [] })).toEqual({
      success: true,
      data: { text: "nothing to do\n", failed: false },
    })
    expect(
      projectRegistryCliAotRebuildRender({
        results: [
          { project: "semesterkur", service: "preview", status: "ok", detail: "compiled and restarted" },
          { project: "archive", service: "preview", status: "skipped", detail: "up to date" },
        ],
      }),
    ).toEqual({
      success: true,
      data: {
        text: "ok semesterkur preview: compiled and restarted\nskipped archive preview: up to date\n",
        failed: false,
      },
    })
    const failed = projectRegistryCliAotRebuildRender({
      results: [{ project: "archive", service: "preview", status: "failed", detail: "boom" }],
    })
    expect(failed).toEqual({ success: true, data: { text: "failed archive preview: boom\n", failed: true } })
  })

  test("a malformed response is a protocol error", () => {
    expect(projectRegistryCliAotRebuildRender({ results: [{ status: "maybe" }] }).success).toBe(false)
  })
})
