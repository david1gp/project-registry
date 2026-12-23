import { describe, expect, test } from "bun:test"
import type { GitStoreCommitInfo } from "#git-store"
import { createResult, createResultError, type Result } from "#result"
import type { Actor } from "../access/Actor.js"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { Role } from "../access/Role.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import type { ProjectRepositoryTransaction } from "../project-store/ProjectRepositoryTransaction.js"
import type { Project } from "./Project.js"
import type { ProjectMutationOptions } from "./ProjectMutationOptions.js"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"
import { projectCreate } from "./projectCreate.js"
import { projectDelete } from "./projectDelete.js"
import { projectEdit } from "./projectEdit.js"
import { projectGetUseCase } from "./projectGetUseCase.js"
import { projectHistory } from "./projectHistory.js"
import type { ProjectKey } from "./projectKey.js"
import { projectListUseCase } from "./projectListUseCase.js"
import { projectMigrate } from "./projectMigrate.js"
import { projectMove } from "./projectMove.js"
import { projectOrganize } from "./projectOrganize.js"
import { projectServiceDelete } from "./projectServiceDelete.js"

const currentRevision = "a".repeat(40)
const staleRevision = "b".repeat(40)
const nextRevision = "c".repeat(40)

type RepositoryFake = ProjectRepository & {
  calls: {
    create: { project: unknown; options: ProjectMutationOptions & { actor: string } }[]
    edit: { key: ProjectKey; project: unknown; options: ProjectMutationOptions & { actor: string } }[]
    delete: { key: ProjectKey; options: ProjectMutationOptions & { actor: string } }[]
    transact: { options: { actor: string; expectedRevision: string; writes: unknown[]; removals: ProjectKey[] } }[]
    history: { key: ProjectKey | undefined; limit: number | undefined }[]
    ownerHistory: { owner: string; limit: number | undefined }[]
  }
  revision: string
  projects: Project[]
  readResult?: Result<{ projects: Project[]; revision: string }>
  getResult?: Result<{ project: Project; revision: string }>
  mutationResult?: Result<ProjectRepositoryMutation>
  transactionResult?: Result<ProjectRepositoryTransaction>
  historyResult?: Result<GitStoreCommitInfo[]>
}

function project(owner: string, name: string, port?: number, disabled = false): Project {
  return {
    schemaVersion: 1,
    owner,
    name,
    order: Number.MAX_SAFE_INTEGER,
    services: [],
    labels: {},
    ...(port === undefined
      ? {}
      : {
          caddy: {
            port,
            domains: [`${name}.${owner}.example`],
            path: "",
            access: "external" as const,
            kind: "proxy" as const,
            docs: true,
            browse: false,
            headerUp: {},
            disabled,
            denyDotfiles: false,
            spa: false,
          },
        }),
  }
}

function mutation(action: ProjectRepositoryMutation["action"], key: ProjectKey): ProjectRepositoryMutation {
  return {
    action,
    key,
    changed: true,
    revision: nextRevision,
    localCommit: { status: "committed", revision: nextRevision },
    push: { requested: true, status: "failed", errorMessage: "push unavailable" },
  }
}

function repositoryCreate(initialProjects: Project[] = []): RepositoryFake {
  const repository = {} as RepositoryFake
  repository.projects = [...initialProjects]
  repository.revision = currentRevision
  repository.calls = { create: [], edit: [], delete: [], transact: [], history: [], ownerHistory: [] }
  repository.read = async () => {
    if (repository.readResult !== undefined) return repository.readResult
    return createResult({ projects: repository.projects, revision: repository.revision })
  }
  repository.get = async (key) => {
    if (repository.getResult !== undefined) return repository.getResult
    const found = repository.projects.find((item) => item.owner === key.owner && item.name === key.name)
    if (!found) return createResultError("fakeGet", "project not found")
    return createResult({ project: found, revision: repository.revision })
  }
  repository.getUserDefaultDomain = async () => createResultError("fakeUserDefaultDomainGet", "not implemented")
  repository.create = async (newProject, options) => {
    repository.calls.create.push({ project: newProject, options })
    if (repository.mutationResult !== undefined) return repository.mutationResult
    const value = newProject as Project
    repository.projects.push(value)
    return createResult(mutation("create", value))
  }
  repository.edit = async (key, newProject, options) => {
    repository.calls.edit.push({ key, project: newProject, options })
    if (repository.mutationResult !== undefined) return repository.mutationResult
    const index = repository.projects.findIndex((item) => item.owner === key.owner && item.name === key.name)
    if (index < 0) return createResultError("fakeEdit", "project not found")
    repository.projects[index] = newProject as Project
    return createResult(mutation("edit", key))
  }
  repository.delete = async (key, options) => {
    repository.calls.delete.push({ key, options })
    if (repository.mutationResult !== undefined) return repository.mutationResult
    const index = repository.projects.findIndex((item) => item.owner === key.owner && item.name === key.name)
    if (index < 0) return createResultError("fakeDelete", "project not found")
    repository.projects.splice(index, 1)
    return createResult(mutation("delete", key))
  }
  repository.transact = async (options) => {
    repository.calls.transact.push({ options })
    if (repository.transactionResult !== undefined) return repository.transactionResult
    const removals = new Set(options.removals.map((key) => `${key.owner}/${key.name}`))
    repository.projects = repository.projects.filter((item) => !removals.has(`${item.owner}/${item.name}`))
    repository.projects.push(...(options.writes as Project[]))
    return createResult({
      action: "transaction",
      key: { owner: "alice", name: "transaction" },
      changed: true,
      revision: nextRevision,
      localCommit: { status: "committed", revision: nextRevision },
      push: { requested: false, status: "not-requested" },
      written: [],
      removed: [],
    })
  }
  repository.setUserDefaultDomain = async () => createResultError("fakeUserDefaultDomainSet", "not implemented")
  repository.history = async (key, limit) => {
    repository.calls.history.push({ key, limit })
    if (repository.historyResult !== undefined) return repository.historyResult
    return createResult([])
  }
  repository.ownerHistory = async (owner, limit) => {
    repository.calls.ownerHistory.push({ owner, limit })
    if (repository.historyResult !== undefined) return repository.historyResult
    return createResult([])
  }
  repository.readiness = async () => createResult({ ready: true, clean: true, revision: repository.revision })
  repository.recover = async () => createResult({ ready: true, clean: true, revision: repository.revision })
  return repository
}

type AccessFake = ProjectAccess & {
  ownerCalls: string[]
  actorCalls: number
  actorResult?: Result<Actor>
  ownerResult?: Result<Role | "shared-member" | "reader-all" | "writer-all" | undefined>
}

function accessCreate(
  actor: Actor,
  ownerRoles: Record<string, Role | "shared-member" | "reader-all" | "writer-all" | undefined> = {},
): AccessFake {
  const access: AccessFake = {
    ownerCalls: [] as string[],
    actorCalls: 0,
    actorResolve: async (): Promise<Result<Actor>> => {
      access.actorCalls += 1
      return access.actorResult ?? createResult(actor)
    },
    ownerRoleResolve: async (
      owner: string,
    ): Promise<Result<Role | "shared-member" | "reader-all" | "writer-all" | undefined>> => {
      access.ownerCalls.push(owner)
      return access.ownerResult ?? createResult(ownerRoles[owner])
    },
  }
  return access
}

function useCaseOptions(repository: RepositoryFake, access: ProjectAccess, portRange?: { from: number; to: number }) {
  return { repository, access, portRange } satisfies ProjectUseCaseOptions
}

