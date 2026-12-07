import { expect, test } from "bun:test"
import { sharedOwnerRootResolve } from "./sharedOwnerRootResolve.js"

test("resolves each shared-owner root with its own group", () => {
  expect(sharedOwnerRootResolve("/projects/site")).toMatchObject({ root: "/projects", group: "projects" })
  expect(sharedOwnerRootResolve("/adaptive/lib/dist")).toMatchObject({ root: "/adaptive", group: "projects" })
  expect(sharedOwnerRootResolve("/servers/dev-servers")).toMatchObject({ root: "/servers", group: "servers" })
})

test("rejects the roots themselves, look-alikes, non-owner roots and traversal", () => {
  for (const path of [
    "/projects",
    "/projects/",
    "/servers",
    "/projectsX/site",
    "/servers-other/site",
    "/opensource/site",
    "/home/david/projects/site",
    "/projects/../etc",
    "/servers/a/./b",
    "/adaptive//site",
  ]) {
    expect(sharedOwnerRootResolve(path)).toBeUndefined()
  }
})
