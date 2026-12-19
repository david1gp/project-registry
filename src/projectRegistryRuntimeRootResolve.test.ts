import { expect, test } from "bun:test"
import { projectRegistryRuntimeRootResolve } from "./projectRegistryRuntimeRootResolve.js"

test("resolves runtime root from APP_ROOT, AOT cwd, or the original module location", () => {
  expect(projectRegistryRuntimeRootResolve("file:///$bunfs/root/module.js", "/app/current", "/working")).toBe(
    "/app/current",
  )
  expect(projectRegistryRuntimeRootResolve("file:///$bunfs/root/module.js", "", "/working")).toBe("/working")
  expect(projectRegistryRuntimeRootResolve("file:///app/dist/module.js", "", "/working")).toBe("/app")
})