describe("project move", () => {
  test.each([
    ["david", "shared", true],
    ["leo", "shared", false],
    ["leo", "david", false],
  ] as const)(
    "legacy private apex claims only move within the same zone authority (%s -> %s)",
    async (fromOwner, toOwner, moves) => {
      const source = project(fromOwner, "services", 3000)
      source.caddy!.domains = ["wonder1.de", "projects.wonder1.de"]
      source.caddy!.networkVisibility = "private"
      const repository = repositoryCreate([source])
      const access = accessCreate(
        { subject: null, username: fromOwner, role: "own" },
        { [fromOwner]: "own", [toOwner]: "shared-member" },
      )
      const result = await projectMove(
        useCaseOptions(repository, access),
        { owner: fromOwner, name: "services" },
        toOwner,
        undefined,
        { expectedRevision: currentRevision },
      )
      expect(result.success).toBe(moves)
      expect(repository.calls.transact).toHaveLength(moves ? 1 : 0)
    },
  )

  test("rewrites sourcePath and moves in one transaction without self collision", async () => {
    const source = project("alice", "site", 3000)
    source.labels = { sourcePath: "/old/site" }
    const repository = repositoryCreate([source])
    const access = accessCreate(
      { subject: null, username: "alice", role: "own" },
      { alice: "own", shared: "shared-member" },
    )
    const result = await projectMove(
      useCaseOptions(repository, access),
      { owner: "alice", name: "site" },
      "shared",
      { from: "/old/", to: "/new/" },
      { expectedRevision: currentRevision },
    )
    expect(result.success).toBe(true)
    expect(repository.calls.transact).toHaveLength(1)
    expect(repository.calls.transact[0]!.options).toMatchObject({
      expectedRevision: currentRevision,
      removals: [{ owner: "alice", name: "site" }],
      writes: [{ owner: "shared", name: "site", labels: { sourcePath: "/new/site" } }],
    })
  })
  test("rejects an existing target without a transaction", async () => {
    const repository = repositoryCreate([project("alice", "site"), project("shared", "site")])
    const access = accessCreate(
      { subject: null, username: "alice", role: "own" },
      { alice: "own", shared: "shared-member" },
    )
    const result = await projectMove(
      useCaseOptions(repository, access),
      { owner: "alice", name: "site" },
      "shared",
      undefined,
      { expectedRevision: currentRevision },
    )
    expect(result.success).toBe(false)
    expect(repository.calls.transact).toHaveLength(0)
  })
  test("rejects an actor without destination access", async () => {
    const repository = repositoryCreate([project("alice", "site")])
    const access = accessCreate({ subject: null, username: "alice", role: "own" }, { alice: "own" })
    const result = await projectMove(
      useCaseOptions(repository, access),
      { owner: "alice", name: "site" },
      "shared",
      undefined,
      { expectedRevision: currentRevision },
    )
    expect(result.success).toBe(false)
    expect(repository.calls.transact).toHaveLength(0)
  })
})

