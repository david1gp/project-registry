import { expect, test } from "bun:test"
import { devAccessProcessRun } from "./devAccessProcessRun.js"

test("access probes fail closed when the executable is missing or times out", async () => {
  expect(await devAccessProcessRun("/nonexistent/runuser", [])).toBe(false)
  const started = Date.now()
  expect(await devAccessProcessRun("/bin/sleep", ["10"], 50)).toBe(false)
  expect(Date.now() - started).toBeLessThan(3_000)
})
