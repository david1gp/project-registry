import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gitStoreOpen, gitStoreRun, gitStoreWrite } from "#git-store"
import { createResult } from "#result"
import type { Project } from "../project/Project.js"
import { projectOrganize } from "../project/projectOrganize.js"
import type { ProjectRepositoryMutationOptions } from "./ProjectRepositoryMutationOptions.js"
import { projectRepositoryOpen } from "./projectRepositoryOpen.js"

const directories: string[] = []

function temporaryRepository(): string {
  const directory = mkdtempSync(join(Bun.env.TMPDIR ?? "/tmp", "project-registry-store-"))
  directories.push(directory)
  return directory
}

function project(name: string, port: number): Project {
  return {
    schemaVersion: 1,
    owner: "alice",
    name,
    order: Number.MAX_SAFE_INTEGER,
    services: [],
    labels: {},
    caddy: {
      port,
      domains: [`${name}.example`],
      path: "",
      access: "external",
      kind: "proxy",
      docs: true,
      browse: false,
      headerUp: {},
      disabled: false,
      denyDotfiles: false,
      spa: false,
    },
  }
}

function ownedProject(owner: string, name: string, port: number): Project {
  return { ...project(name, port), owner }
}

function canonicalProject(name: string, port: number): Project {
  return {
    schemaVersion: 2,
    owner: "alice",
    name,
    order: Number.MAX_SAFE_INTEGER,
    labels: { team: "platform" },
    services: [
      {
        id: "api",
        units: ["api.service"],
        ownership: "registry",
        caddy: {
          port,
          domains: [`${name}.example`],
          path: "",
          access: "external",
          kind: "proxy",
          docs: true,
          browse: false,
          headerUp: {},
          disabled: false,
          denyDotfiles: false,
          spa: false,
        },
      },
      { id: "worker", units: ["worker.service"], ownership: "registry", caddy: null },
    ],
  }
}

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory) rmSync(directory, { recursive: true, force: true })
  }
})