describe("project use cases", () => {
  test("label-only edit keeps stored pagesDomains and owner/name", async () => {
    const pagesDomains = [
      { hostname: "freewebkatalog.contentoren.de", pagesProject: "freewebkatalog", purpose: "primary" as const },
    ]
    const stored = projectMigrate({
      schemaVersion: 2,
      owner: "shared",
      name: "freewebkatalog",
      services: [],
      pagesDomains,
    })
    if (!stored.success) throw new Error(stored.errorMessage)
    const repository = repositoryCreate([stored.data])
    const access = accessCreate(
      { subject: "alice-subject", username: "alice", role: "own" },
      { shared: "shared-member" },
    )

    const result = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "shared", name: "freewebkatalog" },
      { labels: { team: "web" } },
      { expectedRevision: currentRevision },
    )

    expect(result.success).toBe(true)
    expect(repository.calls.edit[0]?.project).toMatchObject({
      owner: "shared",
      name: "freewebkatalog",
      labels: { team: "web" },
      pagesDomains,
    })
  })

  test("default list includes shared membership but not another user's private projects", async () => {
    const repository = repositoryCreate([
      project("alice", "mine"),
      project("shared", "team"),
      project("bob", "private"),
    ])
    const actor = { subject: null, username: "alice", role: "own" as const }
    const access: ProjectAccess = {
      actorResolve: async () => createResult(actor),
      ownerRoleResolve: async (owner) => createResult(owner === "shared" ? "shared-member" : "own"),
    }
    const listed = await projectListUseCase(useCaseOptions(repository, access))
    expect(listed.success).toBe(true)
    if (!listed.success) return
    expect(listed.data.projects.map((item) => item.owner).sort()).toEqual(["alice", "shared"])
    expect((await projectListUseCase(useCaseOptions(repository, access), { owner: "shared" })).success).toBe(true)
    expect((await projectListUseCase(useCaseOptions(repository, access), { owner: "bob" })).success).toBe(false)
  })

  test("lists only projects visible under current owner roles and returns the registry revision", async () => {
    const repository = repositoryCreate([
      project("carol", "superadmin-project", 3002),
      project("bob", "admin-project", 3001),
      project("alice", "own-project", 3000),
    ])
    const access = accessCreate(
      { subject: "admin-subject", username: "alice", role: "admin" },
      { alice: "own", bob: "admin", carol: "superadmin" },
    )

    const result = await projectListUseCase(useCaseOptions(repository, access))

    expect(result).toMatchObject({
      success: true,
      data: { revision: currentRevision, projects: [{ owner: "bob" }, { owner: "alice" }] },
    })
    expect(access.ownerCalls).toEqual(["alice", "carol", "bob"])
  })

  test("enforces own, admin, and superadmin project boundaries for targeted reads", async () => {
    const repository = repositoryCreate([project("alice", "mine"), project("bob", "other")])
    const ownAccess = accessCreate({ subject: "own-subject", username: "alice", role: "own" }, { bob: "own" })
    const ownResult = await projectListUseCase(useCaseOptions(repository, ownAccess), { owner: "bob" })
    expect(ownResult.success).toBe(false)

    const adminAccess = accessCreate({ subject: "admin-subject", username: "alice", role: "admin" }, { bob: "admin" })
    const adminResult = await projectGetUseCase(useCaseOptions(repository, adminAccess), {
      owner: "bob",
      name: "other",
    })
    expect(adminResult.success).toBe(true)

    const superadminAccess = accessCreate(
      { subject: "superadmin-subject", username: "root", role: "superadmin" },
      { orphan: undefined },
    )
    const superadminResult = await projectGetUseCase(useCaseOptions(repository, superadminAccess), {
      owner: "orphan",
      name: "missing",
    })
    expect(superadminResult.success).toBe(false)
    if (superadminResult.success) return
    expect(superadminResult.errorMessage).toBe("project not found")
  })

  test("propagates access and repository failures for get and list", async () => {
    const repository = repositoryCreate([project("alice", "catalog")])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    access.ownerResult = createResultError("ownerRoleResolve", "role directory unavailable")

    const accessFailure = await projectGetUseCase(useCaseOptions(repository, access), {
      owner: "alice",
      name: "catalog",
    })
    expect(accessFailure).toMatchObject({ success: false, errorMessage: "role directory unavailable" })

    access.ownerResult = undefined
    repository.readResult = createResultError("fakeRead", "repository unavailable")
    const repositoryFailure = await projectListUseCase(useCaseOptions(repository, access))
    expect(repositoryFailure).toMatchObject({ success: false, errorMessage: "repository unavailable" })
  })

  test("creates a normalized project, allocates the lowest available port, and preserves push state", async () => {
    const repository = repositoryCreate([project("bob", "existing", 3000)])
    const access = accessCreate({ subject: "admin-subject", username: "alice", role: "admin" }, { bob: "admin" })

    const result = await projectCreate(
      useCaseOptions(repository, access, { from: 3000, to: 3002 }),
      {
        owner: " bob ",
        name: "new-project",
        services: [" api.service ", "api.service"],
        caddy: { domains: [" New.Example. "] },
      },
      { expectedRevision: currentRevision },
    )

    expect(result).toMatchObject({
      success: true,
      data: {
        localCommit: { status: "committed" },
        push: { requested: true, status: "failed", errorMessage: "push unavailable" },
      },
    })
    expect(repository.calls.create[0]).toMatchObject({
      options: { actor: "alice", expectedRevision: currentRevision },
      project: {
        schemaVersion: 2,
        owner: "bob",
        services: [
          expect.objectContaining({
            id: "default",
            units: ["api.service"],
            caddy: expect.objectContaining({ port: 3001, domains: ["new.example"] }),
          }),
        ],
      },
    })
  })

  test("skips ports held by live listeners when creating and editing a service", async () => {
    const repository = repositoryCreate([])
    const access = accessCreate({ subject: "admin-subject", username: "alice", role: "admin" }, { bob: "admin" })
    const listening = { success: true as const, data: [3000, 3001] }
    const options = {
      ...useCaseOptions(repository, access, { from: 3000, to: 3003 }),
      listeningPorts: async () => listening,
    } satisfies ProjectUseCaseOptions

    const created = await projectCreate(
      options,
      { owner: "bob", name: "listened", caddy: { domains: ["listened.example"] } },
      { expectedRevision: currentRevision },
    )

    expect(created.success).toBe(true)
    expect(repository.calls.create[0]).toMatchObject({
      project: { services: [expect.objectContaining({ caddy: expect.objectContaining({ port: 3002 }) })] },
    })
  })

  test("fails the create with the listener error instead of allocating blind", async () => {
    const repository = repositoryCreate([])
    const access = accessCreate({ subject: "admin-subject", username: "alice", role: "admin" }, { bob: "admin" })
    const options = {
      ...useCaseOptions(repository, access, { from: 3000, to: 3003 }),
      listeningPorts: async () =>
        createResultError("projectListeningPortsRead.test", "cannot inspect listening sockets"),
    } satisfies ProjectUseCaseOptions

    const created = await projectCreate(
      options,
      { owner: "bob", name: "blind", caddy: { domains: ["blind.example"] } },
      { expectedRevision: currentRevision },
    )

    expect(created).toMatchObject({ success: false, errorMessage: "cannot inspect listening sockets" })
    expect(repository.calls.create).toHaveLength(0)
  })

  test("edits complete registry state without changing owner/name and propagates stale revisions", async () => {
    const repository = repositoryCreate([project("alice", "catalog", 3000), project("bob", "other", 3001)])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const immutableResult = await projectEdit(
      useCaseOptions(repository, access, { from: 3000, to: 3002 }),
      { owner: "alice", name: "catalog" },
      { owner: "alice", name: "renamed", caddy: { domains: ["new.example"] } },
      { expectedRevision: currentRevision },
    )
    expect(immutableResult).toMatchObject({ success: false, errorMessage: "project owner and name are immutable" })
    expect(repository.calls.edit).toHaveLength(0)

    const current = repository.projects[0]
    if (!current?.caddy) return
    repository.projects[0] = {
      ...current,
      caddy: { ...current.caddy, headerUp: { "X-Old": "old", "X-Keep": "keep" } },
    }
    repository.mutationResult = createResultError("fakeEdit", "revision mismatch")
    const staleResult = await projectEdit(
      useCaseOptions(repository, access, { from: 3000, to: 3002 }),
      { owner: "alice", name: "catalog" },
      { description: "updated", caddy: { domains: ["new.example"], headerUp: { "X-New": "new" } } },
      { expectedRevision: staleRevision },
    )
    expect(staleResult).toMatchObject({ success: false, errorMessage: "revision mismatch" })
    expect(repository.calls.edit[0]).toMatchObject({
      key: { owner: "alice", name: "catalog" },
      options: { actor: "alice", expectedRevision: staleRevision },
      project: {
        schemaVersion: 2,
        owner: "alice",
        name: "catalog",
        services: [
          expect.objectContaining({
            id: "default",
            caddy: expect.objectContaining({
              port: 3000,
              headerUp: { "X-Old": "old", "X-Keep": "keep", "X-New": "new" },
            }),
          }),
        ],
      },
    })
  })

  test("preserves canonical services through metadata and legacy Caddy partial edits", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "catalog",
      services: [
        { id: "api", units: [], ownership: "external", caddy: { port: 3001, domains: ["api.example"] } },
        { id: "default", units: [], ownership: "registry", caddy: { port: 3000, domains: ["catalog.example"] } },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const persisted: Project[] = []

    for (const patch of [
      { description: "edited" },
      { labels: { section: "Interne" } },
      { labels: { team: "platform" } },
      { caddy: { domains: ["catalog-new.example"] } },
    ]) {
      const result = await projectEdit(
        useCaseOptions(repository, access, { from: 3000, to: 3002 }),
        { owner: "alice", name: "catalog" },
        patch,
        { expectedRevision: currentRevision },
        (_previous, project) => persisted.push(project),
      )
      expect(result.success).toBe(true)
    }

    expect(repository.calls.edit).toHaveLength(4)
    expect(persisted).toHaveLength(4)
    for (const project of persisted) {
      expect(project.services).toMatchObject([
        { id: "api", ownership: "external" },
        { id: "default", ownership: "registry" },
      ])
    }
    expect(
      (persisted[3] as Project & { services: Array<{ id: string; caddy?: { domains?: string[] } }> }).services,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "default",
          caddy: expect.objectContaining({ domains: ["catalog-new.example"] }),
        }),
      ]),
    )
    expect(repository.projects[0]).toBe(persisted[3])
  })

  test("null clears per-service dev and managed-service fields that a deep merge would otherwise keep", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "catalog",
      services: [
        {
          id: "default",
          units: [],
          ownership: "registry",
          caddy: { port: 3000, domains: ["catalog.example"] },
          dev: { command: "vite --port {port}" },
          service: { command: "bun run start", envFile: ".env", autostart: true, schedule: { onCalendar: "daily" } },
        },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const result = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      {
        schemaVersion: 2,
        services: [{ id: "default", dev: null, service: { command: null, schedule: null, autostart: false } }],
      },
      { expectedRevision: currentRevision },
    )

    expect(result.success).toBe(true)
    const [service] = (repository.projects[0] as Project & { services: Record<string, unknown>[] }).services
    expect(service).not.toHaveProperty("dev")
    expect(service?.service).toEqual({ envFile: ".env", autostart: false })
  })

  test("merges an explicit canonical service edit without dropping sibling ownership", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "catalog",
      services: [
        { id: "api", units: [], ownership: "external", caddy: { port: 3001, domains: ["api.example"] } },
        { id: "default", units: [], ownership: "registry", caddy: { port: 3000, domains: ["catalog.example"] } },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const result = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      { schemaVersion: 2, services: [{ id: "api", caddy: { domains: ["api-new.example"] } }] },
      { expectedRevision: currentRevision },
    )

    expect(result.success).toBe(true)
    expect(repository.calls.edit[0]?.project).toMatchObject({
      services: [
        { id: "api", ownership: "external", caddy: { port: 3001, domains: ["api-new.example"] } },
        { id: "default", ownership: "registry", caddy: { port: 3000, domains: ["catalog.example"] } },
      ],
    })
  })

  test("preserves managed and dev settings on legacy label-only and caddy edits", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "catalog",
      services: [
        {
          id: "default",
          units: [],
          ownership: "registry",
          caddy: { port: 3000, domains: ["catalog.example"] },
          dev: { command: "vite --port {port}" },
          service: { command: "bun run start", envFile: ".env", autostart: true },
        },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    for (const patch of [{ labels: { logo: "logo.svg" } }, { caddy: { port: 3001 } }]) {
      const result = await projectEdit(useCaseOptions(repository, access), { owner: "alice", name: "catalog" }, patch, {
        expectedRevision: currentRevision,
      })
      expect(result.success).toBe(true)
      expect((repository.projects[0] as Project).services[0]).toMatchObject({
        dev: { command: "vite --port {port}" },
        service: { command: "bun run start", envFile: ".env", autostart: true },
      })
    }
  })

  test("replaces labels only when labels are included in an edit", async () => {
    const repository = repositoryCreate([project("alice", "catalog")])
    repository.projects[0] = { ...repository.projects[0]!, labels: { team: "platform", tier: "gold" } }
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const preserveResult = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      { description: "updated" },
      { expectedRevision: currentRevision },
    )
    expect(preserveResult.success).toBe(true)
    expect(repository.calls.edit[0]?.project).toMatchObject({ labels: { team: "platform", tier: "gold" } })

    const replaceResult = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      { labels: { team: "core" } },
      { expectedRevision: currentRevision },
    )
    expect(replaceResult.success).toBe(true)
    expect(repository.calls.edit[1]?.project).toMatchObject({ labels: { team: "core" } })
    const replacement = repository.calls.edit[1]
    expect(replacement).toBeDefined()
    if (replacement === undefined) return
    expect((replacement.project as Project).labels).toEqual({ team: "core" })
  })

  test("propagates not-found and role failures for delete and history", async () => {
    const repository = repositoryCreate([project("alice", "catalog")])
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { alice: "own" })

    const notFoundResult = await projectDelete(
      useCaseOptions(repository, access),
      { owner: "alice", name: "missing" },
      { expectedRevision: currentRevision },
    )
    expect(notFoundResult).toMatchObject({ success: false, errorMessage: "project not found" })
    expect(repository.calls.delete).toHaveLength(0)

    repository.mutationResult = createResultError("fakeDelete", "repository unavailable")
    const repositoryFailure = await projectDelete(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      { expectedRevision: staleRevision },
    )
    expect(repositoryFailure).toMatchObject({ success: false, errorMessage: "repository unavailable" })
    expect(repository.calls.delete[0]).toMatchObject({
      options: { actor: "admin", expectedRevision: staleRevision },
    })

    repository.mutationResult = undefined
    repository.historyResult = createResultError("fakeHistory", "history unavailable")
    const historyFailure = await projectHistory(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      10,
    )
    expect(historyFailure).toMatchObject({ success: false, errorMessage: "history unavailable" })
    expect(repository.calls.history).toEqual([{ key: { owner: "alice", name: "catalog" }, limit: 10 }])

    access.ownerResult = createResultError("ownerRoleResolve", "owner removed")
    const roleFailure = await projectHistory(useCaseOptions(repository, access), { owner: "alice", name: "catalog" })
    expect(roleFailure).toMatchObject({ success: false, errorMessage: "owner removed" })
    expect(repository.calls.history).toHaveLength(1)
  })

  test("requires an explicit expected revision before any mutation call", async () => {
    const repository = repositoryCreate([project("alice", "catalog"), project("alice", "other")])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const missing = undefined as unknown as ProjectMutationOptions

    const createResult = await projectCreate(
      useCaseOptions(repository, access),
      {
        owner: "alice",
        name: "new-project",
      },
      missing,
    )
    const editResult = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "catalog" },
      { description: "updated" },
      missing,
    )
    const deleteResult = await projectDelete(
      useCaseOptions(repository, access),
      { owner: "alice", name: "other" },
      missing,
    )

    for (const result of [createResult, editResult, deleteResult]) {
      expect(result).toMatchObject({ success: false, errorMessage: "expectedRevision must be a non-empty string" })
    }
    expect(repository.calls.create).toHaveLength(0)
    expect(repository.calls.edit).toHaveLength(0)
    expect(repository.calls.delete).toHaveLength(0)

    const blankResult = await projectCreate(
      useCaseOptions(repository, access),
      { owner: "alice", name: "blank-revision" },
      { expectedRevision: " " },
    )
    expect(blankResult).toMatchObject({ success: false, errorMessage: "expectedRevision must be a non-empty string" })
    expect(repository.calls.create).toHaveLength(0)
  })

  test("rejects malformed expected and current revisions without calling the repository mutation", async () => {
    const repository = repositoryCreate([project("alice", "catalog")])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const malformedExpectedRevisions: unknown[] = [
      undefined,
      null,
      1,
      " ",
      "",
      "not-a-revision",
      "A".repeat(40),
      ` ${currentRevision}`,
      `${currentRevision} `,
    ]

    for (const expectedRevision of malformedExpectedRevisions) {
      const result = await projectCreate(
        useCaseOptions(repository, access),
        { owner: "alice", name: "invalid-revision" },
        { expectedRevision } as unknown as ProjectMutationOptions,
      )
      expect(result.success).toBe(false)
    }

    for (const currentRevisionValue of [undefined, null, 1, " ", "\t"]) {
      repository.readResult = createResult({
        projects: repository.projects,
        revision: currentRevisionValue,
      } as unknown as { projects: Project[]; revision: string })
      const result = await projectCreate(
        useCaseOptions(repository, access),
        { owner: "alice", name: "invalid-current-revision" },
        { expectedRevision: currentRevision },
      )
      expect(result.success).toBe(false)
    }

    expect(repository.calls.create).toHaveLength(0)
  })

  test("accepts only the exact empty revision for an empty initial repository", async () => {
    const repository = repositoryCreate()
    repository.revision = ""
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const whitespace = await projectCreate(
      useCaseOptions(repository, access),
      { owner: "alice", name: "whitespace" },
      { expectedRevision: " " },
    )
    expect(whitespace.success).toBe(false)

    const initial = await projectCreate(
      useCaseOptions(repository, access),
      { owner: "alice", name: "initial" },
      { expectedRevision: "" },
    )
    expect(initial.success).toBe(true)
  })

  test("rejects create and edit collisions before mutation and reserves disabled projects", async () => {
    const repository = repositoryCreate([
      project("alice", "catalog", 3002),
      project("bob", "active", 3000),
      project("bob", "disabled", 3001, true),
    ])
    const access = accessCreate(
      { subject: "admin-subject", username: "admin", role: "admin" },
      { alice: "admin", bob: "admin" },
    )
    const options = useCaseOptions(repository, access, { from: 3001, to: 3001 })

    const createCollision = await projectCreate(
      options,
      { owner: "alice", name: "create-collision", caddy: { port: 3000, domains: ["new.example"] } },
      { expectedRevision: currentRevision },
    )
    expect(createCollision.success).toBe(false)
    if (createCollision.success) return
    expect(createCollision.errorMessage).toContain("active port collision")
    expect(repository.calls.create).toHaveLength(0)

    const editCollision = await projectEdit(
      options,
      { owner: "alice", name: "catalog" },
      { caddy: { port: 3000, domains: ["catalog-new.example"] } },
      { expectedRevision: currentRevision },
    )
    expect(editCollision.success).toBe(false)
    if (editCollision.success) return
    expect(editCollision.errorMessage).toContain("active port collision")
    expect(repository.calls.edit).toHaveLength(0)

    const disabledResult = await projectCreate(
      options,
      { owner: "alice", name: "disabled-compatible", caddy: { domains: ["disabled.bob.example"] } },
      { expectedRevision: currentRevision },
    )
    expect(disabledResult.success).toBe(false)
    if (disabledResult.success) return
    expect(disabledResult.errorMessage).toContain("no free port in range 3001-3001")
    expect(repository.calls.create).toHaveLength(0)
  })

  test("allows superadmins to see and operate unresolved owners while non-superadmins cannot", async () => {
    const orphan = project("orphan", "catalog")
    const superadminAccess = accessCreate({ subject: "root-subject", username: "root", role: "superadmin" })
    const superadminListRepository = repositoryCreate([orphan])
    const superadminList = await projectListUseCase(useCaseOptions(superadminListRepository, superadminAccess))
    expect(superadminList).toMatchObject({ success: true, data: { projects: [{ owner: "orphan", name: "catalog" }] } })

    const superadminEditRepository = repositoryCreate([orphan])
    const superadminEdit = await projectEdit(
      useCaseOptions(superadminEditRepository, superadminAccess),
      { owner: "orphan", name: "catalog" },
      { description: "recovered" },
      { expectedRevision: currentRevision },
    )
    expect(superadminEdit.success).toBe(true)
    expect(superadminEditRepository.calls.edit).toHaveLength(1)

    const superadminDeleteRepository = repositoryCreate([orphan])
    const superadminDelete = await projectDelete(
      useCaseOptions(superadminDeleteRepository, superadminAccess),
      { owner: "orphan", name: "catalog" },
      { expectedRevision: currentRevision },
    )
    expect(superadminDelete.success).toBe(true)
    expect(superadminDeleteRepository.calls.delete).toHaveLength(1)

    const history = [{ sha: "orphan-revision", date: "2026-08-17T00:00:00.000Z", author: "root", message: "recover" }]
    const superadminHistoryRepository = repositoryCreate([orphan])
    superadminHistoryRepository.historyResult = createResult(history)
    const superadminHistory = await projectHistory(
      useCaseOptions(superadminHistoryRepository, superadminAccess),
      { owner: "orphan", name: "catalog" },
      5,
    )
    expect(superadminHistory).toEqual(createResult(history))

    const nonSuperadminAccess = accessCreate(
      { subject: "admin-subject", username: "admin", role: "admin" },
      { admin: "admin" },
    )
    const nonSuperadminRepository = repositoryCreate([orphan])
    const nonSuperadminList = await projectListUseCase(useCaseOptions(nonSuperadminRepository, nonSuperadminAccess))
    expect(nonSuperadminList).toMatchObject({ success: true, data: { projects: [] } })

    const nonSuperadminEdit = await projectEdit(
      useCaseOptions(nonSuperadminRepository, nonSuperadminAccess),
      { owner: "orphan", name: "catalog" },
      { description: "hidden" },
      { expectedRevision: currentRevision },
    )
    const nonSuperadminDelete = await projectDelete(
      useCaseOptions(nonSuperadminRepository, nonSuperadminAccess),
      { owner: "orphan", name: "catalog" },
      { expectedRevision: currentRevision },
    )
    const nonSuperadminHistory = await projectHistory(useCaseOptions(nonSuperadminRepository, nonSuperadminAccess), {
      owner: "orphan",
      name: "catalog",
    })
    for (const result of [nonSuperadminEdit, nonSuperadminDelete, nonSuperadminHistory]) {
      expect(result).toMatchObject({ success: false, errorMessage: "project owner current role is unavailable" })
    }
    expect(nonSuperadminRepository.calls.edit).toHaveLength(0)
    expect(nonSuperadminRepository.calls.delete).toHaveLength(0)
    expect(nonSuperadminRepository.calls.history).toHaveLength(0)
  })

  test("does not pollute prototypes while merging malicious patch keys", async () => {
    const repository = repositoryCreate([project("alice", "catalog", 3000)])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const patch = JSON.parse(
      '{"description":"safe","__proto__":{"polluted":"root"},"constructor":{"polluted":"constructor"},"prototype":{"polluted":"prototype"},"caddy":{"domains":["new.example"],"unknown":{"polluted":"nested"},"__proto__":{"polluted":"nested-proto"},"constructor":{"polluted":"nested-constructor"},"prototype":{"polluted":"nested-prototype"}}}',
    )

    const result = await projectEdit(useCaseOptions(repository, access), { owner: "alice", name: "catalog" }, patch, {
      expectedRevision: currentRevision,
    })

    expect(result.success).toBe(true)
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false)
    const edited = repository.calls.edit[0]?.project
    expect(edited).toMatchObject({
      description: "safe",
      services: [expect.objectContaining({ caddy: expect.objectContaining({ domains: ["new.example"] }) })],
    })
    expect(edited && typeof edited === "object" ? Object.hasOwn(edited, "__proto__") : false).toBe(false)
    expect(edited && typeof edited === "object" ? Object.hasOwn(edited, "constructor") : false).toBe(false)
    expect(edited && typeof edited === "object" ? Object.hasOwn(edited, "prototype") : false).toBe(false)
    const caddy = edited && typeof edited === "object" ? (edited as Record<string, unknown>).caddy : undefined
    expect(caddy && typeof caddy === "object" ? Object.hasOwn(caddy, "unknown") : false).toBe(false)
    expect(caddy && typeof caddy === "object" ? Object.hasOwn(caddy, "__proto__") : false).toBe(false)
  })

  test("allocates an omitted port for a new registry-owned sibling without changing existing ports", async () => {
    const canonical = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "catalog",
      services: [{ id: "web", units: [], caddy: { port: 3200, domains: ["web.example"] } }],
    })
    if (!canonical.success) return
    const repository = repositoryCreate([canonical.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const result = await projectEdit(
      useCaseOptions(repository, access, { from: 3200, to: 3201 }),
      { owner: "alice", name: "catalog" },
      {
        schemaVersion: 2,
        services: [{ id: "worker", units: [], ownership: "registry", caddy: { domains: ["worker.example"] } }],
      },
      { expectedRevision: currentRevision },
    )

    expect(result).toMatchObject({ success: true })
    expect(repository.calls.edit[0]?.project).toMatchObject({
      services: [
        { id: "web", caddy: { port: 3200 } },
        { id: "worker", ownership: "registry", caddy: { port: 3201, domains: ["worker.example"] } },
      ],
    })
  })

  test("defaults new leo and david routes to private while other owners stay public", async () => {
    const access = accessCreate(
      { subject: "admin-subject", username: "admin", role: "admin" },
      { leo: "admin", david: "admin", alice: "admin", musa: "admin" },
    )

    for (const [owner, domain] of [
      ["leo", "fresh.wonder1.de"],
      ["david", "fresh.david-siewert.com"],
    ] as const) {
      const repository = repositoryCreate()
      const result = await projectCreate(
        useCaseOptions(repository, access, { from: 3400, to: 3499 }),
        { owner, name: "fresh", caddy: { domains: [domain] } },
        { expectedRevision: currentRevision },
      )
      expect(result.success).toBe(true)
      expect(repository.calls.create[0]?.project).toMatchObject({
        services: [{ id: "default", caddy: { networkVisibility: "private" } }],
      })
    }

    for (const owner of ["alice", "musa"]) {
      const repository = repositoryCreate()
      const result = await projectCreate(
        useCaseOptions(repository, access, { from: 3500, to: 3599 }),
        { owner, name: "fresh", caddy: { domains: ["fresh.example"] } },
        { expectedRevision: currentRevision },
      )
      expect(result.success).toBe(true)
      const services = (
        repository.calls.create[0]!.project as { services: { caddy: { networkVisibility?: string } }[] }
      ).services
      expect(services[0]?.caddy.networkVisibility).toBeUndefined()
    }

    const explicitRepository = repositoryCreate()
    const explicitResult = await projectCreate(
      useCaseOptions(explicitRepository, access, { from: 3600, to: 3699 }),
      { owner: "leo", name: "open", caddy: { domains: ["open.example"], networkVisibility: "public" } },
      { expectedRevision: currentRevision },
    )
    expect(explicitResult.success).toBe(true)
    expect(explicitRepository.calls.create[0]?.project).toMatchObject({
      services: [{ id: "default", caddy: { networkVisibility: "public" } }],
    })
  })

  test("defaults only newly added leo services to private on edit", async () => {
    const canonical = projectMigrate({
      schemaVersion: 2,
      owner: "leo",
      name: "catalog",
      services: [{ id: "web", units: [], caddy: { port: 3700, domains: ["web.example"] } }],
    })
    if (!canonical.success) return
    const repository = repositoryCreate([canonical.data])
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { leo: "admin" })

    const result = await projectEdit(
      useCaseOptions(repository, access, { from: 3700, to: 3701 }),
      { owner: "leo", name: "catalog" },
      {
        schemaVersion: 2,
        services: [{ id: "worker", units: [], ownership: "registry", caddy: { domains: ["worker.wonder1.de"] } }],
      },
      { expectedRevision: currentRevision },
    )

    expect(result.success).toBe(true)
    expect(repository.calls.edit[0]?.project).toMatchObject({
      services: [
        { id: "web", caddy: { domains: ["web.example"] } },
        { id: "worker", caddy: { networkVisibility: "private", domains: ["worker.wonder1.de"] } },
      ],
    })
    const webCaddy = (
      repository.calls.edit[0]!.project as { services: { id: string; caddy: { networkVisibility?: string } }[] }
    ).services.find((service) => service.id === "web")?.caddy
    expect(webCaddy?.networkVisibility).toBeUndefined()
  })

  test("returns successful gets and preserves repository get failures", async () => {
    const projectValue = project("alice", "catalog")
    const repository = repositoryCreate([projectValue])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const entry = { project: projectValue, revision: nextRevision }
    repository.getResult = createResult(entry)

    const success = await projectGetUseCase(useCaseOptions(repository, access), { owner: "alice", name: "catalog" })
    expect(success).toMatchObject({
      success: true,
      data: { project: { schemaVersion: 2, owner: "alice", name: "catalog", services: [] }, revision: nextRevision },
    })

    const failure = createResultError("fakeGet", "repository get unavailable")
    repository.getResult = failure
    const failed = await projectGetUseCase(useCaseOptions(repository, access), { owner: "alice", name: "catalog" })
    expect(failed).toEqual(failure)
  })

  test("merges named and ordered service entries atomically while preserving target configuration", async () => {
    const projects = [
      projectMigrate({
        schemaVersion: 2,
        owner: "alice",
        name: "target",
        displayName: "Before",
        labels: { section: "Interne" },
        github: "https://github.com/target",
        services: [{ id: "web", units: ["web.service"], caddy: { port: 3000, domains: ["target.example"] } }],
      }),
      projectMigrate({
        schemaVersion: 2,
        owner: "alice",
        name: "source",
        description: "source-only",
        previewUrl: "https://preview.example",
        github: "https://github.com/source",
        labels: { section: "Source", group: "source-group" },
        services: [
          { id: "web", displayName: "Old", units: ["api.service"], caddy: { port: 3001, domains: ["source.example"] } },
        ],
      }),
    ]
    if (!projects[0]?.success || !projects[1]?.success) return
    const target = projects[0].data
    const source = projects[1].data
    const repository = repositoryCreate([target, source])
    const original = [...repository.projects]
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    repository.transactionResult = createResultError("fakeTransaction", "commit failed")
    const failed = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "merge",
        target: { owner: "alice", name: "target" },
        sources: [{ owner: "alice", name: "source" }],
        targetDisplayName: "Combined",
        entries: [
          { project: { owner: "alice", name: "source" }, serviceId: "web", displayName: "API", order: 0 },
          { project: { owner: "alice", name: "target" }, serviceId: "web", displayName: "Website", order: 1 },
        ],
      },
      { expectedRevision: currentRevision },
    )
    expect(failed.success).toBe(false)
    expect(repository.projects).toEqual(original)
    expect(repository.calls.transact).toHaveLength(1)

    repository.transactionResult = undefined
    const merged = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "merge",
        target: { owner: "alice", name: "target" },
        sources: [{ owner: "alice", name: "source" }],
        targetDisplayName: "Combined",
        entries: [
          { project: { owner: "alice", name: "source" }, serviceId: "web", displayName: "API", order: 0 },
          { project: { owner: "alice", name: "target" }, serviceId: "web", displayName: "Website", order: 1 },
        ],
      },
      { expectedRevision: currentRevision },
    )
    expect(merged.success).toBe(true)
    const request = repository.calls.transact[1]?.options
    expect(request?.removals).toEqual([{ owner: "alice", name: "source" }])
    expect(request?.writes[0]).toMatchObject({
      displayName: "Combined",
      description: "source-only",
      previewUrl: "https://preview.example",
      labels: { section: "Interne", group: "source-group" },
      github: "https://github.com/target",
      services: [
        { id: "source-web", displayName: "API", order: 0, units: ["api.service"], caddy: { port: 3001 } },
        { id: "web", displayName: "Website", order: 1, units: ["web.service"], caddy: { port: 3000 } },
      ],
    })
  })

  test("applies complete display edits across projects atomically and rejects partial service lists", async () => {
    const firstR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "first",
      displayName: "First",
      services: [
        { id: "web", units: ["web.service"] },
        { id: "api", units: ["api.service"] },
      ],
    })
    const secondR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "second",
      services: [{ id: "db", units: ["db.service"] }],
    })
    if (!firstR.success || !secondR.success) return
    const repository = repositoryCreate([firstR.data, secondR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const partial = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "displayEdit",
        projects: [
          { key: { owner: "alice", name: "first" }, displayName: "Renamed", services: [{ id: "web", order: 0 }] },
        ],
      },
      { expectedRevision: currentRevision },
    )
    expect(partial).toMatchObject({ success: false, code: "request.invalid" })
    expect(repository.calls.transact).toHaveLength(0)

    const edited = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "displayEdit",
        projects: [
          {
            key: { owner: "alice", name: "first" },
            displayName: "Renamed",
            services: [
              { id: "api", displayName: "API", order: 1 },
              { id: "web", displayName: "Web", order: 0 },
            ],
          },
          { key: { owner: "alice", name: "second" }, services: [{ id: "db", order: 2 }] },
        ],
      },
      { expectedRevision: currentRevision },
    )
    expect(edited.success).toBe(true)
    expect(repository.calls.transact).toHaveLength(1)
    expect(repository.calls.transact[0]?.options.writes).toMatchObject([
      {
        name: "first",
        displayName: "Renamed",
        services: [
          { id: "api", displayName: "API", order: 1 },
          { id: "web", displayName: "Web", order: 0 },
        ],
      },
      { name: "second", services: [{ id: "db", order: 2 }] },
    ])
  })

  test("rejects split conflicts without persistence and renames normalized and fallback sections", async () => {
    const sourceR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "source",
      labels: { section: " Interne " },
      services: [{ id: "api", units: ["api.service"] }],
    })
    const sectionR = projectMigrate({
      schemaVersion: 2,
      owner: "alice",
      name: "section",
      labels: { section: "interne" },
    })
    const fallbackR = projectMigrate({ schemaVersion: 2, owner: "alice", name: "fallback", labels: { section: " " } })
    const conflictR = projectMigrate({ schemaVersion: 2, owner: "alice", name: "taken" })
    if (!sourceR.success || !sectionR.success || !fallbackR.success || !conflictR.success) return
    const repository = repositoryCreate([sourceR.data, sectionR.data, fallbackR.data, conflictR.data])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const before = [...repository.projects]
    const conflict = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "split",
        source: { owner: "alice", name: "source" },
        serviceId: "api",
        target: { owner: "alice", name: "taken" },
      },
      { expectedRevision: currentRevision },
    )
    expect(conflict.success).toBe(false)
    expect(repository.calls.transact).toHaveLength(0)
    expect(repository.projects).toEqual(before)

    const renamed = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "sectionRename",
        section: " INTERNE ",
        displayName: "Team",
      },
      { expectedRevision: currentRevision },
    )
    expect(renamed.success).toBe(true)
    expect(repository.calls.transact[0]?.options.writes.map((value) => (value as Project).name)).toEqual([
      "source",
      "section",
    ])
    const fallback = await projectOrganize(
      useCaseOptions(repository, access),
      {
        action: "sectionRename",
        section: "",
        displayName: "Misc",
      },
      { expectedRevision: currentRevision },
    )
    expect(fallback.success).toBe(true)
    expect(repository.calls.transact[1]?.options.writes.map((value) => (value as Project).name)).toEqual([
      "fallback",
      "taken",
    ])
  })

  test("preserves the exact commit and push result for create, edit, and delete", async () => {
    const repository = repositoryCreate([project("alice", "edit"), project("alice", "delete")])
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
    const createMutation: ProjectRepositoryMutation = {
      action: "create",
      key: { owner: "alice", name: "create" },
      changed: true,
      revision: nextRevision,
      localCommit: { status: "committed", revision: nextRevision },
      push: { requested: true, status: "pushed" },
    }
    const editMutation: ProjectRepositoryMutation = {
      action: "edit",
      key: { owner: "alice", name: "edit" },
      changed: true,
      revision: nextRevision,
      localCommit: { status: "committed", revision: nextRevision },
      push: { requested: true, status: "failed", errorMessage: "push unavailable" },
    }
    const deleteMutation: ProjectRepositoryMutation = {
      action: "delete",
      key: { owner: "alice", name: "delete" },
      changed: true,
      revision: nextRevision,
      localCommit: { status: "committed", revision: nextRevision },
      push: { requested: false, status: "not-requested" },
    }

    repository.mutationResult = createResult(createMutation)
    const createResultValue = await projectCreate(
      useCaseOptions(repository, access),
      { owner: "alice", name: "create" },
      { expectedRevision: currentRevision },
    )
    expect(createResultValue).toEqual(createResult(createMutation))

    repository.mutationResult = createResult(editMutation)
    const editResultValue = await projectEdit(
      useCaseOptions(repository, access),
      { owner: "alice", name: "edit" },
      { description: "updated" },
      { expectedRevision: currentRevision },
    )
    expect(editResultValue).toEqual(createResult(editMutation))

    repository.mutationResult = createResult(deleteMutation)
    const deleteResultValue = await projectDelete(
      useCaseOptions(repository, access),
      { owner: "alice", name: "delete" },
      { expectedRevision: currentRevision },
    )
    expect(deleteResultValue).toEqual(createResult(deleteMutation))
  })

  test("creates a private apex only when the operator grandfather list names it exactly", async () => {
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { shared: "admin" })
    const apexInput = {
      owner: "shared",
      name: "project-dashboard",
      caddy: { domains: ["wonder1.de"], networkVisibility: "private" },
    }

    const rejectedRepository = repositoryCreate()
    const rejected = await projectCreate(
      { repository: rejectedRepository, access, portRange: { from: 3800, to: 3899 } },
      apexInput,
      { expectedRevision: currentRevision },
    )
    expect(rejected.success).toBe(false)
    expect(rejectedRepository.calls.create).toHaveLength(0)

    const grandfatheredRepository = repositoryCreate()
    const created = await projectCreate(
      {
        repository: grandfatheredRepository,
        access,
        portRange: { from: 3800, to: 3899 },
        privateDnsGrandfatheredHostnames: ["wonder1.de"],
      },
      apexInput,
      { expectedRevision: currentRevision },
    )
    expect(created.success).toBe(true)
    expect(grandfatheredRepository.calls.create).toHaveLength(1)

    // The exception is exact: a sibling of the apex stays inside the zone policy, and a wildcard never widens.
    const wildcardRepository = repositoryCreate()
    const wildcard = await projectCreate(
      {
        repository: wildcardRepository,
        access,
        portRange: { from: 3800, to: 3899 },
        privateDnsGrandfatheredHostnames: ["wonder1.de"],
      },
      { ...apexInput, caddy: { domains: ["*.wonder1.de"], networkVisibility: "private" } },
      { expectedRevision: currentRevision },
    )
    expect(wildcard.success).toBe(false)
    expect(wildcardRepository.calls.create).toHaveLength(0)
  })

  test("rejects cross-zone, apex, and wildcard private claims on create without mutating", async () => {
    const access = accessCreate(
      { subject: "admin-subject", username: "admin", role: "admin" },
      { leo: "admin", musa: "admin" },
    )

    const crossZoneRepository = repositoryCreate()
    const crossZone = await projectCreate(
      useCaseOptions(crossZoneRepository, access, { from: 3800, to: 3899 }),
      {
        owner: "musa",
        name: "cross",
        caddy: { domains: ["x.wonder1.de"], networkVisibility: "private" },
      },
      { expectedRevision: currentRevision },
    )
    expect(crossZone.success).toBe(false)
    if (crossZone.success) return
    expect(crossZone.errorMessage).toContain("covux-design.de")
    expect(crossZoneRepository.calls.create).toHaveLength(0)

    for (const domains of [["wonder1.de"], ["*.wonder1.de"]]) {
      const repository = repositoryCreate()
      const result = await projectCreate(
        useCaseOptions(repository, access, { from: 3800, to: 3899 }),
        { owner: "leo", name: "rejected", caddy: { domains } },
        { expectedRevision: currentRevision },
      )
      expect(result.success).toBe(false)
      expect(repository.calls.create).toHaveLength(0)
    }
  })

  test("keeps public-only flows for owners without Tailscale zones unaffected", async () => {
    const repository = repositoryCreate()
    const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

    const created = await projectCreate(
      useCaseOptions(repository, access, { from: 3900, to: 3999 }),
      { owner: "alice", name: "public-app", caddy: { domains: ["app.example"] } },
      { expectedRevision: currentRevision },
    )
    expect(created.success).toBe(true)

    const explicitPrivate = await projectCreate(
      useCaseOptions(repository, access, { from: 3900, to: 3999 }),
      {
        owner: "alice",
        name: "private-app",
        caddy: { domains: ["private.example"], networkVisibility: "private" },
      },
      { expectedRevision: currentRevision },
    )
    expect(explicitPrivate.success).toBe(false)
    if (explicitPrivate.success) return
    expect(explicitPrivate.errorMessage).toContain("no Tailscale zones")
    expect(repository.calls.create).toHaveLength(1)
  })

  test("rejects non-loopback upstreams on private routes with the tailnet-wide fix", async () => {
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { leo: "admin" })

    const lanRepository = repositoryCreate()
    const lan = await projectCreate(
      useCaseOptions(lanRepository, access, { from: 4000, to: 4099 }),
      {
        owner: "leo",
        name: "lan-app",
        caddy: { domains: ["lan.wonder1.de"], upstream: "192.168.1.10:3000" },
      },
      { expectedRevision: currentRevision },
    )
    expect(lan.success).toBe(false)
    if (lan.success) return
    expect(lan.errorMessage).toContain("tailnet-wide")
    expect(lan.errorMessage).toContain("Fix:")
    expect(lanRepository.calls.create).toHaveLength(0)

    const loopbackRepository = repositoryCreate()
    const loopback = await projectCreate(
      useCaseOptions(loopbackRepository, access, { from: 4000, to: 4099 }),
      {
        owner: "leo",
        name: "loopback-app",
        caddy: { domains: ["loopback.wonder1.de"], upstream: "127.0.0.1" },
      },
      { expectedRevision: currentRevision },
    )
    expect(loopback.success).toBe(true)
  })

  test("validates private claims and upstreams on merged edit state", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "musa",
      name: "catalog",
      services: [
        {
          id: "web",
          units: [],
          ownership: "registry",
          caddy: { port: 4100, domains: ["web.covux-design.de"], networkVisibility: "private" },
        },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { musa: "admin" })
    const options = useCaseOptions(repository, access, { from: 4100, to: 4199 })

    const crossZone = await projectEdit(
      options,
      { owner: "musa", name: "catalog" },
      { schemaVersion: 2, services: [{ id: "web", caddy: { domains: ["x.wonder1.de"] } }] },
      { expectedRevision: currentRevision },
    )
    expect(crossZone.success).toBe(false)
    if (crossZone.success) return
    expect(crossZone.errorMessage).toContain("covux-design.de")

    const lanUpstream = await projectEdit(
      options,
      { owner: "musa", name: "catalog" },
      { schemaVersion: 2, services: [{ id: "web", caddy: { upstream: "10.0.0.5" } }] },
      { expectedRevision: currentRevision },
    )
    expect(lanUpstream.success).toBe(false)
    if (lanUpstream.success) return
    expect(lanUpstream.errorMessage).toContain("tailnet-wide")

    const valid = await projectEdit(
      options,
      { owner: "musa", name: "catalog" },
      { schemaVersion: 2, services: [{ id: "web", caddy: { domains: ["shop.covux-design.de"] } }] },
      { expectedRevision: currentRevision },
    )
    expect(valid.success).toBe(true)
    expect(repository.calls.edit).toHaveLength(1)
  })

  test("rejects injected default domains outside the owner's Tailscale zones", async () => {
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { leo: "admin" })

    const foreignRepository = repositoryCreate()
    foreignRepository.getUserDefaultDomain = async () =>
      createResult({ owner: "leo", domain: undefined, revision: currentRevision })
    const foreign = await projectCreate(
      {
        ...useCaseOptions(foreignRepository, access, { from: 4200, to: 4299 }),
        defaultUserDomains: { leo: "leonardomora.de" },
      },
      { owner: "leo", name: "injected", caddy: {} },
      { expectedRevision: currentRevision },
    )
    expect(foreign.success).toBe(false)
    if (foreign.success) return
    expect(foreign.errorMessage).toContain("allowed Tailscale zones: wonder1.de")
    expect(foreignRepository.calls.create).toHaveLength(0)

    const homeRepository = repositoryCreate()
    homeRepository.getUserDefaultDomain = async () =>
      createResult({ owner: "leo", domain: undefined, revision: currentRevision })
    const home = await projectCreate(
      {
        ...useCaseOptions(homeRepository, access, { from: 4300, to: 4399 }),
        defaultUserDomains: { leo: "wonder1.de" },
      },
      { owner: "leo", name: "injected", caddy: {} },
      { expectedRevision: currentRevision },
    )
    expect(home.success).toBe(true)
    expect(homeRepository.calls.create[0]?.project).toMatchObject({
      services: [{ id: "default", caddy: { domains: ["injected.wonder1.de"] } }],
    })
  })

  test("grandfathers pre-migration out-of-zone domains on edit", async () => {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "leo",
      name: "akademie",
      services: [
        {
          id: "default",
          units: [],
          ownership: "registry",
          caddy: { port: 3120, domains: ["api.preview.akademie.contentoren.de"], networkVisibility: "private" },
        },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    const repository = repositoryCreate([canonicalR.data])
    const access = accessCreate({ subject: "admin-subject", username: "admin", role: "admin" }, { leo: "admin" })
    const options = useCaseOptions(repository, access, { from: 3120, to: 3129 })

    const unrelated = await projectEdit(
      options,
      { owner: "leo", name: "akademie" },
      { description: "unrelated change" },
      { expectedRevision: currentRevision },
    )
    expect(unrelated.success).toBe(true)

    const added = await projectEdit(
      options,
      { owner: "leo", name: "akademie" },
      {
        schemaVersion: 2,
        services: [
          {
            id: "default",
            caddy: { domains: ["api.preview.akademie.contentoren.de", "new.contentoren.de"] },
          },
        ],
      },
      { expectedRevision: currentRevision },
    )
    expect(added.success).toBe(false)
    if (added.success) return
    expect(added.errorMessage).toContain("allowed Tailscale zones: wonder1.de")
    expect(repository.calls.edit).toHaveLength(1)
  })

  describe("projectServiceDelete", () => {
    const key = { owner: "alice", name: "catalog" }

    function catalog(serviceIds: string[]): Project {
      const canonicalR = projectMigrate({
        schemaVersion: 2,
        owner: "alice",
        name: "catalog",
        services: serviceIds.map((id, index) => ({
          id,
          units: [],
          ownership: "registry",
          caddy: { port: 3000 + index, domains: [`${id}.example`] },
        })),
      })
      if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
      return canonicalR.data
    }

    test("removes only the target service and preserves siblings", async () => {
      const repository = repositoryCreate([catalog(["api", "default", "worker"])])
      const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
      const persisted: [Project, Project][] = []

      const result = await projectServiceDelete(
        useCaseOptions(repository, access),
        key,
        "default",
        { expectedRevision: currentRevision },
        (previous, next) => persisted.push([previous, next]),
      )

      expect(result).toMatchObject({ success: true, data: { action: "edit", changed: true } })
      expect(repository.calls.delete).toHaveLength(0)
      expect(repository.calls.edit[0]).toMatchObject({
        key,
        options: { actor: "alice", expectedRevision: currentRevision },
        project: {
          services: [
            { id: "api", caddy: { port: 3000, domains: ["api.example"] } },
            { id: "worker", caddy: { port: 3002, domains: ["worker.example"] } },
          ],
        },
      })
      expect((repository.calls.edit[0]!.project as Project).services).toHaveLength(2)
      expect(persisted.map(([previous, next]) => [previous.services.length, next.services.length])).toEqual([[3, 2]])
    })

    test("refuses to delete the last service and points to project delete", async () => {
      const repository = repositoryCreate([catalog(["default"])])
      const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })

      const result = await projectServiceDelete(useCaseOptions(repository, access), key, "default", {
        expectedRevision: currentRevision,
      })

      expect(result).toMatchObject({ success: false, code: "projects.conflict" })
      if (result.success) return
      expect(result.errorMessage).toContain("project delete")
      expect(repository.calls.edit).toHaveLength(0)
      expect(repository.calls.delete).toHaveLength(0)
    })

    test("refuses actors who may not mutate the owner's projects", async () => {
      const repository = repositoryCreate([catalog(["api", "default"])])
      const access = accessCreate({ subject: "bob-subject", username: "bob", role: "own" }, { alice: "own" })

      const result = await projectServiceDelete(useCaseOptions(repository, access), key, "api", {
        expectedRevision: currentRevision,
      })

      expect(result).toMatchObject({ success: false, code: "projects.forbidden" })
      expect(repository.calls.edit).toHaveLength(0)
    })

    test("reports unknown services and projects as not found without mutating", async () => {
      const repository = repositoryCreate([catalog(["api", "default"])])
      const access = accessCreate({ subject: "alice-subject", username: "alice", role: "own" }, { alice: "own" })
      const options = useCaseOptions(repository, access)

      const unknownService = await projectServiceDelete(options, key, "missing", { expectedRevision: currentRevision })
      expect(unknownService).toMatchObject({
        success: false,
        errorMessage: "service not found",
        code: "projects.not-found",
      })
      const unknownProject = await projectServiceDelete(options, { owner: "alice", name: "missing" }, "api", {
        expectedRevision: currentRevision,
      })
      expect(unknownProject).toMatchObject({ success: false, code: "projects.not-found" })
      expect(repository.calls.edit).toHaveLength(0)
    })
  })
})

describe("writer-all role", () => {
  const actor = { subject: null, username: "projects", role: "own" as const }

  test("reads and edits other owners but cannot administer them", async () => {
    const repository = repositoryCreate([project("leo", "alpha")])
    const access = accessCreate(actor, { projects: "own", leo: "writer-all" })
    const options = useCaseOptions(repository, access, { from: 3000, to: 3999 })
    const key = { owner: "leo", name: "alpha" }
    expect((await projectListUseCase(options)).success).toBe(true)
    expect((await projectGetUseCase(options, key)).success).toBe(true)
    expect((await projectHistory(options, key, 5)).success).toBe(true)
    expect(
      (await projectCreate(options, { owner: "leo", name: "new-one" }, { expectedRevision: currentRevision })).success,
    ).toBe(true)
    expect(
      (await projectEdit(options, key, { ...key, description: "changed" }, { expectedRevision: currentRevision }))
        .success,
    ).toBe(true)
    for (const result of [
      await projectDelete(options, key, { expectedRevision: currentRevision }),
      await projectServiceDelete(options, key, "default", { expectedRevision: currentRevision }),
      await projectMove(options, key, "david", undefined, { expectedRevision: currentRevision }),
    ])
      expect(result).toMatchObject({ success: false, code: "projects.forbidden" })
  })

  test("writer-all rejects invalid actors", async () => {
    const access = accessCreate({ subject: null, username: "projects", role: undefined }, { leo: "writer-all" })
    const result = await projectGetUseCase(useCaseOptions(repositoryCreate([project("leo", "alpha")]), access), {
      owner: "leo",
      name: "alpha",
    })
    expect(result).toMatchObject({ success: false, code: "projects.forbidden" })
  })
})