describe("projectRepositoryOpen", () => {
  test("reads legacy records as canonical services and writes canonical CRUD documents", async () => {
    const directory = temporaryRepository()
    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return

    const legacy = project("legacy", 3000)
    const seedR = await gitStoreWrite(gitR.data, "projects/alice/legacy.json", legacy, "legacy seed")
    expect(seedR.success).toBe(true)
    if (!seedR.success) return

    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const readR = await openR.data.get({ owner: "alice", name: "legacy" })
    expect(readR).toMatchObject({
      success: true,
      data: {
        project: {
          schemaVersion: 2,
          owner: "alice",
          name: "legacy",
          services: [{ id: "default", units: [], caddy: { port: 3000 } }],
        },
      },
    })
    if (!readR.success) return

    const canonicalizeR = await openR.data.edit({ owner: "alice", name: "legacy" }, readR.data.project, {
      actor: "alice",
      expectedRevision: readR.data.revision,
    })
    expect(canonicalizeR).toMatchObject({ success: true, data: { changed: true } })
    if (!canonicalizeR.success) return

    const editR = await openR.data.edit(
      { owner: "alice", name: "legacy" },
      { ...readR.data.project, description: "canonicalized" },
      { actor: "alice", expectedRevision: canonicalizeR.data.revision },
    )
    expect(editR.success).toBe(true)
    expect(JSON.parse(readFileSync(join(directory, "projects/alice/legacy.json"), "utf8"))).toMatchObject({
      schemaVersion: 2,
      description: "canonicalized",
      services: [{ id: "default", caddy: { port: 3000 } }],
    })
    expect(JSON.parse(readFileSync(join(directory, "projects/alice/legacy.json"), "utf8")).caddy).toBeUndefined()
  })

  test("commits multi-project writes and removals once and preserves canonical display fields", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const target = {
      schemaVersion: 2 as const,
      owner: "alice",
      name: "target",
      displayName: "Combined",
      order: 2,
      services: [{ id: "api", displayName: "API", order: 0, units: ["api.service"], caddy: null }],
    }
    const source = {
      schemaVersion: 2 as const,
      owner: "alice",
      name: "source",
      services: [{ id: "worker", units: ["worker.service"], caddy: null }],
    }
    const created = await openR.data.create(target, { actor: "alice", expectedRevision: "" })
    expect(created.success).toBe(true)
    if (!created.success) return
    const sourceCreated = await openR.data.create(source, { actor: "alice", expectedRevision: created.data.revision })
    expect(sourceCreated.success).toBe(true)
    if (!sourceCreated.success) return
    const merged = {
      ...target,
      services: [
        ...target.services,
        { id: "source-worker", displayName: "Worker", order: 1, units: ["worker.service"], caddy: null },
      ],
    }
    const transaction = await openR.data.transact({
      actor: "alice",
      expectedRevision: sourceCreated.data.revision,
      writes: [merged],
      removals: [{ owner: "alice", name: "source" }],
    })
    expect(transaction).toMatchObject({
      success: true,
      data: { action: "transaction", changed: true, removed: [{ owner: "alice", name: "source" }] },
    })
    if (!transaction.success) return
    const persisted = await openR.data.get({ owner: "alice", name: "target" })
    expect(persisted).toMatchObject({
      success: true,
      data: {
        project: {
          displayName: "Combined",
          services: [
            { id: "api", displayName: "API", order: 0 },
            { id: "source-worker", displayName: "Worker", order: 1 },
          ],
        },
      },
    })
    const stale = await openR.data.transact({
      actor: "alice",
      expectedRevision: sourceCreated.data.revision,
      writes: [{ ...merged, displayName: "Stale" }],
      removals: [],
    })
    expect(stale.success).toBe(false)
    const unchanged = await openR.data.get({ owner: "alice", name: "target" })
    expect(unchanged).toMatchObject({
      success: true,
      data: { project: { displayName: "Combined" }, revision: transaction.data.revision },
    })
  })

  test("moves a project to a previously unused owner in one clean commit", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const source = canonicalProject("presentations", 3126)
    const createdR = await openR.data.create(source, { actor: "alice", expectedRevision: "" })
    expect(createdR.success).toBe(true)
    if (!createdR.success) return
    expect(existsSync(join(directory, "projects/shared"))).toBe(false)
    expect(existsSync(join(directory, "users/shared"))).toBe(false)

    const moved = { ...source, owner: "shared", labels: { ...source.labels, sourcePath: "/projects/presentations" } }
    const transactionR = await openR.data.transact({
      actor: "alice",
      expectedRevision: createdR.data.revision,
      writes: [moved],
      removals: [{ owner: source.owner, name: source.name }],
    })
    expect(transactionR).toMatchObject({
      success: true,
      data: {
        changed: true,
        written: [{ owner: "shared", name: source.name }],
        removed: [{ owner: source.owner, name: source.name }],
      },
    })
    if (!transactionR.success) return
    expect(existsSync(join(directory, "projects/alice/presentations.json"))).toBe(false)
    expect(JSON.parse(readFileSync(join(directory, "projects/shared/presentations.json"), "utf8"))).toEqual(moved)
    expect(await openR.data.read()).toMatchObject({
      success: true,
      data: { projects: [moved], revision: transactionR.data.revision },
    })
    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    expect(await gitStoreRun(gitR.data, ["rev-list", "--count", `${createdR.data.revision}..HEAD`])).toMatchObject({
      success: true,
      data: "1\n",
    })
    expect(await gitStoreRun(gitR.data, ["log", "-1", "--format=%s"])).toMatchObject({
      success: true,
      data: "project-registry transaction actor=alice\n",
    })
    expect(await gitStoreRun(gitR.data, ["status", "--porcelain"])).toMatchObject({ success: true, data: "" })
  })

  test("merges then splits to a new project while retaining service configuration", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const repository = openR.data
    const access = {
      actorResolve: async () => createResult({ subject: "alice-subject", username: "alice", role: "own" as const }),
      ownerRoleResolve: async () => createResult("own" as const),
    }
    const target = canonicalProject("target", 3100)
    const source = canonicalProject("source", 3200)
    const targetCreatedR = await repository.create(target, { actor: "alice", expectedRevision: "" })
    expect(targetCreatedR.success).toBe(true)
    if (!targetCreatedR.success) return
    const sourceCreatedR = await repository.create(source, {
      actor: "alice",
      expectedRevision: targetCreatedR.data.revision,
    })
    expect(sourceCreatedR.success).toBe(true)
    if (!sourceCreatedR.success) return

    const mergedR = await projectOrganize(
      { repository, access },
      {
        action: "merge",
        target: { owner: "alice", name: "target" },
        sources: [{ owner: "alice", name: "source" }],
        entries: [
          { project: { owner: "alice", name: "target" }, serviceId: "api", order: 0 },
          { project: { owner: "alice", name: "target" }, serviceId: "worker", order: 1 },
          { project: { owner: "alice", name: "source" }, serviceId: "api", order: 2 },
          { project: { owner: "alice", name: "source" }, serviceId: "worker", order: 3 },
        ],
      },
      { expectedRevision: sourceCreatedR.data.revision },
    )
    expect(mergedR.success).toBe(true)
    if (!mergedR.success) return

    const splitR = await projectOrganize(
      { repository, access },
      {
        action: "split",
        source: { owner: "alice", name: "target" },
        serviceId: "source-api",
        target: { owner: "alice", name: "split-worker-task5-unique-20260923-c2e6" },
      },
      { expectedRevision: mergedR.data.revision },
    )
    expect(splitR.success).toBe(true)
    if (!splitR.success) return
    expect(splitR.data.written).toContainEqual({ owner: "alice", name: "split-worker-task5-unique-20260923-c2e6" })

    const splitProjectR = await repository.get({ owner: "alice", name: "split-worker-task5-unique-20260923-c2e6" })
    expect(splitProjectR).toMatchObject({
      success: true,
      data: { project: { services: [{ id: "source-api", units: ["api.service"], caddy: { port: 3200 } }] } },
    })
    const retainedTargetR = await repository.get({ owner: "alice", name: "target" })
    expect(retainedTargetR.success).toBe(true)
    if (!retainedTargetR.success) return
    expect(
      retainedTargetR.data.project.services.map((service) => (typeof service === "string" ? service : service.id)),
    ).toEqual(["api", "worker", "source-worker"])
    expect(retainedTargetR.data.project.services[0]).toMatchObject({
      id: "api",
      units: ["api.service"],
      caddy: { port: 3100 },
    })
  })

  test("preserves resource-conflict codes from validated transactions", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const firstR = await openR.data.create(project("first", 3000), { actor: "alice", expectedRevision: "" })
    expect(firstR.success).toBe(true)
    if (!firstR.success) return
    const secondR = await openR.data.create(project("second", 3001), {
      actor: "alice",
      expectedRevision: firstR.data.revision,
    })
    expect(secondR.success).toBe(true)
    if (!secondR.success) return

    const conflicting = project("second", 3001)
    if (conflicting.caddy) conflicting.caddy.domains = ["first.example"]
    const transactionR = await openR.data.transact({
      actor: "alice",
      expectedRevision: secondR.data.revision,
      writes: [conflicting],
      removals: [],
    })

    expect(transactionR).toMatchObject({ success: false, code: "projects.conflict" })
    const snapshotR = await openR.data.read()
    expect(snapshotR).toMatchObject({ success: true, data: { revision: secondR.data.revision } })
  })

  test("removes newly created project files when staging fails", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const initialR = await openR.data.read()
    expect(initialR.success).toBe(true)
    if (!initialR.success) return

    const indexLock = join(directory, ".git/index.lock")
    writeFileSync(indexLock, "")
    let transaction: Awaited<ReturnType<typeof openR.data.transact>>
    try {
      transaction = await openR.data.transact({
        actor: "alice",
        expectedRevision: initialR.data.revision,
        writes: [project("new-project", 3020)],
        removals: [],
      })
    } finally {
      rmSync(indexLock)
    }

    expect(transaction?.success).toBe(false)
    if (transaction && !transaction.success) expect(transaction.errorMessage).toContain("index.lock")
    expect(existsSync(join(directory, "projects/alice/new-project.json"))).toBe(false)
    const afterR = await openR.data.read()
    expect(afterR).toMatchObject({ success: true, data: { projects: [], revision: initialR.data.revision } })
  })

  test("round-trips canonical multi-service projects without losing metadata", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const createR = await openR.data.create(canonicalProject("multi", 3000), { actor: "alice", expectedRevision: "" })
    expect(createR.success).toBe(true)
    if (!createR.success) return

    const readR = await openR.data.read()
    expect(readR).toMatchObject({ success: true, data: { projects: [canonicalProject("multi", 3000)] } })
  })

  test("rejects unknown and cyclic runtime options before opening a Git store", async () => {
    const options: Record<string, unknown> = { dir: temporaryRepository() }
    options.cyclic = options

    const openR = await projectRepositoryOpen(options)

    expect(openR.success).toBe(false)
    if (openR.success) return
    expect(openR.errorMessage).toContain("Invalid key")
  })

  test("rejects an existing repository on a branch mismatch without changing its branch or HEAD", async () => {
    const directory = temporaryRepository()
    const gitR = await gitStoreOpen({ dir: directory, branch: "main" })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return

    const seedR = await gitStoreWrite(gitR.data, "projects/alice/catalog.json", project("catalog", 3000), "seed")
    expect(seedR.success).toBe(true)
    if (!seedR.success) return

    const checkoutR = await gitStoreRun(gitR.data, ["checkout", "-b", "other"])
    expect(checkoutR.success).toBe(true)
    if (!checkoutR.success) return
    const beforeR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    expect(beforeR.success).toBe(true)
    if (!beforeR.success) return

    const openR = await projectRepositoryOpen({ dir: directory, branch: "main" })
    expect(openR.success).toBe(false)
    if (openR.success) return
    expect(openR.errorMessage).toContain("does not match configured branch")

    const branchR = await gitStoreRun(gitR.data, ["branch", "--show-current"])
    const afterR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    expect(branchR.success).toBe(true)
    expect(afterR.success).toBe(true)
    if (!branchR.success || !afterR.success) return
    expect(branchR.data.trim()).toBe("other")
    expect(afterR.data.trim()).toBe(beforeR.data.trim())
  })

  test("commits CRUD changes, keeps identical writes local-no-op, and exposes path history", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const repository = openR.data
    const firstR = await repository.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
    expect(firstR.success).toBe(true)
    if (!firstR.success) return
    expect(firstR.data.changed).toBe(true)
    expect(firstR.data.key).toEqual({ owner: "alice", name: "catalog" })
    expect(Object.keys(firstR.data.key)).toEqual(["owner", "name"])
    expect(firstR.data.localCommit.status).toBe("committed")
    expect(firstR.data.push.status).toBe("not-requested")

    const sameR = await repository.edit({ owner: "alice", name: "catalog" }, project("catalog", 3000), {
      actor: "alice",
      expectedRevision: firstR.data.revision,
    })
    expect(sameR.success).toBe(true)
    if (!sameR.success) return
    expect(sameR.data.changed).toBe(false)
    expect(sameR.data.key).toEqual({ owner: "alice", name: "catalog" })
    expect(Object.keys(sameR.data.key)).toEqual(["owner", "name"])
    expect(sameR.data.revision).toBe(firstR.data.revision)

    const editR = await repository.edit({ owner: "alice", name: "catalog" }, project("catalog", 3001), {
      actor: "admin",
      expectedRevision: firstR.data.revision,
    })
    expect(editR.success).toBe(true)
    if (!editR.success) return
    expect(editR.data.key).toEqual({ owner: "alice", name: "catalog" })
    expect(Object.keys(editR.data.key)).toEqual(["owner", "name"])

    const deleteR = await repository.delete(
      { owner: "alice", name: "catalog" },
      { actor: "admin", expectedRevision: editR.data.revision },
    )
    expect(deleteR.success).toBe(true)
    if (!deleteR.success) return
    expect(deleteR.data.key).toEqual({ owner: "alice", name: "catalog" })
    expect(Object.keys(deleteR.data.key)).toEqual(["owner", "name"])

    const readR = await repository.read()
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.projects).toEqual([])

    const historyR = await repository.history({ owner: "alice", name: "catalog" })
    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data).toHaveLength(3)
    expect(historyR.data.every((commit) => commit.author === "project-registry")).toBe(true)
    expect(historyR.data.map((commit) => commit.message)).toEqual([
      "project-registry delete alice/catalog actor=admin",
      "project-registry edit alice/catalog actor=admin",
      "project-registry create alice/catalog actor=alice",
    ])
  })

  test("returns one newest-first owner history with one global limit and isolates owners", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const repository = openR.data
    const firstR = await repository.create(ownedProject("alice", "first", 3000), {
      actor: "alice",
      expectedRevision: "",
    })
    expect(firstR.success).toBe(true)
    if (!firstR.success) return

    const otherR = await repository.create(ownedProject("bob", "other", 3001), {
      actor: "bob",
      expectedRevision: firstR.data.revision,
    })
    expect(otherR.success).toBe(true)
    if (!otherR.success) return

    const editR = await repository.edit({ owner: "alice", name: "first" }, ownedProject("alice", "first", 3002), {
      actor: "alice",
      expectedRevision: otherR.data.revision,
    })
    expect(editR.success).toBe(true)
    if (!editR.success) return

    const historyR = await repository.ownerHistory("alice")
    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data.map((commit) => commit.message)).toEqual([
      "project-registry edit alice/first actor=alice",
      "project-registry create alice/first actor=alice",
    ])
    expect(historyR.data.some((commit) => commit.message.includes("bob/other"))).toBe(false)

    const limitedR = await repository.ownerHistory("alice", 1)
    expect(limitedR.success).toBe(true)
    if (!limitedR.success) return
    expect(limitedR.data.map((commit) => commit.message)).toEqual(["project-registry edit alice/first actor=alice"])
  })

  test("uses one owner path history operation and returns a multi-file commit once", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const createR = await openR.data.create(ownedProject("alice", "first", 3000), {
      actor: "alice",
      expectedRevision: "",
    })
    expect(createR.success).toBe(true)
    if (!createR.success) return

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return

    const secondPath = join(directory, "projects", "alice", "second.json")
    const thirdPath = join(directory, "projects", "alice", "third.json")
    writeFileSync(secondPath, `${JSON.stringify(ownedProject("alice", "second", 3001))}\n`, "utf8")
    writeFileSync(thirdPath, `${JSON.stringify(ownedProject("alice", "third", 3002))}\n`, "utf8")
    const addR = await gitStoreRun(gitR.data, ["add", "--", "projects/alice/second.json", "projects/alice/third.json"])
    expect(addR.success).toBe(true)
    if (!addR.success) return
    const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "multi-file alice update"])
    expect(commitR.success).toBe(true)
    if (!commitR.success) return

    const historyR = await openR.data.ownerHistory("alice")

    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data.map((commit) => commit.message)).toEqual([
      "multi-file alice update",
      "project-registry create alice/first actor=alice",
    ])
    expect(new Set(historyR.data.map((commit) => commit.sha)).size).toBe(historyR.data.length)
  })

  test("rejects invalid owners before resolving an owner history path", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    for (const owner of ["", ".", "..", ".git", "../alice", "alice/other", "alice\\other", "alice\nother"]) {
      const historyR = await openR.data.ownerHistory(owner)
      expect(historyR.success).toBe(false)
      if (historyR.success) return
      expect(historyR.errorMessage).toContain("owner is not a safe path segment")
    }
  })

  test("rejects malformed revisions at the repository mutation boundary", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const options = (expectedRevision: unknown): ProjectRepositoryMutationOptions =>
      ({ actor: "alice", expectedRevision }) as unknown as ProjectRepositoryMutationOptions

    for (const expectedRevision of [
      undefined,
      null,
      1,
      " ",
      "\t",
      "not-a-revision",
      "A".repeat(40),
      `${"a".repeat(40)} `,
    ]) {
      const result = await openR.data.create(project("invalid", 3000), options(expectedRevision))
      expect(result.success).toBe(false)
    }

    const initialR = await openR.data.create(project("initial", 3000), options(""))
    expect(initialR.success).toBe(true)
    if (!initialR.success) return
    expect(initialR.data.revision).toMatch(/^[0-9a-f]{40}$/)

    for (const expectedRevision of ["", undefined, null, 1, " ", "\t", `${initialR.data.revision} `]) {
      const result = await openR.data.edit(
        { owner: "alice", name: "initial" },
        project("initial", 3001),
        options(expectedRevision),
      )
      expect(result.success).toBe(false)
    }
  })

  test("serializes concurrent changes and rejects stale revisions", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const repository = openR.data
    const changes = await Promise.all([
      repository.create(project("one", 3000), { actor: "alice", expectedRevision: "" }),
      repository.create(project("two", 3001), { actor: "alice", expectedRevision: "" }),
    ])
    expect(changes.filter((result) => result.success)).toHaveLength(1)

    const staleR = await repository.edit({ owner: "alice", name: "one" }, project("one", 3010), {
      actor: "alice",
      expectedRevision: "b".repeat(40),
    })
    expect(staleR.success).toBe(false)
    if (staleR.success) return
    expect(staleR.errorMessage).toContain("revision mismatch")

    const readR = await repository.read()
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.projects.map((item) => item.name)).toEqual(["one"])
  })

  test("distinguishes an absent decision from an explicit unset and persists normalized updates", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const missingR = await openR.data.getUserDefaultDomain("alice")
    expect(missingR.success).toBe(true)
    if (!missingR.success) return
    expect(missingR.data).toEqual({ owner: "alice", domain: undefined, revision: "" })

    const setR = await openR.data.setUserDefaultDomain("alice", "  Example.COM...  ", {
      actor: "alice",
      expectedRevision: "",
    })
    expect(setR.success).toBe(true)
    if (!setR.success) return
    expect(setR.data).toMatchObject({ action: "set", owner: "alice", domain: "example.com", changed: true })
    expect(readFileSync(join(directory, "users", "alice", "default-domain.json"), "utf8")).toBe(
      '{\n  "owner": "alice",\n  "domain": "example.com"\n}\n',
    )

    const sameR = await openR.data.setUserDefaultDomain("alice", "EXAMPLE.COM.", {
      actor: "alice",
      expectedRevision: setR.data.revision,
    })
    expect(sameR.success).toBe(true)
    if (!sameR.success) return
    expect(sameR.data).toMatchObject({
      action: "set",
      domain: "example.com",
      changed: false,
      revision: setR.data.revision,
    })

    const unsetR = await openR.data.setUserDefaultDomain("alice", null, {
      actor: "alice",
      expectedRevision: setR.data.revision,
    })
    expect(unsetR.success).toBe(true)
    if (!unsetR.success) return
    expect(unsetR.data).toMatchObject({ action: "unset", owner: "alice", domain: null, changed: true })

    const reopenedR = await projectRepositoryOpen({ dir: directory })
    expect(reopenedR.success).toBe(true)
    if (!reopenedR.success) return
    const unsetReadR = await reopenedR.data.getUserDefaultDomain("alice")
    expect(unsetReadR.success).toBe(true)
    if (!unsetReadR.success) return
    expect(unsetReadR.data).toMatchObject({ owner: "alice", domain: null, revision: unsetR.data.revision })

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const historyR = await gitStoreRun(gitR.data, ["log", "--format=%s", "--", "users/alice/default-domain.json"])
    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data.trim().split("\n")).toEqual([
      "project-registry unset-default-domain alice actor=alice",
      "project-registry set-default-domain alice actor=alice",
    ])
  })

  test("validates default domains and revision expectations before writing", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    for (const domain of ["", "  ", ".example", "example..com", "-example.com", `${"a".repeat(64)}.com`]) {
      const result = await openR.data.setUserDefaultDomain("alice", domain, { actor: "alice", expectedRevision: "" })
      expect(result.success).toBe(false)
    }

    const invalidOwnerR = await openR.data.setUserDefaultDomain("../alice", "example.com", {
      actor: "alice",
      expectedRevision: "",
    })
    expect(invalidOwnerR.success).toBe(false)

    const setR = await openR.data.setUserDefaultDomain("alice", "example.com", {
      actor: "alice",
      expectedRevision: "",
    })
    expect(setR.success).toBe(true)
    if (!setR.success) return

    const staleR = await openR.data.setUserDefaultDomain("alice", "other.example", {
      actor: "alice",
      expectedRevision: "",
    })
    expect(staleR.success).toBe(false)
    if (staleR.success) return
    expect(staleR.errorMessage).toContain("expectedRevision must be a non-empty string")
  })

  test("recovers dirty user default-domain files with the rest of the worktree", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const setR = await openR.data.setUserDefaultDomain("alice", "example.com", {
      actor: "alice",
      expectedRevision: "",
    })
    expect(setR.success).toBe(true)
    if (!setR.success) return

    const path = join(directory, "users", "alice", "default-domain.json")
    writeFileSync(path, '{\n  "owner": "alice",\n  "domain": "changed.example"\n}\n', "utf8")
    writeFileSync(join(directory, "users", "alice", "untracked.json"), "invalid\n", "utf8")

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, clean: false })

    const readR = await openR.data.getUserDefaultDomain("alice")
    expect(readR.success).toBe(false)

    const recoverR = await openR.data.recover()
    expect(recoverR.success).toBe(true)
    if (!recoverR.success) return
    expect(recoverR.data.ready).toBe(true)
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ owner: "alice", domain: "example.com" })
    expect(existsSync(join(directory, "users", "alice", "untracked.json"))).toBe(false)
  })

  test("serializes concurrent user default-domain changes with expected revisions", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const changes = await Promise.all([
      openR.data.setUserDefaultDomain("alice", "one.example", { actor: "alice", expectedRevision: "" }),
      openR.data.setUserDefaultDomain("alice", "two.example", { actor: "alice", expectedRevision: "" }),
    ])
    expect(changes.filter((result) => result.success)).toHaveLength(1)

    const readR = await openR.data.getUserDefaultDomain("alice")
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.domain === "one.example" || readR.data.domain === "two.example").toBe(true)
  })

  test("forces the daemon author and committer despite inherited Git identity variables", async () => {
    const directory = temporaryRepository()
    const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const
    const inherited = Object.fromEntries(keys.map((key) => [key, Bun.env[key]]))
    Bun.env.GIT_AUTHOR_NAME = "inherited-author"
    Bun.env.GIT_AUTHOR_EMAIL = "inherited-author@example.test"
    Bun.env.GIT_COMMITTER_NAME = "inherited-committer"
    Bun.env.GIT_COMMITTER_EMAIL = "inherited-committer@example.test"

    try {
      const openR = await projectRepositoryOpen({ dir: directory })
      expect(openR.success).toBe(true)
      if (!openR.success) return

      const mutationR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
      expect(mutationR.success).toBe(true)
      if (!mutationR.success) return

      const gitR = await gitStoreOpen({ dir: directory })
      expect(gitR.success).toBe(true)
      if (!gitR.success) return
      const identityR = await gitStoreRun(gitR.data, [
        "show",
        "-s",
        "--format=%an%n%ae%n%cn%n%ce",
        mutationR.data.revision,
      ])
      expect(identityR.success).toBe(true)
      if (!identityR.success) return
      expect(identityR.data.trim().split("\n")).toEqual([
        "project-registry",
        "project-registry@localhost",
        "project-registry",
        "project-registry@localhost",
      ])
    } finally {
      for (const key of keys) {
        const value = inherited[key]
        if (value === undefined) delete Bun.env[key]
        else Bun.env[key] = value
      }
    }
  })

  test("reports push failure separately from a successful local commit", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository(), autoPush: true })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const mutationR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
    expect(mutationR.success).toBe(true)
    if (!mutationR.success) return
    expect(mutationR.data.localCommit.status).toBe("committed")
    expect(mutationR.data.push).toMatchObject({ requested: true, status: "failed" })

    const readR = await openR.data.read()
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.projects).toHaveLength(1)
  })

  test("daemon mutations and reads finish while a slow history push is blocked outside the mutation queue", async () => {
    const directory = temporaryRepository()
    const remotePath = join(temporaryRepository(), "history.git")
    const gitR = await gitStoreOpen({ dir: directory, authorName: "fixture", authorEmail: "fixture@localhost" })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    for (const args of [
      ["init", "--bare", remotePath],
      ["commit", "--allow-empty", "-m", "seed"],
      ["remote", "add", "upstream", remotePath],
      ["push", "--set-upstream", "upstream", "main:release"],
    ])
      expect((await gitStoreRun(gitR.data, args)).success).toBe(true)
    const seedR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    expect(seedR.success).toBe(true)
    if (!seedR.success) return

    const localR = await projectRepositoryOpen({ dir: directory })
    expect(localR.success).toBe(true)
    if (!localR.success) return
    const first = await localR.data.create(project("first", 3001), {
      actor: "alice",
      expectedRevision: seedR.data.trim(),
    })
    expect(first.success).toBe(true)
    if (!first.success) return

    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    const openR = await projectRepositoryOpen(
      { dir: directory, autoPush: true, asyncPush: true },
      {
        pushRun: async (store, args) => {
          if (args[0] === "push") {
            entered.resolve()
            await release.promise
          }
          const result = await gitStoreRun(store, args)
          if (args[0] === "ls-remote") finished.resolve()
          return result
        },
      },
    )
    expect(openR.success).toBe(true)
    if (!openR.success) return
    const repository = openR.data
    // No new request: startup must discover and push the offline commit above.
    repository.historyPush?.start()
    try {
      await entered.promise
      const second = await repository.create(project("second", 3002), {
        actor: "alice",
        expectedRevision: first.data.revision,
      })
      expect(second).toMatchObject({ success: true, data: { push: { status: "queued" } } })
      if (!second.success) return
      const domain = await repository.setUserDefaultDomain("alice", "example.com", {
        actor: "alice",
        expectedRevision: second.data.revision,
      })
      expect(domain).toMatchObject({ success: true, data: { push: { status: "queued" } } })
      const read = await repository.read()
      expect(read).toMatchObject({
        success: true,
        data: { projects: expect.arrayContaining([expect.objectContaining({ name: "second" })]) },
      })
      expect(repository.historyPush?.status().inFlight).toBe(true)
      const aliasR = await projectRepositoryOpen({ dir: directory, autoPush: true, asyncPush: true })
      expect(aliasR.success && aliasR.data.historyPush).toBe(repository.historyPush)
    } finally {
      repository.historyPush?.stop()
      release.resolve()
      await finished.promise
    }
  })

  test("pushes to a non-origin upstream remote and reports the pushed revision", async () => {
    const directory = temporaryRepository()
    const remoteDirectory = temporaryRepository()
    const wrongRemoteDirectory = temporaryRepository()
    const remoteStoreR = await gitStoreOpen({ dir: remoteDirectory })
    expect(remoteStoreR.success).toBe(true)
    if (!remoteStoreR.success) return

    const remotePath = join(remoteDirectory, "upstream.git")
    const wrongRemotePath = join(wrongRemoteDirectory, "origin.git")
    const initRemoteR = await gitStoreRun(remoteStoreR.data, ["init", "--bare", remotePath])
    expect(initRemoteR.success).toBe(true)
    const initWrongRemoteR = await gitStoreRun(remoteStoreR.data, ["init", "--bare", wrongRemotePath])
    expect(initWrongRemoteR.success).toBe(true)

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const seedR = await gitStoreWrite(gitR.data, "projects/alice/seed.json", project("seed", 3000), "seed")
    expect(seedR.success).toBe(true)
    const remoteAddR = await gitStoreRun(gitR.data, ["remote", "add", "upstream", remotePath])
    expect(remoteAddR.success).toBe(true)
    const wrongRemoteAddR = await gitStoreRun(gitR.data, ["remote", "add", "origin", wrongRemotePath])
    expect(wrongRemoteAddR.success).toBe(true)
    const initialPushR = await gitStoreRun(gitR.data, ["push", "--set-upstream", "upstream", "main:release"])
    expect(initialPushR.success).toBe(true)
    const pushDefaultR = await gitStoreRun(gitR.data, ["config", "remote.pushDefault", "origin"])
    expect(pushDefaultR.success).toBe(true)

    const openR = await projectRepositoryOpen({ dir: directory, autoPush: true })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const mutationR = await openR.data.create(project("catalog", 3001), {
      actor: "alice",
      expectedRevision: seedR.success ? seedR.data.trim() : "",
    })
    expect(mutationR.success).toBe(true)
    if (!mutationR.success) return
    expect(mutationR.data.push).toMatchObject({ requested: true, status: "pushed" })

    const remoteHeadR = await gitStoreRun(remoteStoreR.data, [
      "--git-dir",
      remotePath,
      "rev-parse",
      "refs/heads/release",
    ])
    expect(remoteHeadR.success).toBe(true)
    if (!remoteHeadR.success) return
    expect(remoteHeadR.data.trim()).toBe(mutationR.data.revision)
  })

  test("marks a clean malformed registry unready and identifies its path", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const gitR = await gitStoreOpen({
      dir: directory,
      authorName: "project-registry",
      authorEmail: "project-registry@localhost",
    })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return

    const invalidPath = join(directory, "projects", "alice", "broken.json")
    mkdirSync(join(directory, "projects", "alice"), { recursive: true })
    writeFileSync(invalidPath, "{ invalid json\n", "utf8")
    const addR = await gitStoreRun(gitR.data, ["add", "--", "projects/alice/broken.json"])
    expect(addR.success).toBe(true)
    const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "manual invalid record"])
    expect(commitR.success).toBe(true)

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, clean: true })
    expect(readinessR.data.reason).toContain("broken.json")

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)
    if (readR.success) return
    expect(readR.errorMessage).toContain("broken.json")
  })

  test("marks a clean colliding registry unready", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const firstR = await gitStoreWrite(gitR.data, "projects/alice/one.json", project("one", 3000), "seed one")
    const secondR = await gitStoreWrite(gitR.data, "projects/alice/two.json", project("two", 3000), "seed two")
    expect(firstR.success).toBe(true)
    expect(secondR.success).toBe(true)

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, clean: true })
    expect(readinessR.data.reason).toContain("active port collision")
  })

  test("does not report readiness for an ignored invalid project file", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    writeFileSync(join(directory, ".gitignore"), "projects/alice/ignored.json\n", "utf8")
    const addR = await gitStoreRun(gitR.data, ["add", ".gitignore"])
    expect(addR.success).toBe(true)
    const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "ignore invalid record"])
    expect(commitR.success).toBe(true)

    const ignoredPath = join(directory, "projects", "alice", "ignored.json")
    mkdirSync(join(directory, "projects", "alice"), { recursive: true })
    writeFileSync(ignoredPath, "{ invalid json\n", "utf8")

    const statusR = await gitStoreRun(gitR.data, ["status", "--porcelain", "--untracked-files=all"])
    expect(statusR.success).toBe(true)
    if (!statusR.success) return
    expect(statusR.data.trim()).toBe("")

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, clean: true })
    expect(readinessR.data.reason).toContain("ignored.json")
  })

  test("rejects a valid ignored project file instead of reading it into the registry", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    writeFileSync(join(directory, ".gitignore"), "projects/alice/ignored.json\n", "utf8")
    const addR = await gitStoreRun(gitR.data, ["add", ".gitignore"])
    expect(addR.success).toBe(true)
    const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "ignore valid record"])
    expect(commitR.success).toBe(true)

    const ignoredPath = join(directory, "projects", "alice", "ignored.json")
    mkdirSync(join(directory, "projects", "alice"), { recursive: true })
    writeFileSync(ignoredPath, `${JSON.stringify(project("ignored", 3000))}\n`, "utf8")

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, clean: true })
    expect(readinessR.data.reason).toContain("not tracked by Git")

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)
    if (readR.success) return
    expect(readR.errorMessage).toContain("not tracked by Git")
  })

  test("rejects reads, readiness, and mutations after the configured branch drifts", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const createR = await openR.data.create(project("seed", 3000), { actor: "alice", expectedRevision: "" })
    expect(createR.success).toBe(true)
    if (!createR.success) return

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const beforeR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    expect(beforeR.success).toBe(true)
    if (!beforeR.success) return
    const checkoutR = await gitStoreRun(gitR.data, ["checkout", "-b", "other"])
    expect(checkoutR.success).toBe(true)
    if (!checkoutR.success) return

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)
    if (readR.success) return
    expect(readR.errorMessage).toContain("does not match configured branch")

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(false)
    if (readinessR.success) return
    expect(readinessR.errorMessage).toContain("does not match configured branch")

    const mutationR = await openR.data.create(project("new", 3001), {
      actor: "alice",
      expectedRevision: beforeR.success ? beforeR.data.trim() : "",
    })
    expect(mutationR.success).toBe(false)
    if (mutationR.success) return
    expect(mutationR.errorMessage).toContain("does not match configured branch")

    const afterR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    expect(afterR.success).toBe(true)
    if (!afterR.success) return
    expect(afterR.data.trim()).toBe(beforeR.data.trim())
  })

  test("rejects history delimiter and control characters in actors", async () => {
    const openR = await projectRepositoryOpen({ dir: temporaryRepository() })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const sanitizedR = await openR.data.create(project("sanitized", 3000), {
      actor: "alice\nadmin",
      expectedRevision: "",
    })
    expect(sanitizedR.success).toBe(true)
    if (!sanitizedR.success) return

    const invalidR = await openR.data.create(project("invalid", 3001), {
      actor: "alice\u001fadmin",
      expectedRevision: sanitizedR.success ? sanitizedR.data.revision : "",
    })
    expect(invalidR.success).toBe(false)
    if (invalidR.success) return
    expect(invalidR.errorMessage).toContain("control characters")

    const historyR = await openR.data.history({ owner: "alice", name: "sanitized" })
    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data[0]?.message).toBe("project-registry create alice/sanitized actor=alice admin")
  })

  test("starts unready when dirty and recovers the worktree from HEAD", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const createR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
    expect(createR.success).toBe(true)
    if (!createR.success) return

    const remoteDirectory = temporaryRepository()
    const remoteStoreR = await gitStoreOpen({ dir: remoteDirectory })
    expect(remoteStoreR.success).toBe(true)
    if (!remoteStoreR.success) return
    const remotePath = join(remoteDirectory, "upstream.git")
    const initRemoteR = await gitStoreRun(remoteStoreR.data, ["init", "--bare", remotePath])
    expect(initRemoteR.success).toBe(true)
    if (!initRemoteR.success) return
    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const remoteAddR = await gitStoreRun(gitR.data, ["remote", "add", "upstream", remotePath])
    expect(remoteAddR.success).toBe(true)
    const pushR = await gitStoreRun(gitR.data, ["push", "--set-upstream", "upstream", "main"])
    expect(pushR.success).toBe(true)

    const beforeHeadR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    const beforeBranchR = await gitStoreRun(gitR.data, ["branch", "--show-current"])
    const beforeRemoteR = await gitStoreRun(gitR.data, ["config", "--get", "remote.upstream.url"])
    expect(beforeHeadR.success).toBe(true)
    expect(beforeBranchR.success).toBe(true)
    expect(beforeRemoteR.success).toBe(true)
    if (!beforeHeadR.success || !beforeBranchR.success || !beforeRemoteR.success) return

    const path = join(directory, "projects", "alice", "catalog.json")
    writeFileSync(path, `${JSON.stringify(project("catalog", 3010))}\n`, "utf8")
    writeFileSync(join(directory, "untracked.txt"), "dirty\n", "utf8")
    writeFileSync(join(directory, "projects", "alice", "untracked.json"), "{ invalid json\n", "utf8")
    writeFileSync(join(directory, ".gitignore"), "projects/alice/ignored.json\n", "utf8")
    writeFileSync(join(directory, "projects", "alice", "ignored.json"), "{ invalid json\n", "utf8")

    const readinessR = await openR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data.ready).toBe(false)

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)

    const recoverR = await openR.data.recover()
    expect(recoverR.success).toBe(true)
    if (!recoverR.success) return
    expect(recoverR.data.ready).toBe(true)
    expect(existsSync(join(directory, "projects", "alice", "untracked.json"))).toBe(false)
    expect(existsSync(join(directory, "projects", "alice", "ignored.json"))).toBe(false)
    expect(existsSync(join(directory, ".gitignore"))).toBe(false)

    const afterHeadR = await gitStoreRun(gitR.data, ["rev-parse", "HEAD"])
    const afterBranchR = await gitStoreRun(gitR.data, ["branch", "--show-current"])
    const afterRemoteR = await gitStoreRun(gitR.data, ["config", "--get", "remote.upstream.url"])
    expect(afterHeadR.success).toBe(true)
    expect(afterBranchR.success).toBe(true)
    expect(afterRemoteR.success).toBe(true)
    if (!afterHeadR.success || !afterBranchR.success || !afterRemoteR.success) return
    expect(afterHeadR.data.trim()).toBe(beforeHeadR.data.trim())
    expect(afterBranchR.data.trim()).toBe(beforeBranchR.data.trim())
    expect(afterRemoteR.data.trim()).toBe(beforeRemoteR.data.trim())

    const historyR = await openR.data.history({ owner: "alice", name: "catalog" })
    expect(historyR.success).toBe(true)
    if (!historyR.success) return
    expect(historyR.data).toHaveLength(1)

    const recoveredR = await openR.data.get({ owner: "alice", name: "catalog" })
    expect(recoveredR.success).toBe(true)
    if (!recoveredR.success) return
    const recoveredService = recoveredR.data.project.services.find(
      (service): service is Exclude<typeof service, string> => typeof service !== "string",
    )
    expect(recoveredService?.caddy?.port).toBe(3000)
  })

  test("rejects project divergence hidden by assume-unchanged and skip-worktree, then recovers it", async () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const directory = temporaryRepository()
      const openR = await projectRepositoryOpen({ dir: directory })
      expect(openR.success).toBe(true)
      if (!openR.success) return

      const createR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
      expect(createR.success).toBe(true)
      if (!createR.success) return

      const gitR = await gitStoreOpen({ dir: directory })
      expect(gitR.success).toBe(true)
      if (!gitR.success) return
      const projectPath = "projects/alice/catalog.json"
      const flagR = await gitStoreRun(gitR.data, ["update-index", flag, "--", projectPath])
      expect(flagR.success).toBe(true)
      writeFileSync(join(directory, projectPath), `${JSON.stringify(project("catalog", 3010))}\n`, "utf8")

      const statusR = await gitStoreRun(gitR.data, ["status", "--porcelain", "--untracked-files=all"])
      expect(statusR.success).toBe(true)
      if (!statusR.success) return
      expect(statusR.data.trim()).toBe("")

      const readinessR = await openR.data.readiness()
      expect(readinessR.success).toBe(true)
      if (!readinessR.success) return
      expect(readinessR.data).toMatchObject({ ready: false, clean: true })
      expect(readinessR.data.reason).toContain("tracked project file diverges from HEAD")

      const readR = await openR.data.read()
      expect(readR.success).toBe(false)
      if (readR.success) return
      expect(readR.errorMessage).toContain("tracked project file diverges from HEAD")

      const recoverR = await openR.data.recover()
      expect(recoverR.success).toBe(true)
      if (!recoverR.success) return
      expect(recoverR.data.ready).toBe(true)
      expect(JSON.parse(readFileSync(join(directory, projectPath), "utf8"))).toMatchObject({
        schemaVersion: 2,
        services: [{ id: "default", caddy: { port: 3000 } }],
      })

      const flagsR = await gitStoreRun(gitR.data, ["ls-files", "-v", "--", projectPath])
      expect(flagsR.success).toBe(true)
      if (!flagsR.success) return
      expect(flagsR.data.trim().slice(0, 1)).toBe("H")
    }
  })

  test("reads multiple projects through one content check and still rejects hidden divergence", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    let expectedRevision = ""
    for (let index = 0; index < 5; index += 1) {
      const createR = await openR.data.create(project(`catalog-${index}`, 3000 + index), {
        actor: "alice",
        expectedRevision,
      })
      expect(createR.success).toBe(true)
      if (!createR.success) return
      expectedRevision = createR.data.revision
    }

    const readR = await openR.data.read()
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.projects).toHaveLength(5)

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const projectPath = "projects/alice/catalog-2.json"
    const flagR = await gitStoreRun(gitR.data, ["update-index", "--assume-unchanged", "--", projectPath])
    expect(flagR.success).toBe(true)
    if (!flagR.success) return
    writeFileSync(join(directory, projectPath), `${JSON.stringify(project("catalog-2", 3010))}\n`, "utf8")

    const statusR = await gitStoreRun(gitR.data, ["status", "--porcelain", "--untracked-files=all"])
    expect(statusR.success).toBe(true)
    if (!statusR.success) return
    expect(statusR.data.trim()).toBe("")

    const hiddenR = await openR.data.read()
    expect(hiddenR.success).toBe(false)
    if (hiddenR.success) return
    expect(hiddenR.errorMessage).toContain(`${projectPath}: tracked project file diverges from HEAD`)

    const unflagR = await gitStoreRun(gitR.data, ["update-index", "--no-assume-unchanged", "--", projectPath])
    expect(unflagR.success).toBe(true)
    if (!unflagR.success) return
    const recoverR = await openR.data.recover()
    expect(recoverR.success).toBe(true)
    if (!recoverR.success) return
    expect(recoverR.data.ready).toBe(true)

    const recoveredR = await openR.data.read()
    expect(recoveredR.success).toBe(true)
    if (!recoveredR.success) return
    expect(recoveredR.data.projects).toHaveLength(5)
  })

  test("edits and deletes flagged projects through real Git", async () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const directory = temporaryRepository()
      const openR = await projectRepositoryOpen({ dir: directory })
      expect(openR.success).toBe(true)
      if (!openR.success) return

      const createR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
      expect(createR.success).toBe(true)
      if (!createR.success) return

      const gitR = await gitStoreOpen({ dir: directory })
      expect(gitR.success).toBe(true)
      if (!gitR.success) return
      const projectPath = "projects/alice/catalog.json"

      const editFlagR = await gitStoreRun(gitR.data, ["update-index", flag, "--", projectPath])
      expect(editFlagR.success).toBe(true)
      if (!editFlagR.success) return

      const editR = await openR.data.edit({ owner: "alice", name: "catalog" }, project("catalog", 3001), {
        actor: "alice",
        expectedRevision: createR.data.revision,
      })
      expect(editR.success).toBe(true)
      if (!editR.success) return
      expect(JSON.parse(readFileSync(join(directory, projectPath), "utf8"))).toMatchObject({
        schemaVersion: 2,
        services: [{ id: "default", caddy: { port: 3001 } }],
      })

      const deleteFlagR = await gitStoreRun(gitR.data, ["update-index", flag, "--", projectPath])
      expect(deleteFlagR.success).toBe(true)
      if (!deleteFlagR.success) return

      const deleteR = await openR.data.delete(
        { owner: "alice", name: "catalog" },
        { actor: "alice", expectedRevision: editR.data.revision },
      )
      expect(deleteR.success).toBe(true)
      if (!deleteR.success) return
      expect(existsSync(join(directory, projectPath))).toBe(false)
    }
  })

  test("rejects hidden divergence on a non-project tracked file, then recovers it", async () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const directory = temporaryRepository()
      const openR = await projectRepositoryOpen({ dir: directory })
      expect(openR.success).toBe(true)
      if (!openR.success) return

      const createR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
      expect(createR.success).toBe(true)
      if (!createR.success) return

      const gitR = await gitStoreOpen({ dir: directory })
      expect(gitR.success).toBe(true)
      if (!gitR.success) return
      const trackedPath = "README.md"
      writeFileSync(join(directory, trackedPath), "before\n", "utf8")
      const addR = await gitStoreRun(gitR.data, ["add", "--", trackedPath])
      expect(addR.success).toBe(true)
      if (!addR.success) return
      const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "add tracked non-project file"])
      expect(commitR.success).toBe(true)
      if (!commitR.success) return

      const flagR = await gitStoreRun(gitR.data, ["update-index", flag, "--", trackedPath])
      expect(flagR.success).toBe(true)
      if (!flagR.success) return
      writeFileSync(join(directory, trackedPath), "after\n", "utf8")

      const statusR = await gitStoreRun(gitR.data, ["status", "--porcelain", "--untracked-files=all"])
      expect(statusR.success).toBe(true)
      if (!statusR.success) return
      expect(statusR.data.trim()).toBe("")

      const readinessR = await openR.data.readiness()
      expect(readinessR.success).toBe(true)
      if (!readinessR.success) return
      expect(readinessR.data).toMatchObject({ ready: false, clean: true })
      expect(readinessR.data.reason).toContain("tracked file diverges from HEAD")

      const recoverR = await openR.data.recover()
      expect(recoverR.success).toBe(true)
      if (!recoverR.success) return
      expect(recoverR.data.ready).toBe(true)
      expect(readFileSync(join(directory, trackedPath), "utf8")).toBe("before\n")

      const flagsR = await gitStoreRun(gitR.data, ["ls-files", "-v", "--", trackedPath])
      expect(flagsR.success).toBe(true)
      if (!flagsR.success) return
      expect(flagsR.data.trim().slice(0, 1)).toBe("H")
    }
  })

  test("rejects committed symlinks anywhere beneath projects", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const createR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
    expect(createR.success).toBe(true)
    if (!createR.success) return

    const outside = temporaryRepository()
    const target = join(outside, "outside.json")
    writeFileSync(target, "outside\n", "utf8")
    const link = join(directory, "projects", "alice", "linked.json")
    symlinkSync(target, link)

    const gitR = await gitStoreOpen({ dir: directory })
    expect(gitR.success).toBe(true)
    if (!gitR.success) return
    const addR = await gitStoreRun(gitR.data, ["add", "--", "projects/alice/linked.json"])
    expect(addR.success).toBe(true)
    const commitR = await gitStoreRun(gitR.data, ["commit", "-m", "add symlink"])
    expect(commitR.success).toBe(true)

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)
    if (readR.success) return
    expect(readR.errorMessage).toContain("symbolic links")
  })

  test("rejects untracked symlink directories before reads or mutations", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const outside = temporaryRepository()
    const link = join(directory, "projects")
    symlinkSync(outside, link, "dir")

    const readR = await openR.data.read()
    expect(readR.success).toBe(false)
    if (readR.success) return
    expect(readR.errorMessage).toContain("symbolic links")

    const mutationR = await openR.data.create(project("catalog", 3000), { actor: "alice", expectedRevision: "" })
    expect(mutationR.success).toBe(false)
    if (mutationR.success) return
    expect(mutationR.errorMessage).toContain("symbolic links")

    const recoverR = await openR.data.recover()
    expect(recoverR.success).toBe(false)
    if (recoverR.success) return
    expect(recoverR.errorMessage).toContain("symbolic links")
  })

  test("does not write through a symlink outside the real worktree", async () => {
    const directory = temporaryRepository()
    const openR = await projectRepositoryOpen({ dir: directory })
    expect(openR.success).toBe(true)
    if (!openR.success) return

    const outside = temporaryRepository()
    symlinkSync(outside, join(directory, "projects"), "dir")
    const outsideProject = join(outside, "alice", "escape.json")

    const mutationR = await openR.data.create(project("escape", 3000), { actor: "alice", expectedRevision: "" })
    expect(mutationR.success).toBe(false)
    expect(existsSync(outsideProject)).toBe(false)
  })

  test("serializes mutations opened through real and symlink worktree aliases", async () => {
    const directory = temporaryRepository()
    const alias = `${directory}-alias`
    symlinkSync(directory, alias, "dir")
    directories.push(alias)

    const realR = await projectRepositoryOpen({ dir: directory })
    const aliasR = await projectRepositoryOpen({ dir: alias })
    expect(realR.success).toBe(true)
    expect(aliasR.success).toBe(true)
    if (!realR.success || !aliasR.success) return

    const changes = await Promise.all([
      realR.data.create(project("one", 3000), { actor: "alice", expectedRevision: "" }),
      aliasR.data.create(project("two", 3001), { actor: "alice", expectedRevision: "" }),
    ])
    expect(changes.filter((result) => result.success)).toHaveLength(1)

    const readR = await realR.data.read()
    expect(readR.success).toBe(true)
    if (!readR.success) return
    expect(readR.data.projects.map((item) => item.name)).toEqual(["one"])
  })
})