describe("reader-all role", () => {
  const readerActor = { subject: "reader-subject", username: "projects", role: "own" as const }
  const readerRoles = (owners: string[]): Record<string, Role | "shared-member" | "reader-all" | undefined> =>
    Object.fromEntries([["projects", "own"], ...owners.map((owner) => [owner, "reader-all"])])

  test("owner-less list includes every owner with the owner field", async () => {
    const repository = repositoryCreate([
      project("leo", "alpha"),
      project("david", "beta"),
      project("shared", "gamma"),
      project("projects", "own"),
    ])
    const access = accessCreate(readerActor, readerRoles(["leo", "david", "shared"]))
    const listed = await projectListUseCase(useCaseOptions(repository, access))
    expect(listed.success).toBe(true)
    if (!listed.success) return
    expect(listed.data.projects.map((item) => [item.owner, item.name]).sort()).toEqual([
      ["david", "beta"],
      ["leo", "alpha"],
      ["projects", "own"],
      ["shared", "gamma"],
    ])
    expect(listed.data.projects.every((item) => typeof item.owner === "string")).toBe(true)
  })

  test("per-owner list and get and history are readable", async () => {
    const repository = repositoryCreate([project("leo", "alpha"), project("leo", "beta")])
    const access = accessCreate(readerActor, readerRoles(["leo"]))
    const perOwner = await projectListUseCase(useCaseOptions(repository, access), { owner: "leo" })
    expect(perOwner).toMatchObject({ success: true, data: { projects: [{ owner: "leo" }, { owner: "leo" }] } })
    const got = await projectGetUseCase(useCaseOptions(repository, access), { owner: "leo", name: "alpha" })
    expect(got.success).toBe(true)
    const history = await projectHistory(useCaseOptions(repository, access), { owner: "leo", name: "alpha" }, 5)
    expect(history.success).toBe(true)
    expect(repository.calls.history).toEqual([{ key: { owner: "leo", name: "alpha" }, limit: 5 }])
  })

  test("every write path is forbidden for reader-all", async () => {
    const repository = repositoryCreate([project("leo", "alpha")])
    const access = accessCreate(readerActor, readerRoles(["leo"]))
    const options = useCaseOptions(repository, access, { from: 3000, to: 3999 })
    const key = { owner: "leo", name: "alpha" }
    const created = await projectCreate(
      options,
      { owner: "leo", name: "new-one" },
      { expectedRevision: currentRevision },
    )
    const edited = await projectEdit(
      options,
      key,
      { owner: "leo", name: "alpha", description: "x" },
      {
        expectedRevision: currentRevision,
      },
    )
    const deleted = await projectDelete(options, key, { expectedRevision: currentRevision })
    const serviceDeleted = await projectServiceDelete(options, key, "default", { expectedRevision: currentRevision })
    const moved = await projectMove(options, key, "david", undefined, { expectedRevision: currentRevision })
    for (const result of [created, edited, deleted, serviceDeleted, moved]) {
      expect(result).toMatchObject({ success: false, code: "projects.forbidden" })
    }
    expect(repository.calls.create).toHaveLength(0)
    expect(repository.calls.edit).toHaveLength(0)
    expect(repository.calls.delete).toHaveLength(0)
    expect(repository.calls.transact).toHaveLength(0)
  })

  test("reader-all never widens into other roles or unlisted reads", async () => {
    const repository = repositoryCreate([project("leo", "alpha")])
    const access = accessCreate(readerActor, { leo: "reader-all" })
    const listed = await projectListUseCase(useCaseOptions(repository, access), { owner: "leo" })
    expect(listed.success).toBe(true)
    const strangerAccess = accessCreate({ subject: null, username: "nobody", role: undefined }, { leo: "reader-all" })
    const denied = await projectGetUseCase(useCaseOptions(repository, strangerAccess), { owner: "leo", name: "alpha" })
    expect(denied).toMatchObject({ success: false })
  })
})
