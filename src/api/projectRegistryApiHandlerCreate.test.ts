import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { GitStoreCommitInfo } from "#git-store"
import { createResult, createResultError, createResultErrorCode, type Result } from "#result"
import pkg from "../../package.json" with { type: "json" }
import { caddyAccessLogFixture } from "../../test/fixtures/caddyAccessLogFixture.js"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { Role } from "../access/Role.js"
import type {
  ProjectAccessLogPage,
  ProjectAccessLogReadOptions,
  ProjectAccessLogSource,
} from "../access-log/ProjectAccessLogSource.js"
import type { CaddyApplication } from "../caddy/CaddyApplication.js"
import { caddyConfigGenerate } from "../caddy/caddyConfigGenerate.js"
import { projectRegistryCliRequest } from "../cli/projectRegistryCliRequest.js"
import type { DevLeaseTracking } from "../dev/DevLeaseTracking.js"
import type { DevLeaseRecord } from "../dev/devLeaseRecordSchema.js"
import type { DevLeaseTrackingState } from "../dev/devLeaseTrackingState.js"
import { projectDocsPublicationStoreCreate } from "../docs/projectDocsPublicationStoreCreate.js"
import type { ManagedServices } from "../managed-service/ManagedServices.js"
import type { Project } from "../project/Project.js"
import type { ProjectKey } from "../project/projectKey.js"
import { projectMigrate } from "../project/projectMigrate.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import type { ProjectRepositoryTransactionOptions } from "../project-store/ProjectRepositoryTransactionOptions.js"
import { projectRepositoryOpen } from "../project-store/projectRepositoryOpen.js"
import type { ProjectRegistryDaemonRequestContext } from "../runtime/ProjectRegistryDaemonRequestContext.js"
import { projectRegistryDaemonServerDefault } from "../runtime/projectRegistryDaemonServerDefault.js"
import type { UserDefaultDomainMutation } from "../user-default-domain/UserDefaultDomainMutation.js"
import { projectRegistryApiHandlerCreate as projectRegistryApiHandlerCreateProduction } from "./projectRegistryApiHandlerCreate.js"

const revision = "a".repeat(40)
const nextRevision = "b".repeat(40)
const temporaryDirectories: string[] = []

type RepositoryFake = ProjectRepository & {
  historyKeys: ProjectKey[]
  ownerHistoryCalls: { owner: string; limit: number | undefined }[]
  defaultDomains: Record<string, string | null | undefined>
  defaultDomainCalls: string[]
  defaultDomainMutations: {
    owner: string
    domain: string | null
    options: { actor: string; expectedRevision: string }
  }[]
  reads: number
  projects: Project[]
  transactions: ProjectRepositoryTransactionOptions[]
  revision: string
  ownerHistoryResult?: Result<GitStoreCommitInfo[]>
}

type CaddyApplicationFake = Pick<CaddyApplication, "projectChange" | "regenerate" | "status"> & {
  projectChanges: number
  regenerations: number
}

type AccessLogSourceFake = ProjectAccessLogSource & {
  calls: { owner: string; name: string; options?: ProjectAccessLogReadOptions }[]
  result: Result<ProjectAccessLogPage>
}

function accessLogSourceCreate(result: Result<ProjectAccessLogPage>): AccessLogSourceFake {
  const source = {
    calls: [],
    result,
    read: async (project: { owner: string; name: string }, options?: ProjectAccessLogReadOptions) => {
      source.calls.push({ owner: project.owner, name: project.name, options })
      return source.result
    },
  } as AccessLogSourceFake
  return source
}

function socketAccessCreate(username: string, role: Role, ownerRoles: Record<string, Role | undefined>): ProjectAccess {
  return {
    actorResolve: async () => createResult({ subject: `${username}-subject`, username, role }),
    ownerRoleResolve: async (owner) => createResult(ownerRoles[owner]),
  }
}

function projectsCreate(): Project[] {
  const { caddy, ...proxy } = caddyConfigGenerateFixtures.proxy
  return [
    { ...proxy, labels: {}, caddy },
    {
      ...caddyConfigGenerateFixtures.static,
      owner: "david",
      name: "david-app",
      labels: {},
      caddy: {
        ...caddyConfigGenerateFixtures.static.caddy,
        port: 4100,
        domains: ["david.example"],
        path: "/home/david/projects/app",
      },
    },
  ]
}

function docsProjectCreate(
  owner: string,
  name: string,
  domains: string[],
  options: { docs?: boolean; disabled?: boolean } = {},
): Project {
  return {
    schemaVersion: 1,
    owner,
    name,
    order: 0,
    services: [],
    labels: {},
    caddy: {
      port: 4400,
      domains,
      path: "/srv/docs",
      access: "external",
      kind: "proxy",
      docs: options.docs ?? true,
      browse: false,
      headerUp: {},
      disabled: options.disabled ?? false,
      denyDotfiles: false,
      spa: false,
    },
  }
}

function commit(sha: string, date: string, message: string): GitStoreCommitInfo {
  return { sha, date, author: "project-registry", message }
}

function stableSerialize(value: unknown): string {
  return JSON.stringify(value, (_, nested) => {
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) return nested
    return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)))
  })
}

function repositoryCreate(): RepositoryFake {
  const projects = projectsCreate()
  const histories: Record<string, GitStoreCommitInfo[]> = {
    "leo/opencode": [commit("b".repeat(40), "2026-08-20T12:00:00.000Z", "edit leo/opencode")],
    "david/david-app": [commit("c".repeat(40), "2026-08-21T12:00:00.000Z", "edit david/david-app")],
  }
  const repository: RepositoryFake = {
    historyKeys: [],
    ownerHistoryCalls: [],
    defaultDomains: {},
    defaultDomainCalls: [],
    defaultDomainMutations: [],
    reads: 0,
    projects,
    transactions: [],
    revision,
    read: async () => {
      repository.reads += 1
      return createResult({ projects: repository.projects, revision: repository.revision })
    },
    get: async (key) => {
      const project = repository.projects.find((item) => item.owner === key.owner && item.name === key.name)
      return project === undefined
        ? createResultErrorCode("projectRepositoryGet", "project not found", "projects.not-found")
        : createResult({ project, revision: repository.revision })
    },
    getUserDefaultDomain: async (owner) => {
      repository.defaultDomainCalls.push(owner)
      return createResult({ owner, domain: repository.defaultDomains[owner], revision: repository.revision })
    },
    create: async (project, options) => {
      if (options.expectedRevision !== repository.revision) {
        return createResultErrorCode("projectRepositoryCreate", "revision mismatch", "projects.revision-conflict")
      }
      const value = project as Project
      if (repository.projects.some((item) => item.owner === value.owner && item.name === value.name)) {
        return createResultErrorCode("projectRepositoryCreate", "project already exists", "projects.conflict")
      }
      repository.projects.push(value)
      repository.revision = nextRevision
      return createResult(mutation("create", value, true, repository.revision))
    },
    edit: async (key, project, options) => {
      if (options.expectedRevision !== repository.revision) {
        return createResultErrorCode("projectRepositoryEdit", "revision mismatch", "projects.revision-conflict")
      }
      const index = repository.projects.findIndex((item) => item.owner === key.owner && item.name === key.name)
      if (index < 0) return createResultErrorCode("projectRepositoryEdit", "project not found", "projects.not-found")
      const value = project as Project
      const existingCanonical = projectMigrate(repository.projects[index])
      const valueCanonical = projectMigrate(value)
      const changed =
        !existingCanonical.success ||
        !valueCanonical.success ||
        stableSerialize(existingCanonical.data) !== stableSerialize(valueCanonical.data)
      if (changed) {
        repository.projects[index] = value
        repository.revision = nextRevision
      }
      return createResult(mutation("edit", key, changed, repository.revision))
    },
    delete: async (key, options) => {
      if (options.expectedRevision !== repository.revision) {
        return createResultErrorCode("projectRepositoryDelete", "revision mismatch", "projects.revision-conflict")
      }
      const index = repository.projects.findIndex((item) => item.owner === key.owner && item.name === key.name)
      if (index < 0) return createResultErrorCode("projectRepositoryDelete", "project not found", "projects.not-found")
      repository.projects.splice(index, 1)
      repository.revision = nextRevision
      return createResult(mutation("delete", key, true, repository.revision))
    },
    transact: async (options) => {
      repository.transactions.push(options)
      if (options.expectedRevision !== repository.revision) {
        return createResultErrorCode("projectRepositoryTransaction", "revision mismatch", "projects.revision-conflict")
      }
      const writes = options.writes as Project[]
      repository.projects = repository.projects
        .filter((project) => !options.removals.some((key) => key.owner === project.owner && key.name === project.name))
        .filter((project) => !writes.some((write) => write.owner === project.owner && write.name === project.name))
        .concat(writes)
      repository.revision = nextRevision
      return createResult({
        action: "transaction",
        changed: true,
        revision: nextRevision,
        localCommit: { status: "committed", revision: nextRevision },
        push: { requested: false, status: "not-requested" },
        written: writes.map(({ owner, name }) => ({ owner, name })),
        removed: options.removals,
      })
    },
    migrate: async () => createResultError("projectRepositoryMigration", "not implemented"),
    setUserDefaultDomain: async (owner, domain, options) => {
      repository.defaultDomainMutations.push({ owner, domain, options })
      if (options.expectedRevision !== repository.revision) {
        return createResultErrorCode(
          "projectRepositorySetUserDefaultDomain",
          "revision mismatch",
          "projects.revision-conflict",
        )
      }
      repository.defaultDomains[owner] = domain
      repository.revision = nextRevision
      return createResult(defaultDomainMutation(owner, domain, repository.revision))
    },
    history: async (key) => {
      if (key === undefined) return createResultError("test", "unscoped history is forbidden")
      repository.historyKeys.push(key)
      return createResult(histories[`${key.owner}/${key.name}`] ?? [])
    },
    ownerHistory: async (owner, limit) => {
      repository.ownerHistoryCalls.push({ owner, limit })
      if (repository.ownerHistoryResult !== undefined) return repository.ownerHistoryResult
      const ownerHistory =
        owner === "leo"
          ? [
              commit("d".repeat(40), "2026-08-21T12:00:00.000Z", "edit leo/second"),
              commit("b".repeat(40), "2026-08-20T12:00:00.000Z", "edit leo/opencode"),
            ]
          : (histories["david/david-app"] ?? [])
      return createResult(limit === undefined ? ownerHistory : ownerHistory.slice(0, limit))
    },
    readiness: async () => createResult({ ready: true, clean: true, revision: repository.revision }),
    recover: async () => createResult({ ready: true, clean: true, revision: repository.revision }),
  }
  return repository
}

function mutation(
  action: ProjectRepositoryMutation["action"],
  key: ProjectKey,
  changed: boolean,
  mutationRevision: string,
): ProjectRepositoryMutation {
  return {
    action,
    key: { owner: key.owner, name: key.name },
    changed,
    revision: mutationRevision,
    localCommit: { status: changed ? "committed" : "unchanged", revision: mutationRevision },
    push: { requested: false, status: "not-requested" },
  }
}

function defaultDomainMutation(
  owner: string,
  domain: string | null,
  mutationRevision: string,
): UserDefaultDomainMutation {
  return {
    action: domain === null ? "unset" : "set",
    owner,
    domain,
    changed: true,
    revision: mutationRevision,
    localCommit: { status: "committed", revision: mutationRevision },
    push: { requested: false, status: "not-requested" },
  }
}

function caddyApplicationCreate(): CaddyApplicationFake {
  const application: CaddyApplicationFake = {
    projectChanges: 0,
    regenerations: 0,
    projectChange: async () => {
      application.projectChanges += 1
      return createResult({ revision: nextRevision, changed: true, applied: true, attempts: 1 })
    },
    regenerate: async () => {
      application.regenerations += 1
      return createResult({ revision: nextRevision, changed: true, applied: true, attempts: 1 })
    },
    status: () => ({ desiredRevision: revision, appliedRevision: revision, pending: false, lastSuccess: 42 }),
  }
  return application
}

function projectRegistryApiHandlerCreate(
  options: Parameters<typeof projectRegistryApiHandlerCreateProduction>[0],
): ReturnType<typeof projectRegistryApiHandlerCreateProduction> {
  return projectRegistryApiHandlerCreateProduction({
    ...options,
    socketAccessResolve:
      options.socketAccessResolve ??
      (async (username) => createResult(socketAccessCreate(username, "own", { [username]: "own" }))),
  })
}

async function requestJson(
  handler: ReturnType<typeof projectRegistryApiHandlerCreate>,
  path: string,
  context: ProjectRegistryDaemonRequestContext,
  method = "GET",
  body?: unknown,
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await handler(
    new Request(`http://localhost${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? undefined : { "content-type": "application/json" },
    }),
    context,
  )
  return { response, body: (await response.json()) as Record<string, unknown> }
}

async function requestRaw(
  handler: ReturnType<typeof projectRegistryApiHandlerCreate>,
  path: string,
  context: ProjectRegistryDaemonRequestContext,
  method: string,
  body: string,
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await handler(
    new Request(`http://localhost${path}`, {
      method,
      body,
      headers: { "content-type": "application/json" },
    }),
    context,
  )
  return { response, body: (await response.json()) as Record<string, unknown> }
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop()
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
  }
})

describe("project reload API", () => {
  const path = "/api/v1/users/david/projects/david-app/reload"

  test("authorizes like fix-acl, then reapplies Caddy for the project's static roots", async () => {
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository: repositoryCreate(), caddyApplication: application })
    const anonymous = await requestJson(handler, path, { transport: "http" }, "POST")
    const otherOwner = await requestJson(handler, path, { transport: "unix", username: "leo" }, "POST")
    const missing = await requestJson(
      handler,
      "/api/v1/users/david/projects/missing/reload",
      { transport: "unix", username: "david" },
      "POST",
    )
    const wrongMethod = await requestJson(handler, path, { transport: "unix", username: "david" })
    expect(anonymous.response.status).toBe(401)
    expect(otherOwner.response.status).toBe(403)
    expect(missing.response.status).toBe(404)
    expect(wrongMethod.response.status).toBe(405)
    expect(wrongMethod.response.headers.get("allow")).toBe("POST")
    expect(application.projectChanges).toBe(0)

    const reloaded = await requestJson(handler, path, { transport: "unix", username: "david" }, "POST")
    expect(reloaded.response.status).toBe(200)
    expect(reloaded.body).toMatchObject({
      success: true,
      data: { changed: true, applied: true, roots: ["/home/david/projects/app"] },
    })
    expect(application.projectChanges).toBe(1)
  })

  test("rejects projects without static services and reports an unapplied reload", async () => {
    const repository = repositoryCreate()
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "proxy-only",
      services: [{ id: "web", caddy: { kind: "proxy", port: 4104, domains: ["proxy.example"] } }],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const application = caddyApplicationCreate()
    application.projectChange = async () => {
      application.projectChanges += 1
      return createResult({ revision: "r", changed: false, applied: false, attempts: 1 })
    }
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })
    const proxyOnly = await requestJson(
      handler,
      "/api/v1/users/david/projects/proxy-only/reload",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(proxyOnly.response.status).toBe(409)
    expect(proxyOnly.body).toMatchObject({ error: { code: "projects.no-static-services" } })
    expect(application.projectChanges).toBe(0)

    const unapplied = await requestJson(handler, path, { transport: "unix", username: "david" }, "POST")
    expect(unapplied.response.status).toBe(503)
    expect(unapplied.body).toMatchObject({ error: { code: "caddy.unavailable", retryable: true } })
    expect(application.projectChanges).toBe(1)
  })
})

describe("project static ACL repair API", () => {
  const path = "/api/v1/users/david/projects/david-app/fix-acl"
  const root = "/home/david/projects/app"

  test("root Caddy identity acknowledges repair without invoking ACL tools", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      caddyUser: "root",
    })
    const result = await requestJson(handler, path, { transport: "unix", username: "david" }, "POST")
    expect(result.response.status).toBe(200)
    expect(result.body).toMatchObject({ success: true, data: { roots: [{ root, entries: 0, skipped: "caddy-root" }] } })
  })

  test("returns a delayed ACL repair result over a real Bun Unix socket after the default idle timeout", async () => {
    const directory = mkdtempSync(join(tmpdir(), "project-registry-acl-timeout-"))
    const socket = join(directory, "daemon.sock")
    let repairs = 0
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        repairs += 1
        await new Promise<void>((resolve) => setTimeout(resolve, 11_000))
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    let server: Awaited<ReturnType<ReturnType<typeof projectRegistryDaemonServerDefault>>> | undefined
    try {
      server = await projectRegistryDaemonServerDefault()({
        unix: socket,
        fetch: (request) => handler(request, { transport: "unix", username: "david" }),
      })
      const result = await projectRegistryCliRequest(socket, path, { method: "POST" })
      expect(result).toEqual(createResult({ roots: [{ root, entries: 1 }] }))
      expect(repairs).toBe(1)
    } finally {
      await Promise.resolve(server?.stop({ closeActiveConnections: true }))
      rmSync(directory, { recursive: true, force: true })
    }
  }, 20_000)

  test("requires authentication and project owner authorization before invoking the helper", async () => {
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const anonymous = await requestJson(handler, path, { transport: "http" }, "POST")
    const otherOwner = await requestJson(handler, path, { transport: "unix", username: "leo" }, "POST")
    const missing = await requestJson(
      handler,
      "/api/v1/users/david/projects/missing/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    const wrongMethod = await requestJson(handler, path, { transport: "unix", username: "david" })
    expect(anonymous.response.status).toBe(401)
    expect(otherOwner.response.status).toBe(403)
    expect(missing.response.status).toBe(404)
    expect(wrongMethod.response.status).toBe(405)
    expect(wrongMethod.response.headers.get("allow")).toBe("POST")
    expect(calls).toEqual([])

    const authorized = await requestJson(handler, path, { transport: "unix", username: "david" }, "POST", {
      path: "/etc",
    })
    expect(authorized.response.status).toBe(200)
    expect(authorized.body).toMatchObject({ success: true, data: { roots: [{ root, entries: 1 }] } })
    const http = await requestJson(
      handler,
      path,
      {
        transport: "http",
        access: socketAccessCreate("david", "own", { david: "own" }),
      },
      "POST",
    )
    expect(http.response.status).toBe(200)
    expect(calls).toEqual([root, root])
  })

  test("repairs only static Caddy roots, including distinct services, and deduplicates shared roots", async () => {
    const repository = repositoryCreate()
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "static-multi",
      services: [
        { id: "web", caddy: { kind: "static", port: 4101, domains: ["web.example"], path: root } },
        { id: "alias", caddy: { kind: "static", port: 4102, domains: ["alias.example"], path: root } },
        { id: "docs", caddy: { kind: "static", port: 4103, domains: ["docs.example"], path: "/home/david/wiki" } },
        { id: "proxy", caddy: { kind: "proxy", port: 4104, domains: ["proxy.example"], path: "/etc" } },
        { id: "worker" },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: { owner: string; root: string }[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (owner, staticRoot) => {
        calls.push({ owner, root: staticRoot })
        return createResult({ root: staticRoot, entries: 3 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/static-multi/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(200)
    expect(response.body).toMatchObject({
      data: {
        roots: [
          { root, entries: 3 },
          { root: "/home/david/wiki", entries: 3 },
        ],
      },
    })
    expect(calls).toEqual([
      { owner: "david", root },
      { owner: "david", root: "/home/david/wiki" },
    ])
  })

  test("skips disabled, externally owned and Pages-only static services while repairing locally served roots", async () => {
    const repository = repositoryCreate()
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "local-static",
      services: [
        {
          id: "disabled",
          caddy: {
            kind: "static",
            port: 4101,
            path: "/etc/disabled",
            domains: ["disabled.example"],
            disabled: true,
            docs: true,
            docsPath: "/etc/disabled-docs",
          },
        },
        {
          id: "external",
          ownership: "external",
          caddy: { kind: "static", port: 4101, path: "/etc/external", domains: ["external.example"] },
        },
        { id: "pages", caddy: { kind: "static", port: 4101, path: "/etc/pages", domains: ["site.pages.dev"] } },
        { id: "local", caddy: { kind: "static", port: 4101, path: root, domains: ["site.pages.dev", "site.example"] } },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/local-static/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(200)
    expect(response.body).toMatchObject({ data: { roots: [{ root, entries: 1 }] } })
    expect(calls).toEqual([root])
  })

  test("reports no locally served static roots when every static service is skipped", async () => {
    const repository = repositoryCreate()
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "remote-static",
      services: [
        {
          id: "disabled",
          caddy: { kind: "static", port: 4101, path: root, domains: ["disabled.example"], disabled: true },
        },
        {
          id: "external",
          ownership: "external",
          caddy: { kind: "static", port: 4101, path: root, domains: ["external.example"] },
        },
        { id: "pages", caddy: { kind: "static", port: 4101, path: root, domains: ["site.pages.dev"] } },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/remote-static/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(409)
    expect(response.body).toMatchObject({ error: { code: "projects.no-static-services" } })
    expect(calls).toEqual([])
  })

  test("repairs explicit served docsPath only when docs are enabled and deduplicates shared paths", async () => {
    const repository = repositoryCreate()
    const docsRoot = "/home/david/wiki"
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "static-docs",
      services: [
        {
          id: "web",
          caddy: { kind: "static", port: 4101, path: root, domains: ["web.example"], docs: true, docsPath: docsRoot },
        },
        {
          id: "alias",
          caddy: { kind: "static", port: 4101, path: root, domains: ["alias.example"], docs: true, docsPath: docsRoot },
        },
        {
          id: "same",
          caddy: { kind: "static", port: 4101, path: root, domains: ["same.example"], docs: true, docsPath: root },
        },
        {
          id: "off",
          caddy: {
            kind: "static",
            port: 4101,
            path: root,
            domains: ["off.example"],
            docs: false,
            docsPath: "/etc/not-served",
          },
        },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/static-docs/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(200)
    expect(response.body).toMatchObject({
      data: {
        roots: [
          { root, entries: 1 },
          { root: docsRoot, entries: 1 },
        ],
      },
    })
    expect(calls).toEqual([root, docsRoot])
  })

  test("allows a shared project docs root under every shared root but rejects it for private owners", async () => {
    for (const [owner, docsRoot] of [
      ["shared", "/projects/example/docs"],
      ["shared", "/servers/example/docs"],
      ["shared", "/adaptive/example/docs"],
      ["david", "/projects/example/docs"],
      ["david", "/servers/example/docs"],
    ] as const) {
      const repository = repositoryCreate()
      const projectR = projectMigrate({
        schemaVersion: 2,
        owner,
        name: "static-docs",
        services: [
          {
            id: "web",
            caddy: { kind: "static", port: 4101, path: root, domains: ["web.example"], docs: true, docsPath: docsRoot },
          },
        ],
      })
      expect(projectR.success).toBe(true)
      if (!projectR.success) return
      repository.projects.push(projectR.data)
      const calls: string[] = []
      const handler = projectRegistryApiHandlerCreate({
        repository,
        caddyApplication: caddyApplicationCreate(),
        projectStaticAclRepair: async (_owner, staticRoot) => {
          calls.push(staticRoot)
          return createResult({ root: staticRoot, entries: 1 })
        },
      })
      const response = await requestJson(
        handler,
        `/api/v1/users/${owner}/projects/static-docs/fix-acl`,
        { transport: "unix", username: owner },
        "POST",
      )
      expect(response.response.status).toBe(owner === "shared" ? 200 : 500)
      expect(calls).toEqual(owner === "shared" ? [root, docsRoot] : [])
    }
  })

  test("rejects a served docsPath outside the owner allowlist before modifying any root", async () => {
    const repository = repositoryCreate()
    const docsRoot = "/home/other/projects/docs"
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "unsafe-docs",
      services: [
        {
          id: "web",
          caddy: { kind: "static", port: 4101, path: root, domains: ["web.example"], docs: true, docsPath: docsRoot },
        },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/unsafe-docs/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(500)
    expect(response.body).toMatchObject({
      error: { code: "projects.acl-repair-failed", message: expect.stringContaining("outside owner projects/wiki") },
    })
    expect(calls).toEqual([])
  })

  test("rejects a NUL-containing served docsPath before invoking ACL repair", async () => {
    const repository = repositoryCreate()
    const docsRoot = "/home/david/projects/docs\0suffix"
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "nul-docs",
      services: [
        {
          id: "web",
          caddy: { kind: "static", port: 4101, path: root, domains: ["web.example"], docs: true, docsPath: docsRoot },
        },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/nul-docs/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(500)
    expect(response.body).toMatchObject({
      error: { code: "projects.acl-repair-failed", message: expect.stringContaining("outside owner projects/wiki") },
    })
    expect(calls).toEqual([])
  })

  test("reports projects with no static Caddy services without invoking ACL repair", async () => {
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) => {
        calls.push(staticRoot)
        return createResult({ root: staticRoot, entries: 1 })
      },
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/leo/projects/opencode/fix-acl",
      { transport: "unix", username: "leo" },
      "POST",
    )
    expect(response.response.status).toBe(409)
    expect(response.body).toMatchObject({
      error: { code: "projects.no-static-services", message: expect.stringContaining("no static") },
    })
    expect(calls).toEqual([])
  })

  test("surfaces the failing root and helper error rather than reporting success", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async () => createResultError("projectStaticAclRepair", "setfacl failed: denied"),
    })
    const response = await requestJson(handler, path, { transport: "unix", username: "david" }, "POST")
    expect(response.response.status).toBe(500)
    expect(response.body).toMatchObject({
      error: {
        code: "projects.acl-repair-failed",
        op: "projectStaticAclRepair",
        message: `Partial ACL repair (completed roots: none; failing root: ${root}): setfacl failed: denied`,
      },
    })
  })

  test("reports completed and failing roots when a later root repair fails", async () => {
    const repository = repositoryCreate()
    const projectR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "partial-static",
      services: [
        { id: "web", caddy: { kind: "static", port: 4101, domains: ["web.example"], path: root } },
        { id: "docs", caddy: { kind: "static", port: 4102, domains: ["docs.example"], path: "/home/david/wiki" } },
      ],
    })
    expect(projectR.success).toBe(true)
    if (!projectR.success) return
    repository.projects.push(projectR.data)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectStaticAclRepair: async (_owner, staticRoot) =>
        staticRoot === root
          ? createResult({ root: staticRoot, entries: 1 })
          : createResultError("projectStaticAclRepair", "Partial ACL repair may have occurred: setfacl failed"),
    })
    const response = await requestJson(
      handler,
      "/api/v1/users/david/projects/partial-static/fix-acl",
      { transport: "unix", username: "david" },
      "POST",
    )
    expect(response.response.status).toBe(500)
    expect(response.body).toMatchObject({
      error: {
        code: "projects.acl-repair-failed",
        message: `Partial ACL repair (completed roots: ${root}; failing root: /home/david/wiki): Partial ACL repair may have occurred: setfacl failed`,
      },
    })
  })
})

describe("projectRegistryApiHandlerCreate", () => {
  test("serves owner-scoped versioned list, get, history, config, and status reads", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const listed = await requestJson(handler, "/api/v1/users/leo/projects", leo)
    expect(listed.response.status).toBe(200)
    expect(listed.body).toMatchObject({
      success: true,
      data: { revision, projects: [{ owner: "leo", name: "opencode", labels: {} }] },
    })

    const project = await requestJson(handler, "/api/v1/users/leo/projects/opencode", leo)
    expect(project.response.status).toBe(200)
    expect(project.body).toMatchObject({
      success: true,
      data: { revision, project: { owner: "leo", name: "opencode", labels: {} } },
    })

    const history = await requestJson(handler, "/api/v1/users/leo/projects/opencode/history?limit=1", leo)
    expect(history.response.status).toBe(200)
    expect(history.body).toMatchObject({ success: true, data: [{ message: "edit leo/opencode" }] })

    const config = await requestJson(handler, "/api/v1/caddy/config", leo)
    expect(config.response.status).toBe(200)
    expect(config.body).toMatchObject({ success: true, data: { projectCount: 1, summary: [{ owner: "leo" }] } })
    expect(JSON.stringify(config.body)).toContain("opencode.example")
    expect(JSON.stringify(config.body)).not.toContain("david.example")

    const status = await requestJson(handler, "/api/v1/caddy/status", leo)
    expect(status.response.status).toBe(200)
    expect(status.body).toEqual({
      success: true,
      data: { desiredRevision: revision, appliedRevision: revision, pending: false, lastSuccess: 42 },
    })

    const version = await requestJson(handler, "/api/v1/version", leo)
    expect(version.response.status).toBe(200)
    expect(version.body).toEqual({ success: true, data: { version: pkg.version } })
  })

  test("allocates the next free port around live listeners for any authenticated owner", async () => {
    const repository = repositoryCreate()
    const listening = [3000, 3001]
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      portRange: { from: 3000, to: 3999 },
      listeningPorts: async () => ({ success: true, data: listening }),
    })

    const next = await requestJson(handler, "/api/v1/ports/next", { transport: "unix", username: "leo" })

    expect(next.response.status).toBe(200)
    expect(next.body).toEqual({ success: true, data: { port: 3002 } })
  })

  test("adds Cloudflare DNS status alongside Caddy status without changing the envelope", async () => {
    const cloudflareDns = {
      enabled: true,
      pendingProjects: 1,
      pendingDeletions: 2,
      trackingBlocked: false,
      lastSuccess: 1_700_000_000_000,
      errors: [
        {
          owner: "leo",
          project: "opencode",
          hostname: "opencode.example",
          operation: "reconcile",
          errorMessage: "Cloudflare DNS request failed",
          attempts: 2,
          occurredAt: 1_700_000_000_000,
          nextRetryAt: 1_700_000_060_000,
          statusCode: 503,
          cloudflareCode: 10000,
        },
      ],
    }
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      cloudflareDnsStatus: () => cloudflareDns,
    })
    const leo = { transport: "unix", username: "leo" } as const

    const status = await requestJson(handler, "/api/v1/caddy/status", leo)

    expect(status.response.status).toBe(200)
    expect(status.body).toEqual({
      success: true,
      data: {
        desiredRevision: revision,
        appliedRevision: revision,
        pending: false,
        lastSuccess: 42,
        cloudflareDns,
      },
    })
  })

  test("scopes DNS diagnostics to the authenticated owner without hiding global tracking failures", async () => {
    const common = { operation: "record-create", attempts: 1, occurredAt: 42 }
    const ownError = { ...common, owner: "leo", project: "opencode", errorMessage: "DNS permission denied" }
    const globalError = { ...common, operation: "tracking", errorMessage: "tracking-read-failed" }
    const errors = [
      ownError,
      { ...common, owner: "david", project: "private-project", hostname: "private.example", errorMessage: "hidden" },
      { ...common, recordId: "unknown-owner-record", errorMessage: "hidden" },
      globalError,
    ]
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      cloudflareDnsStatus: () => ({
        enabled: true,
        pendingProjects: 2,
        pendingDeletions: 1,
        trackingBlocked: true,
        errors,
      }),
    })

    const status = await requestJson(handler, "/api/v1/caddy/status", { transport: "unix", username: "leo" })

    expect(status.response.status).toBe(200)
    expect(status.body).toMatchObject({
      data: { cloudflareDns: { pendingProjects: 2, pendingDeletions: 1, errors: [ownError, globalError] } },
    })
    expect(JSON.stringify(status.body)).not.toContain("private-project")
    expect(JSON.stringify(status.body)).not.toContain("private.example")
    expect(JSON.stringify(status.body)).not.toContain("unknown-owner-record")
    expect(errors).toHaveLength(4)
  })

  test("scopes private TLS diagnostics to the authenticated owner without hiding global failures", async () => {
    const common = { operation: "tls-token", attempts: 1, occurredAt: 42 }
    const ownError = { ...common, owner: "leo", hostname: "deep.api.wonder1.de", errorMessage: "missing token" }
    const globalError = { ...common, errorMessage: "snapshot failed" }
    const errors = [
      ownError,
      { ...common, owner: "david", hostname: "x.david-siewert.com", errorMessage: "hidden" },
      globalError,
    ]
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      privateTlsStatus: () => ({
        enabled: true,
        pendingOwners: 1,
        enrolled: [],
        wildcardCovered: [],
        proven: [],
        challengeResolvers: ["1.1.1.1"],
        errors,
      }),
    })

    const status = await requestJson(handler, "/api/v1/caddy/status", { transport: "unix", username: "leo" })

    expect(status.response.status).toBe(200)
    expect(status.body).toMatchObject({
      data: { privateTls: { pendingOwners: 1, errors: [ownError, globalError] } },
    })
    expect(JSON.stringify(status.body)).not.toContain("x.david-siewert.com")
    expect(errors).toHaveLength(3)
  })

  test("uses the authenticated HTTP actor rather than a missing socket username for DNS diagnostic ownership", async () => {
    const own = {
      owner: "leo",
      project: "app",
      operation: "reconcile",
      errorMessage: "permission denied",
      attempts: 1,
      occurredAt: 42,
    }
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      cloudflareDnsStatus: () => ({
        enabled: true,
        pendingProjects: 1,
        pendingDeletions: 0,
        trackingBlocked: false,
        errors: [own, { ...own, owner: "david", hostname: "private.example" }],
      }),
    })
    const result = await requestJson(handler, "/api/v1/caddy/status", {
      transport: "http",
      access: socketAccessCreate("leo", "own", {}),
    })
    expect(result.response.status).toBe(200)
    expect(result.body).toMatchObject({ data: { cloudflareDns: { errors: [own] } } })
    expect(JSON.stringify(result.body)).not.toContain("private.example")
  })

  test("omits Cloudflare DNS status when the queue is unavailable and keeps Caddy health", async () => {
    const withoutAccessor = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
    })
    const throwingAccessor = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      cloudflareDnsStatus: () => {
        throw new Error("DNS queue unavailable")
      },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const missing = await requestJson(withoutAccessor, "/api/v1/caddy/status", leo)
    expect(missing.response.status).toBe(200)
    expect(missing.body).toEqual({
      success: true,
      data: { desiredRevision: revision, appliedRevision: revision, pending: false, lastSuccess: 42 },
    })
    expect("cloudflareDns" in (missing.body.data as Record<string, unknown>)).toBe(false)

    const degraded = await requestJson(throwingAccessor, "/api/v1/caddy/status", leo)
    expect(degraded.response.status).toBe(200)
    expect(degraded.body).toEqual(missing.body)
  })

  test("serves Caddy and DNS status without depending on repository readiness", async () => {
    const repository = repositoryCreate()
    repository.readiness = async () => createResultError("projectRepositoryReadiness", "repository is unavailable")
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      cloudflareDnsStatus: () => ({
        enabled: true,
        pendingProjects: 0,
        pendingDeletions: 0,
        trackingBlocked: false,
        errors: [],
      }),
    })
    const leo = { transport: "unix", username: "leo" } as const

    const status = await requestJson(handler, "/api/v1/caddy/status", leo)

    expect(status.response.status).toBe(200)
    expect(status.body).toMatchObject({
      success: true,
      data: {
        desiredRevision: revision,
        cloudflareDns: { enabled: true, pendingProjects: 0, pendingDeletions: 0, trackingBlocked: false },
      },
    })
  })

  test("returns a safe Caddy status error when the status read fails", async () => {
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: {
        projectChange: application.projectChange,
        regenerate: application.regenerate,
        status: () => {
          throw new Error("Caddy status unavailable")
        },
      },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const status = await requestJson(handler, "/api/v1/caddy/status", leo)

    expect(status.response.status).toBe(500)
    expect(status.body).toEqual({
      success: false,
      error: {
        code: "platform.internal",
        message: "Caddy status is unavailable.",
        op: "projectRegistryApiCaddyStatus",
        status: 500,
        retryable: false,
        details: {},
      },
    })
  })

  test("keeps legacy read aliases usable while scoping all data to the socket owner", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const listed = await requestJson(handler, "/projects", leo)
    expect(listed.body).toMatchObject({
      success: true,
      data: [{ name: "opencode", user: "leo", port: 4096, domains: ["opencode.example", "oc.example"] }],
    })
    expect(JSON.stringify(listed.body)).not.toContain("david-app")

    const project = await requestJson(handler, "/projects/opencode", leo)
    expect(project.body).toMatchObject({ success: true, data: { name: "opencode", user: "leo", port: 4096 } })

    const summary = await requestJson(handler, "/config?summary=1", leo)
    expect(summary.body).toMatchObject({ success: true, data: [{ name: "opencode", user: "leo", port: 4096 }] })
    expect(JSON.stringify(summary.body)).not.toContain("david")

    const selectedResponse = await handler(new Request("http://localhost/config?select=opencode&pretty=1"), leo)
    expect(selectedResponse.status).toBe(200)
    const selected = (await selectedResponse.json()) as unknown[]
    expect(selected).toHaveLength(1)
    expect(JSON.stringify(selected)).toContain("opencode.example")
    expect(JSON.stringify(selected)).not.toContain("david.example")

    const hiddenSelection = await requestJson(handler, "/config?select=david-app", leo)
    expect(hiddenSelection.response.status).toBe(404)
    expect(hiddenSelection.body).toMatchObject({ success: false, code: "caddy.not-found" })

    const namedHistory = await requestJson(handler, "/history?name=opencode", leo)
    expect(namedHistory.body).toMatchObject({ success: true, data: [{ message: "edit leo/opencode" }] })

    repository.historyKeys.length = 0
    repository.ownerHistoryCalls.length = 0
    const ownerHistory = await requestJson(handler, "/history?limit=1", leo)
    expect(ownerHistory.body).toMatchObject({ success: true, data: [{ message: "edit leo/second" }] })
    expect(repository.ownerHistoryCalls).toEqual([{ owner: "leo", limit: 1 }])
    expect(repository.historyKeys).toEqual([])

    repository.ownerHistoryCalls.length = 0
    const davidHistory = await requestJson(handler, "/history", { transport: "unix", username: "david" })
    expect(davidHistory.body).toMatchObject({ success: true, data: [{ message: "edit david/david-app" }] })
    expect(repository.ownerHistoryCalls).toEqual([{ owner: "david", limit: undefined }])
    expect(repository.historyKeys).toEqual([])
  })

  test("maps owner history repository failures through the legacy error envelope", async () => {
    const repository = repositoryCreate()
    repository.ownerHistoryResult = createResultErrorCode(
      "projectRepositoryOwnerHistory",
      "worktree is dirty",
      "projects.conflict",
    )
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })

    const history = await requestJson(handler, "/history?limit=2", { transport: "unix", username: "leo" })

    expect(history.response.status).toBe(409)
    expect(history.body).toEqual({
      success: false,
      op: "projectRepositoryOwnerHistory",
      errorMessage: "worktree is dirty",
      code: "projects.conflict",
    })
    expect(repository.ownerHistoryCalls).toEqual([{ owner: "leo", limit: 2 }])
    expect(repository.historyKeys).toEqual([])
  })

  test("does not classify unstructured result messages as HTTP errors", async () => {
    const repository = repositoryCreate()
    repository.ownerHistoryResult = createResultError("projectRepositoryOwnerHistory", "project not found")
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })

    const history = await requestJson(handler, "/history?limit=2", {
      transport: "unix",
      username: "leo",
    })

    expect(history.response.status).toBe(500)
    expect(history.body).toMatchObject({ success: false, code: "platform.internal" })
  })

  test("isolates leo and david and rejects cross-owner versioned reads before repository access", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const david = { transport: "unix", username: "david" } as const

    const davidProjects = await requestJson(handler, "/api/v1/users/david/projects", david)
    expect(davidProjects.body).toMatchObject({
      success: true,
      data: { projects: [{ owner: "david", name: "david-app" }] },
    })

    const readsBefore = repository.reads
    const crossOwner = await requestJson(handler, "/api/v1/users/leo/projects", david)
    expect(crossOwner.response.status).toBe(403)
    expect(crossOwner.body).toMatchObject({
      success: false,
      error: { code: "projects.forbidden", status: 403, retryable: false, details: {} },
    })
    expect(repository.reads).toBe(readsBefore)

    const forgedIdentity = await requestJson(handler, "/api/v1/users/leo/projects?owner=leo", {
      transport: "unix",
      username: "david",
    })
    expect(forgedIdentity.response.status).toBe(403)

    const headerResponse = await handler(
      new Request("http://localhost/api/v1/users/leo/projects", { headers: { "x-user": "leo" } }),
      { transport: "unix", username: "david" },
    )
    expect(headerResponse.status).toBe(403)

    const hiddenLegacyProject = await requestJson(handler, "/projects/opencode", david)
    expect(hiddenLegacyProject.response.status).toBe(404)
    expect(hiddenLegacyProject.body).toMatchObject({ success: false, code: "projects.not-found" })
  })

  test("creates, updates, and deletes versioned owner projects and applies Caddy after each change", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: application,
      portRange: { from: 4100, to: 4199 },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const created = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "new-app",
      caddy: { domains: ["new.wonder1.de"] },
    })
    expect(created.response.status).toBe(201)
    expect(created.body).toMatchObject({
      success: true,
      data: { action: "create", changed: true, key: { owner: "leo", name: "new-app" } },
    })
    expect(repository.projects).toContainEqual(
      expect.objectContaining({
        owner: "leo",
        name: "new-app",
        labels: {},
        services: [
          expect.objectContaining({
            id: "default",
            ownership: "registry",
            caddy: expect.objectContaining({ port: 4101, docs: false }),
          }),
        ],
      }),
    )

    const updated = await requestJson(handler, "/api/v1/users/leo/projects/new-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      description: "updated",
    })
    expect(updated.response.status).toBe(200)
    expect(updated.body).toMatchObject({ success: true, data: { action: "edit", changed: true } })
    expect(repository.projects).toContainEqual(expect.objectContaining({ name: "new-app", description: "updated" }))

    const deleted = await requestJson(handler, "/api/v1/users/leo/projects/new-app", leo, "DELETE", {
      expectedRevision: nextRevision,
    })
    expect(deleted.response.status).toBe(200)
    expect(deleted.body).toMatchObject({ success: true, data: { action: "delete", changed: true } })
    expect(repository.projects.some((project) => project.name === "new-app")).toBe(false)
    expect(application.projectChanges).toBe(3)
  })

  test("notifies post-persistence creation work with normalized saved domains and respects noDns", async () => {
    const repository = repositoryCreate()
    const notifications: Array<{ project: Project; noDns: boolean }> = []
    const lifecycle: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectCreateAfterPersistence: (project, options) => notifications.push({ project, noDns: options.noDns }),
      projectEditAfterPersistence: (_previous, project) =>
        lifecycle.push(`edit:${repository.projects.some((entry) => entry === project)}`),
      projectDeleteAfterPersistence: (project) =>
        lifecycle.push(`delete:${repository.projects.some((entry) => entry === project)}`),
    })
    const leo = { transport: "unix", username: "leo" } as const

    const created = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "dns-app",
      caddy: { domains: [" Alias.Wonder1.De. "] },
    })
    expect(created.response.status).toBe(201)

    const skipped = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: nextRevision,
      name: "no-dns-app",
      noDns: true,
      caddy: { domains: ["skip.wonder1.de"] },
    })
    expect(skipped.response.status).toBe(201)

    const updated = await requestJson(handler, "/api/v1/users/leo/projects/dns-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      description: "updated",
    })
    expect(updated.response.status).toBe(200)

    const deleted = await requestJson(handler, "/api/v1/users/leo/projects/dns-app", leo, "DELETE", {
      expectedRevision: nextRevision,
    })
    expect(deleted.response.status).toBe(200)

    const failed = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "failed-dns-app",
      caddy: { domains: ["failed.wonder1.de"] },
    })
    expect(failed.response.status).toBe(409)
    expect(notifications).toHaveLength(2)
    expect(lifecycle).toEqual(["edit:true", "delete:false"])
    expect(notifications[0]).toMatchObject({ noDns: false, project: { name: "dns-app" } })
    expect(notifications[0]?.project.services).toMatchObject([{ caddy: { domains: ["alias.wonder1.de"] } }])
    expect(notifications[1]).toMatchObject({ noDns: true, project: { name: "no-dns-app" } })
  })

  test("round-trips canonical versioned services through create, edit, get, and list", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const
    const services = [
      {
        id: "api",
        units: ["api.service"],
        ownership: "external",
        caddy: {
          port: 4200,
          domains: ["api.wonder1.de"],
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
      { id: "worker", units: ["worker.service"], caddy: null, ownership: "registry" },
    ]

    const created = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      schemaVersion: 2,
      name: "services-app",
      description: "multi-service",
      labels: { team: "platform" },
      services,
    })
    expect(created.response.status).toBe(201)
    const privateServices = [
      { ...services[0], caddy: { ...(services[0] as { caddy: object }).caddy, networkVisibility: "private" } },
      services[1],
    ]
    expect(repository.projects).toContainEqual(expect.objectContaining({ schemaVersion: 2, services: privateServices }))

    const patched = await requestJson(handler, "/api/v1/users/leo/projects/services-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      schemaVersion: 2,
      description: "updated",
      services: [
        {
          id: "api",
          units: ["api.service"],
          caddy: {
            port: 4200,
            domains: ["api.wonder1.de"],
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
        { id: "worker", units: ["worker.service"], caddy: null, systemdManager: "david" },
      ],
    })
    expect(patched.response.status).toBe(200)
    const updatedServices = [services[0], { ...services[1], systemdManager: "david" }]
    const updatedPrivateServices = [privateServices[0], { ...privateServices[1], systemdManager: "david" }]

    const got = await requestJson(handler, "/api/v1/users/leo/projects/services-app", leo)
    expect(got.body).toMatchObject({
      success: true,
      data: {
        project: { schemaVersion: 2, description: "updated", services: updatedServices },
      },
    })
    const gotProject = (got.body as { data?: { project?: { services?: Array<{ ownership?: string }> } } }).data?.project
    expect(gotProject?.services?.[0]?.ownership).toBe("external")
    expect(gotProject?.services?.[1]?.ownership).toBe("registry")

    const listed = await requestJson(handler, "/api/v1/users/leo/projects", leo)
    expect(listed.body).toMatchObject({
      success: true,
      data: {
        projects: expect.arrayContaining([
          expect.objectContaining({ name: "services-app", schemaVersion: 2, services: updatedPrivateServices }),
        ]),
      },
    })
  })

  test("allocates an omitted port for a new sibling through the canonical PATCH API", async () => {
    const repository = repositoryCreate()
    const canonical = projectMigrate({
      schemaVersion: 2,
      owner: "leo",
      name: "opencode",
      services: [{ id: "web", units: [], ownership: "registry", caddy: { port: 3000, domains: ["web.example"] } }],
    })
    if (!canonical.success) return
    repository.projects = repository.projects.map((project) =>
      project.owner === "leo" && project.name === "opencode" ? canonical.data : project,
    )
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const patched = await requestJson(handler, "/api/v1/users/leo/projects/opencode", leo, "PATCH", {
      expectedRevision: revision,
      schemaVersion: 2,
      services: [
        { id: "web", units: [], ownership: "registry", caddy: { port: 3000, domains: ["web.example"] } },
        { id: "worker", units: [], ownership: "registry", caddy: { domains: ["worker.wonder1.de"] } },
      ],
    })

    expect(patched.response.status).toBe(200)
    expect(repository.projects.find((project) => project.name === "opencode")?.services).toMatchObject([
      { id: "web", caddy: { port: 3000 } },
      { id: "worker", caddy: { port: 3001, domains: ["worker.wonder1.de"] } },
    ])
  })

  test("atomically persists a portless external service before the creation callback", async () => {
    const repository = repositoryCreate()
    const persisted: Project[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      portRange: { from: 3100, to: 3100 },
      projectCreateAfterPersistence: (project) => persisted.push(project),
    })

    const created = await requestJson(
      handler,
      "/api/v1/users/leo/projects",
      { transport: "unix", username: "leo" },
      "POST",
      {
        expectedRevision: revision,
        schemaVersion: 2,
        name: "pages-app",
        services: [
          {
            id: "pages",
            units: [],
            ownership: "external",
            caddy: { domains: ["pages.wonder1.de"] },
          },
        ],
      },
    )

    expect(created.response.status).toBe(201)
    expect(persisted).toHaveLength(1)
    const saved = repository.projects.find((project) => project.name === "pages-app")
    expect(saved).toBe(persisted[0])
    expect(saved).toMatchObject({
      schemaVersion: 2,
      services: [{ id: "pages", ownership: "external", caddy: { port: 3100, domains: ["pages.wonder1.de"] } }],
    })
    if (saved?.schemaVersion !== 2) return
    expect(saved.services.map((service) => (typeof service === "string" ? service : service.ownership))).toEqual([
      "external",
    ])
  })

  test("preserves sibling ownership across API partial edits and post-persistence lifecycle callbacks", async () => {
    const repository = repositoryCreate()
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "leo",
      name: "ownership-app",
      services: [
        { id: "api", units: [], ownership: "external", caddy: { port: 4201, domains: ["api.example"] } },
        { id: "default", units: [], ownership: "registry", caddy: { port: 4202, domains: ["app.example"] } },
      ],
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    repository.projects.push(canonicalR.data)
    const events: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectEditAfterPersistence: (_previous, project) => {
        const ownerships = project.services.map((service) =>
          typeof service === "string" ? service : service.ownership,
        )
        events.push(`${repository.projects.includes(project)}:${ownerships.join(",")}`)
      },
    })
    const leo = { transport: "unix", username: "leo" } as const
    let expectedRevision = revision

    for (const patch of [
      { description: "edited" },
      { labels: { team: "platform" } },
      {
        schemaVersion: 2,
        services: [{ id: "api", caddy: { domains: ["api-new.example"] } }],
      },
    ]) {
      const updated = await requestJson(handler, "/api/v1/users/leo/projects/ownership-app", leo, "PATCH", {
        expectedRevision,
        ...patch,
      })
      expect(updated.response.status).toBe(200)
      expectedRevision = nextRevision
    }

    expect(events).toEqual(["true:external,registry", "true:external,registry", "true:external,registry"])
    expect(repository.projects.find((project) => project.name === "ownership-app")).toMatchObject({
      description: "edited",
      labels: { team: "platform" },
      services: [
        { id: "api", ownership: "external", caddy: { port: 4201, domains: ["api-new.example"] } },
        { id: "default", ownership: "registry" },
      ],
    })
  })

  test("generates a default project subdomain when the request omits domains", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      defaultUserDomains: { leo: "wonder1.de" },
    })

    const created = await requestJson(
      handler,
      "/api/v1/users/leo/projects",
      { transport: "unix", username: "leo" },
      "POST",
      {
        expectedRevision: revision,
        name: "api",
        caddy: {},
      },
    )

    expect(created.response.status).toBe(201)
    expect(repository.projects).toContainEqual(
      expect.objectContaining({
        name: "api",
        services: [expect.objectContaining({ caddy: expect.objectContaining({ domains: ["api.wonder1.de"] }) })],
      }),
    )
  })

  test("reports environment, persisted, and explicitly unset default-domain decisions", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      defaultUserDomains: { leo: "leonardomora.de" },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const environment = await requestJson(handler, "/api/v1/users/leo/default-domain", leo)
    expect(environment.response.status).toBe(200)
    expect(environment.body).toMatchObject({
      success: true,
      data: { owner: "leo", domain: "leonardomora.de", source: "environment", revision },
    })

    repository.defaultDomains.leo = "persisted.example"
    const persisted = await requestJson(handler, "/api/v1/users/leo/default-domain", leo)
    expect(persisted.body).toMatchObject({
      success: true,
      data: { owner: "leo", domain: "persisted.example", source: "explicit", revision },
    })

    repository.defaultDomains.leo = null
    const unset = await requestJson(handler, "/api/v1/users/leo/default-domain", leo)
    expect(unset.body).toEqual({
      success: true,
      data: { owner: "leo", domain: null, source: "explicit", revision },
    })
  })

  test("sets and unsets an owner default-domain with validation and revision checks", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      defaultUserDomains: { leo: "leonardomora.de" },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const invalid = await requestJson(handler, "/api/v1/users/leo/default-domain", leo, "PUT", {
      expectedRevision: revision,
      domain: "not a domain",
    })
    expect(invalid.response.status).toBe(400)
    expect(invalid.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })
    expect(repository.defaultDomainMutations).toHaveLength(0)

    const set = await requestJson(handler, "/api/v1/users/leo/default-domain", leo, "PUT", {
      expectedRevision: revision,
      domain: " Persisted.Example. ",
    })
    expect(set.response.status).toBe(200)
    expect(set.body).toMatchObject({
      success: true,
      data: { action: "set", owner: "leo", domain: "persisted.example", changed: true, revision: nextRevision },
    })
    expect(repository.defaultDomainMutations).toEqual([
      { owner: "leo", domain: "persisted.example", options: { actor: "leo", expectedRevision: revision } },
    ])

    const unset = await requestJson(handler, "/api/v1/users/leo/default-domain", leo, "DELETE", {
      expectedRevision: nextRevision,
    })
    expect(unset.response.status).toBe(200)
    expect(unset.body).toMatchObject({
      success: true,
      data: { action: "unset", owner: "leo", domain: null, changed: true },
    })
    expect(repository.defaultDomains.leo).toBe(null)

    const afterUnset = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: nextRevision,
      name: "after-unset",
      caddy: {},
    })
    expect(afterUnset.response.status).toBe(400)
    expect(afterUnset.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })
    expect(repository.projects.some((project) => project.name === "after-unset")).toBe(false)
  })

  test("updates only the authenticated owner's Cloudflare token and returns no secret", async () => {
    const repository = repositoryCreate()
    const calls: { owner: string; token: string }[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      cloudflareCredentials: {
        tokenSet: async (owner, token) => {
          calls.push({ owner, token })
          return createResult({ updated: true as const })
        },
      },
    })
    const own = { transport: "unix", username: "leo" } as const

    const updated = await requestJson(handler, "/api/v1/users/leo/cloudflare-token", own, "PUT", {
      owner: "david",
      token: "token-value",
    })
    expect(updated.response.status).toBe(200)
    expect(updated.body).toEqual({ success: true, data: { updated: true } })
    expect(JSON.stringify(updated.body)).not.toContain("token-value")
    expect(calls).toEqual([{ owner: "leo", token: "token-value" }])

    const webUpdated = await requestJson(
      handler,
      "/api/v1/users/leo/cloudflare-token",
      { transport: "http", access: socketAccessCreate("leo", "own", { leo: "own" }) },
      "PUT",
      { token: "web-token-value" },
    )
    expect(webUpdated.response.status).toBe(200)
    expect(webUpdated.body).toEqual({ success: true, data: { updated: true } })
    expect(calls).toEqual([
      { owner: "leo", token: "token-value" },
      { owner: "leo", token: "web-token-value" },
    ])

    const crossOwner = await requestJson(
      handler,
      "/api/v1/users/leo/cloudflare-token",
      {
        transport: "unix",
        username: "david",
      },
      "PUT",
      { token: "cross-owner-token" },
    )
    expect(crossOwner.response.status).toBe(403)
    expect(crossOwner.body).toMatchObject({ success: false, error: { code: "projects.forbidden", status: 403 } })
    expect(calls).toHaveLength(2)

    const adminCrossOwner = await requestJson(
      handler,
      "/api/v1/users/leo/cloudflare-token",
      { transport: "http", access: socketAccessCreate("david", "admin", { leo: "own" }) },
      "PUT",
      { token: "admin-cross-owner-token" },
    )
    expect(adminCrossOwner.response.status).toBe(403)
    expect(adminCrossOwner.body).toMatchObject({ success: false, error: { code: "projects.forbidden", status: 403 } })
    expect(calls).toHaveLength(2)

    const unauthenticated = await requestJson(
      handler,
      "/api/v1/users/leo/cloudflare-token",
      { transport: "http" },
      "PUT",
      { token: "unauthenticated-token" },
    )
    expect(unauthenticated.response.status).toBe(401)
    expect(unauthenticated.body).toMatchObject({ success: false, error: { code: "api.unauthenticated", status: 401 } })
    expect(calls).toHaveLength(2)
  })

  test("rejects malformed, injected, and oversized token bodies before the credential writer", async () => {
    const repository = repositoryCreate()
    const calls: { owner: string; token: string }[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      cloudflareCredentials: {
        tokenSet: async (owner, token) => {
          calls.push({ owner, token })
          return createResult({ updated: true as const })
        },
      },
    })
    const own = { transport: "unix", username: "leo" } as const

    const malformed = await requestRaw(handler, "/api/v1/users/leo/cloudflare-token", own, "PUT", "{")
    expect(malformed.response.status).toBe(400)
    expect(malformed.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })

    const injected = await requestJson(handler, "/api/v1/users/leo/cloudflare-token", own, "PUT", {
      token: "token\nCLOUDFLARE_API_TOKEN=forged",
    })
    expect(injected.response.status).toBe(400)
    expect(injected.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })

    const oversized = await requestJson(handler, "/api/v1/users/leo/cloudflare-token", own, "PUT", {
      token: "x".repeat(16_385),
    })
    expect(oversized.response.status).toBe(400)
    expect(oversized.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })
    expect(calls).toHaveLength(0)
  })

  test("authorizes default-domain routes before reading or mutating the requested owner", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      defaultUserDomains: { leo: "leonardomora.de" },
    })
    const david = { transport: "unix", username: "david" } as const

    const get = await requestJson(handler, "/api/v1/users/leo/default-domain", david)
    const set = await requestJson(handler, "/api/v1/users/leo/default-domain", david, "PUT", {
      expectedRevision: revision,
      domain: "forged.example",
    })
    const unset = await requestJson(handler, "/api/v1/users/leo/default-domain", david, "DELETE", {
      expectedRevision: revision,
    })

    for (const response of [get, set, unset]) {
      expect(response.response.status).toBe(403)
      expect(response.body).toMatchObject({ success: false, error: { code: "projects.forbidden", status: 403 } })
    }
    expect(repository.defaultDomainCalls).toHaveLength(0)
    expect(repository.defaultDomainMutations).toHaveLength(0)
  })

  test("uses persisted defaults for new projects, preserves explicit domains, and keeps projects unchanged", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "wonder1.de"
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      defaultUserDomains: { leo: "environment.example" },
      portRange: { from: 4100, to: 4199 },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const persisted = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "persisted-app",
      caddy: {},
    })
    expect(persisted.response.status).toBe(201)
    expect(repository.projects).toContainEqual(
      expect.objectContaining({
        name: "persisted-app",
        services: [
          expect.objectContaining({
            caddy: expect.objectContaining({ domains: ["persisted-app.wonder1.de"] }),
          }),
        ],
      }),
    )

    repository.revision = revision
    const callsBeforeExplicit = repository.defaultDomainCalls.length
    const explicit = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "explicit-app",
      caddy: { domains: ["explicit.wonder1.de"] },
    })
    expect(explicit.response.status).toBe(201)
    expect(repository.projects).toContainEqual(
      expect.objectContaining({
        name: "explicit-app",
        services: [expect.objectContaining({ caddy: expect.objectContaining({ domains: ["explicit.wonder1.de"] }) })],
      }),
    )
    expect(repository.defaultDomainCalls.length).toBe(callsBeforeExplicit)
  })

  test("round-trips versioned labels and replaces or preserves the complete map", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const
    const initialLabels = { team: "platform", tier: "gold", constructor: "safe", ["__proto__"]: "reserved" }
    const normalizedInitialLabels = initialLabels

    const created = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "labels-app",
      labels: initialLabels,
      caddy: { domains: ["labels.wonder1.de"] },
    })
    expect(created.response.status).toBe(201)
    expect(repository.projects).toContainEqual(
      expect.objectContaining({ name: "labels-app", labels: normalizedInitialLabels }),
    )

    const read = await requestJson(handler, "/api/v1/users/leo/projects/labels-app", leo)
    expect(read.response.status).toBe(200)
    expect(read.body).toMatchObject({ success: true, data: { project: { labels: normalizedInitialLabels } } })

    const listed = await requestJson(handler, "/api/v1/users/leo/projects", leo)
    expect(listed.response.status).toBe(200)
    expect(listed.body.success).toBe(true)
    const listedProjects = (listed.body.data as { projects: Project[] }).projects
    expect(Array.isArray(listedProjects)).toBe(true)
    expect(listedProjects).toContainEqual(
      expect.objectContaining({ name: "labels-app", labels: normalizedInitialLabels }),
    )

    const replacement = await requestJson(handler, "/api/v1/users/leo/projects/labels-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      labels: { team: "core" },
    })
    expect(replacement.response.status).toBe(200)
    expect(repository.projects.find((project) => project.name === "labels-app")?.labels).toEqual({
      team: "core",
    })

    const preserved = await requestJson(handler, "/api/v1/users/leo/projects/labels-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      description: "keeps labels",
    })
    expect(preserved.response.status).toBe(200)
    expect(repository.projects.find((project) => project.name === "labels-app")?.labels).toEqual({
      team: "core",
    })

    const cleared = await requestJson(handler, "/api/v1/users/leo/projects/labels-app", leo, "PATCH", {
      expectedRevision: nextRevision,
      labels: {},
    })
    expect(cleared.response.status).toBe(200)
    expect(repository.projects.find((project) => project.name === "labels-app")?.labels).toEqual({})
  })

  test("does not trigger Caddy or advance the revision for a no-op update", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })
    const leo = { transport: "unix", username: "leo" } as const

    const updated = await requestJson(handler, "/api/v1/users/leo/projects/opencode", leo, "PATCH", {
      expectedRevision: revision,
    })

    expect(updated.response.status).toBe(200)
    expect(updated.body).toMatchObject({
      success: true,
      data: { changed: false, revision, localCommit: { status: "unchanged" } },
    })
    expect(repository.revision).toBe(revision)
    expect(application.projectChanges).toBe(0)
  })

  test("rejects invalid schemas, stale revisions, and duplicate active domains and ports deterministically", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })
    const leo = { transport: "unix", username: "leo" } as const

    const invalid = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "INVALID",
    })
    expect(invalid.response.status).toBe(400)
    expect(invalid.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })

    const stale = await requestJson(handler, "/api/v1/users/leo/projects/opencode", leo, "PATCH", {
      expectedRevision: "c".repeat(40),
      description: "stale",
    })
    expect(stale.response.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, error: { code: "projects.revision-conflict", status: 409 } })

    const duplicateDomain = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "duplicate-domain",
      caddy: { port: 4190, domains: ["OPENCODE.EXAMPLE."], networkVisibility: "public" },
    })
    expect(duplicateDomain.response.status).toBe(409)
    expect(duplicateDomain.body).toMatchObject({ success: false, error: { code: "projects.conflict" } })

    const duplicatePort = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "duplicate-port",
      caddy: { port: 4096, domains: ["different.example"], networkVisibility: "public" },
    })
    expect(duplicatePort.response.status).toBe(409)
    expect(duplicatePort.body).toMatchObject({ success: false, error: { code: "projects.conflict" } })
    expect(application.projectChanges).toBe(0)
  })

  test("rejects invalid labels in versioned create and edit requests", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const invalidCreate = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: revision,
      name: "invalid-labels",
      labels: { team: 1 },
      caddy: { domains: ["invalid-labels.example"] },
    })
    expect(invalidCreate.response.status).toBe(400)
    expect(invalidCreate.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })

    const invalidEdit = await requestJson(handler, "/api/v1/users/leo/projects/opencode", leo, "PATCH", {
      expectedRevision: revision,
      labels: { " ": "blank-key" },
    })
    expect(invalidEdit.response.status).toBe(400)
    expect(invalidEdit.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })
    expect(repository.projects.find((project) => project.name === "opencode")?.labels).toEqual({})
  })

  test("denies cross-owner and HTTP mutations before repository changes", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })

    const crossOwner = await requestJson(
      handler,
      "/api/v1/users/leo/projects/opencode",
      { transport: "unix", username: "david" },
      "PATCH",
      { expectedRevision: revision, description: "forged" },
    )
    expect(crossOwner.response.status).toBe(403)

    const bodyOwner = await requestJson(
      handler,
      "/api/v1/users/david/projects",
      { transport: "unix", username: "david" },
      "POST",
      { expectedRevision: revision, owner: "leo", name: "forged" },
    )
    expect(bodyOwner.response.status).toBe(403)

    const denied = await requestJson(handler, "/api/v1/users/leo/projects/opencode", { transport: "http" }, "DELETE", {
      expectedRevision: revision,
    })
    expect(denied.response.status).toBe(401)
    expect(repository.revision).toBe(revision)
    expect(application.projectChanges).toBe(0)
  })

  test("supports legacy PUT, PATCH, DELETE, and regenerate response semantics", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })
    const leo = { transport: "unix", username: "leo" } as const

    const replaced = await requestJson(handler, "/projects/opencode", leo, "PUT", {
      name: "ignored-name",
      user: "forged-user",
      port: 4200,
      domains: ["replaced.example"],
      path: "",
    })
    expect(replaced.response.status).toBe(200)
    expect(replaced.body).toMatchObject({
      success: true,
      data: { name: "opencode", user: "leo", port: 4200, domains: ["replaced.example"], docs: false },
    })

    const patched = await requestJson(handler, "/projects/opencode", leo, "PATCH", { port: 4201 })
    expect(patched.response.status).toBe(200)
    expect(patched.body).toMatchObject({ success: true, data: { name: "opencode", user: "leo", port: 4201 } })

    const regenerated = await requestJson(handler, "/regenerate", leo, "POST")
    expect(regenerated.response.status).toBe(200)
    expect(regenerated.body).toMatchObject({ success: true, data: { applied: true } })

    const deleted = await requestJson(handler, "/projects/opencode", leo, "DELETE")
    expect(deleted.response.status).toBe(200)
    expect(deleted.body).toEqual({ success: true, data: { deleted: "opencode" } })
    expect(application.projectChanges).toBe(3)
    expect(application.regenerations).toBe(1)
  })

  test("deletes the current owner's legacy project by numeric Caddy port", async () => {
    const repository = repositoryCreate()
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })

    const crossOwner = await requestJson(
      handler,
      "/projects/by-port/4096",
      { transport: "unix", username: "david" },
      "DELETE",
    )
    expect(crossOwner.response.status).toBe(404)
    expect(crossOwner.body).toEqual({
      success: false,
      op: "projectDeleteByPort",
      errorMessage: "no project with port 4096",
      code: "projects.not-found",
    })
    expect(application.projectChanges).toBe(0)

    const invalid = await requestJson(
      handler,
      "/projects/by-port/not-a-port",
      { transport: "unix", username: "leo" },
      "DELETE",
    )
    expect(invalid.response.status).toBe(404)
    expect(invalid.body).toMatchObject({ success: false, code: "api.not-found" })

    const deleted = await requestJson(
      handler,
      "/projects/by-port/4096",
      { transport: "unix", username: "leo" },
      "DELETE",
    )
    expect(deleted.response.status).toBe(200)
    expect(deleted.body).toEqual({ success: true, data: { deleted: "opencode" } })
    expect(repository.projects.some((project) => project.name === "opencode")).toBe(false)
    expect(application.projectChanges).toBe(1)

    const missing = await requestJson(
      handler,
      "/projects/by-port/4096",
      { transport: "unix", username: "leo" },
      "DELETE",
    )
    expect(missing.response.status).toBe(404)
    expect(missing.body).toMatchObject({ success: false, code: "projects.not-found" })
  })

  test("keeps a project named by-port on the legacy name route", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("leo", "by-port", ["by-port.example"]))
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })

    const deleted = await requestJson(handler, "/projects/by-port", { transport: "unix", username: "leo" }, "DELETE")

    expect(deleted.response.status).toBe(200)
    expect(deleted.body).toEqual({ success: true, data: { deleted: "by-port" } })
    expect(repository.projects.some((project) => project.name === "by-port")).toBe(false)
    expect(repository.projects.some((project) => project.name === "opencode")).toBe(true)
    expect(application.projectChanges).toBe(1)
  })

  test("runs edit and delete lifecycle callbacks only after repository persistence", async () => {
    const repository = repositoryCreate()
    const events: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectEditAfterPersistence: (_previous, project) => {
        events.push(repository.projects.includes(project) ? `edit:${project.name}` : "edit-before-persistence")
      },
      projectDeleteAfterPersistence: (project) => {
        events.push(
          repository.projects.some((entry) => entry.name === project.name)
            ? "delete-before-persistence"
            : `delete:${project.name}`,
        )
      },
    })
    const leo = { transport: "unix", username: "leo" } as const

    const edited = await requestJson(handler, "/projects/opencode", leo, "PATCH", { domains: ["edited.example"] })
    expect(edited.response.status).toBe(200)
    const deleted = await requestJson(handler, "/projects/by-port/4096", leo, "DELETE")
    expect(deleted.response.status).toBe(200)
    expect(events).toEqual(["edit:opencode", "delete:opencode"])
  })

  test("serves the legacy docs CLI request with normalized paths and socket-owner domains", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("leo", "docsapp", ["docs.example", "docs-alt.example"]))
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const defaultScheme = await requestJson(
      handler,
      `/projects/docsapp/docs?${new URLSearchParams({ path: "guide/intro.md" })}`,
      leo,
    )
    expect(defaultScheme.response.status).toBe(200)
    expect(defaultScheme.body).toEqual({
      success: true,
      data: {
        urls: ["https://docs.example/docs/guide/intro.md", "https://docs-alt.example/docs/guide/intro.md"],
      },
    })

    const prefixed = await requestJson(
      handler,
      `/projects/docsapp/docs?${new URLSearchParams({ path: "/docs/guide/intro.md" })}`,
      leo,
    )
    expect(prefixed.body).toEqual(defaultScheme.body)

    const explicitHttp = await requestJson(
      handler,
      `/projects/docsapp/docs?${new URLSearchParams({ path: "docs/guide/intro.md", scheme: "http" })}`,
      leo,
    )
    expect(explicitHttp.body).toEqual({
      success: true,
      data: {
        urls: ["http://docs.example/docs/guide/intro.md", "http://docs-alt.example/docs/guide/intro.md"],
      },
    })
  })

  test("serves versioned owner-bound documentation URLs and errors", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("leo", "docsapp", ["docs.example"]))
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const docs = await requestJson(
      handler,
      `/api/v1/users/leo/projects/docsapp/docs?${new URLSearchParams({ path: "guide.md", scheme: "http" })}`,
      leo,
    )
    expect(docs.response.status).toBe(200)
    expect(docs.body).toEqual({ success: true, data: { urls: ["http://docs.example/docs/guide.md"] } })

    const missing = await requestJson(handler, "/api/v1/users/leo/projects/missing/docs?path=guide.md", leo)
    expect(missing.response.status).toBe(404)
    expect(missing.body).toMatchObject({
      success: false,
      error: { code: "projects.not-found", status: 404, retryable: false, details: {} },
    })

    const crossOwner = await requestJson(handler, "/api/v1/users/leo/projects/docsapp/docs?path=guide.md", {
      transport: "unix",
      username: "david",
    })
    expect(crossOwner.response.status).toBe(403)
  })

  test("publishes through an automatically created owner-scoped managed docs project", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const application = caddyApplicationCreate()
    const dnsProjects: Project[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: application,
      docsPublicationStore: store,
      projectCreateAfterPersistence: (project) => dnsProjects.push(project),
    })
    const leo = { transport: "unix", username: "leo" } as const
    const post = (sourcePath: string, markdown: string) =>
      requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
        sourcePath,
        markdown,
      })

    const first = await post("/work/a.md", "# First")
    expect(first.response.status).toBe(200)
    expect(first.body).toMatchObject({
      success: true,
      data: {
        project: "docs",
        index: "index.md",
        urls: [expect.stringContaining("docs.example.test/docs/")],
      },
    })

    const docsPrefix = await requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
      sourcePath: "/work/docs-guide.md",
      markdown: "# Docs guide",
      pagePath: "docs/guide.md",
    })
    expect(docsPrefix.body).toMatchObject({
      success: true,
      data: {
        file: "guide.md",
        urls: ["https://docs.example.test/docs/guide.md"],
      },
    })
    expect(application.projectChanges).toBe(2)
    const managed = repository.projects.find((project) => project.owner === "leo" && project.name === "docs")
    expect(managed?.labels).toEqual({
      "project-registry.managed-docs": "true",
    })
    expect(dnsProjects).toHaveLength(1)
    expect(managed?.services[0]).toMatchObject({
      caddy: {
        domains: ["docs.example.test"],
        path: store.directory("leo"),
        docsPath: store.directory("leo"),
        staticAllow: ["/docs", "/docs/*"],
      },
    })
    const config = caddyConfigGenerate(repository.projects)
    expect(config.success).toBe(true)
    if (config.success) {
      const route = config.data.apps.http.servers.srv0.routes.find((item) =>
        JSON.stringify(item).includes("docs.example.test"),
      )
      expect(JSON.stringify(route)).toContain(store.directory("leo"))
      expect(JSON.stringify(route)).toContain("Only markdown and YAML files are accessible")
    }

    const second = await post("/work/a.md", "# Updated")
    expect(second.response.status).toBe(200)
    expect(second.body).toMatchObject({
      success: true,
      data: {
        project: "docs",
        urls: [expect.stringContaining("docs.example.test/docs/")],
      },
    })
    expect(repository.projects.filter((project) => project.owner === "leo" && project.name === "docs")).toHaveLength(1)
    expect((second.body.data as { file: string }).file).toBe((first.body.data as { file: string }).file)
    expect(application.projectChanges).toBe(3)
    const legacyIndex = await Bun.file(join(store.directory("leo"), "index.md")).text()
    expect(legacyIndex).toContain("[Updated]")
    expect(legacyIndex).not.toContain("/work/a.md")

    const crossOwner = await requestJson(
      handler,
      "/api/v1/users/leo/docs/publications",
      { transport: "unix", username: "david" },
      "POST",
      { sourcePath: "/private.md", markdown: "# Nope" },
    )
    expect(crossOwner.response.status).toBe(403)
  })

  test("docs publisher grants allow only publication for the configured owner", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      docsPublicationStore: store,
      docsPublishers: { leo: ["david"] },
    })
    const david = { transport: "unix", username: "david" } as const
    const body = { sourcePath: "/work/guide.md", markdown: "# Granted", pagePath: "guide.md" }
    const denied = await requestJson(
      handler,
      "/api/v1/users/leo/docs/publications",
      { transport: "unix", username: "other" },
      "POST",
      body,
    )
    expect(denied.response.status).toBe(403)
    const forgedIdentity = await handler(
      new Request("http://localhost/api/v1/users/leo/docs/publications?username=david", {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": "david" },
        body: JSON.stringify({ ...body, username: "david", actor: { username: "david" } }),
      }),
      { transport: "unix", username: "other" },
    )
    expect(forgedIdentity.status).toBe(403)
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await requestJson(handler, "/api/v1/users/leo/docs/publications", david, method)
      expect(response.response.status).toBe(405)
    }
    const first = await requestJson(handler, "/api/v1/users/leo/docs/publications", david, "POST", body)
    expect(first.response.status).toBe(200)
    expect(first.body).toMatchObject({ success: true, data: { urls: ["https://docs.example.test/docs/guide.md"] } })
    expect(await Bun.file(join(store.directory("leo"), "guide.md")).text()).toContain("# Granted")
    const second = await requestJson(handler, "/api/v1/users/leo/docs/publications", david, "POST", body)
    expect(second.response.status).toBe(200)
    for (const path of [
      "/api/v1/users/leo/projects",
      "/api/v1/users/leo/projects/docs",
      "/api/v1/users/leo/projects/docs/docs?path=guide.md",
      "/api/v1/users/leo/default-domain",
    ]) {
      const response = await requestJson(handler, path, david)
      expect(response.response.status).toBe(403)
    }
    const mutation = await requestJson(handler, "/api/v1/users/leo/projects", david, "POST", {
      name: "unauthorized",
      expectedRevision: revision,
    })
    expect(mutation.response.status).toBe(403)
    const otherOwner = await requestJson(handler, "/api/v1/users/other/docs/publications", david, "POST", body)
    expect(otherOwner.response.status).toBe(403)
  })

  test("docs publisher grants use the authenticated HTTP session actor", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      docsPublicationStore: projectDocsPublicationStoreCreate(join(storage, "published")),
      docsPublishers: { leo: ["david"] },
    })
    const body = { sourcePath: "/work/guide.md", markdown: "# Session", pagePath: "guide.md", username: "david" }
    const path = "/api/v1/users/leo/docs/publications"
    const unauthenticated = await requestJson(handler, path, { transport: "http" }, "POST", body)
    expect(unauthenticated.response.status).toBe(401)
    const denied = await requestJson(
      handler,
      path,
      {
        transport: "http",
        access: socketAccessCreate("other", "own", { other: "own" }),
      },
      "POST",
      body,
    )
    expect(denied.response.status).toBe(403)
    const granted = await requestJson(
      handler,
      path,
      {
        transport: "http",
        access: socketAccessCreate("david", "own", { david: "own" }),
      },
      "POST",
      body,
    )
    expect(granted.response.status).toBe(200)
  })

  test.each(["own", "shared-member", "superadmin"] as const)(
    "docs publication preserves %s authorization without publisher grants",
    async (role) => {
      const repository = repositoryCreate()
      repository.defaultDomains.leo = "example.test"
      const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
      temporaryDirectories.push(storage)
      const username = role === "own" ? "leo" : "david"
      const access: ProjectAccess = {
        actorResolve: async () =>
          createResult({ subject: null, username, role: role === "superadmin" ? "superadmin" : "own" }),
        ownerRoleResolve: async () => createResult(role === "superadmin" ? undefined : role),
      }
      const handler = projectRegistryApiHandlerCreate({
        repository,
        caddyApplication: caddyApplicationCreate(),
        docsPublicationStore: projectDocsPublicationStoreCreate(join(storage, "published")),
      })
      const result = await requestJson(
        handler,
        "/api/v1/users/leo/docs/publications",
        {
          transport: "http",
          access,
        },
        "POST",
        { sourcePath: "/work/guide.md", markdown: "# Existing access", pagePath: "guide.md" },
      )
      expect(result.response.status).toBe(200)
    },
  )

  test("publishes nested logical pages and updates the same page across source paths", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      docsPublicationStore: store,
    })
    const leo = { transport: "unix", username: "leo" } as const
    const publish = (sourcePath: string, markdown: string) =>
      requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
        sourcePath,
        markdown,
        pagePath: "guides/setup.md",
      })

    const first = await publish("/work/project-a/setup.md", "# Initial setup")
    expect(first.response.status).toBe(200)
    expect(first.body).toMatchObject({
      success: true,
      data: {
        file: "guides/setup.md",
        urls: [expect.stringContaining("docs.example.test/docs/guides/setup.md")],
      },
    })

    const updated = await publish("/elsewhere/project-b/README.md", "# Updated setup")
    expect(updated.response.status).toBe(200)
    expect((updated.body.data as { file: string }).file).toBe("guides/setup.md")
    expect(await Bun.file(join(store.directory("leo"), "guides/setup.md")).text()).toContain("# Updated setup")
    expect(await Bun.file(join(store.directory("leo"), "index.md")).text()).toContain(
      "[Updated setup](guides/setup.md)",
    )
  })

  test("rejects unsafe and reserved logical publication paths as invalid requests", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const initialProjectCount = repository.projects.length
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    let storeDirectoryCalls = 0
    const publicationStore = {
      ...store,
      directory(owner: string) {
        storeDirectoryCalls += 1
        return store.directory(owner)
      },
    }
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: application,
      docsPublicationStore: publicationStore,
    })
    const leo = { transport: "unix", username: "leo" } as const
    const invalidPagePaths = [
      "",
      "../escape.md",
      "guides/../escape.md",
      "guides//setup.md",
      "/absolute.md",
      "index.md",
      `${"a".repeat(64)}.md`,
      "INDEX.MD/child.md",
      `${"a".repeat(64)}.json/child.md`,
      `page-${"a".repeat(64)}.json/child.md`,
      "bad name.md",
      "_draft.md",
      ".hidden/page.md",
      "notes..md",
      "guide.txt",
      null,
      42,
    ]
    for (const pagePath of invalidPagePaths) {
      const response = await requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
        sourcePath: "/work/source.md",
        markdown: "# Invalid",
        pagePath,
      })
      expect(response.response.status).toBe(400)
      expect(response.body).toMatchObject({ error: { code: "request.invalid", status: 400 } })
    }
    expect(repository.defaultDomainCalls).toEqual([])
    expect(repository.projects).toHaveLength(initialProjectCount)
    expect(application.projectChanges).toBe(0)
    expect(storeDirectoryCalls).toBe(0)
    expect(await Bun.file(join(storage, "published", "index.md")).exists()).toBe(false)

    const unauthenticated = await requestJson(
      handler,
      "/api/v1/users/leo/docs/publications",
      { transport: "http" },
      "POST",
      { sourcePath: "/work/source.md", markdown: "# Private", pagePath: "guides/private.md" },
    )
    expect(unauthenticated.response.status).toBe(401)
  })

  test("retries a failed Caddy apply on a persisted managed project before reporting publication success", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const application = caddyApplicationCreate()
    const originalApply = application.projectChange
    application.projectChange = async () => {
      if (application.projectChanges === 0) {
        application.projectChanges += 1
        return createResultError("caddyApplication", "Caddy unavailable")
      }
      return originalApply()
    }
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: application,
      docsPublicationStore: store,
    })
    const leo = { transport: "unix", username: "leo" } as const
    const publish = () =>
      requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
        sourcePath: "/work/a.md",
        markdown: "# Content",
      })

    expect((await publish()).response.status).toBe(500)
    expect(repository.projects.filter((project) => project.owner === "leo" && project.name === "docs")).toHaveLength(1)
    expect((await publish()).response.status).toBe(200)
    expect(application.projectChanges).toBe(2)
  })

  test("publishes both documents when first-time creation requests race", async () => {
    const repository = repositoryCreate()
    repository.defaultDomains.leo = "example.test"
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      docsPublicationStore: store,
    })
    const leo = { transport: "unix", username: "leo" } as const
    const responses = await Promise.all(
      ["/work/a.md", "/work/b.md"].map((sourcePath) =>
        requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", { sourcePath, markdown: "# Content" }),
      ),
    )

    expect(responses.map(({ response }) => response.status)).toEqual([200, 200])
    expect(repository.projects.filter((project) => project.owner === "leo" && project.name === "docs")).toHaveLength(1)
    const index = await Bun.file(join(store.directory("leo"), "index.md")).text()
    expect(index.match(/\[Content\]/g)).toHaveLength(2)
    expect(index).not.toContain("/work/a.md")
    expect(index).not.toContain("/work/b.md")
  })

  test("rejects a conflicting docs project and missing default domain without writing publications", async () => {
    const repository = repositoryCreate()
    const storage = mkdtempSync(join(import.meta.dir, ".docs-publication-test-"))
    temporaryDirectories.push(storage)
    const store = projectDocsPublicationStoreCreate(join(storage, "published"))
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      docsPublicationStore: store,
    })
    const leo = { transport: "unix", username: "leo" } as const
    const publish = (sourcePath: string) =>
      requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
        sourcePath,
        markdown: "# Content",
      })

    expect((await publish("relative.md")).response.status).toBe(400)
    expect((await publish("/work/../outside.md")).response.status).toBe(400)
    const explicitRevision = await requestJson(handler, "/api/v1/users/leo/docs/publications", leo, "POST", {
      sourcePath: "/work/a.md",
      markdown: "# Content",
      expectedRevision: revision,
    })
    expect(explicitRevision.response.status).toBe(400)
    expect((await publish("/work/a.md")).body).toMatchObject({
      error: { code: "documentation.default-domain-required", status: 409 },
    })
    repository.projects.push(docsProjectCreate("leo", "docs", ["docs.example.test"]))
    expect((await publish("/work/a.md")).body).toMatchObject({ error: { code: "projects.conflict", status: 409 } })
    expect(await Bun.file(join(store.directory("leo"), "index.md")).exists()).toBe(false)
  })

  test("returns distinct structured documentation failures and safe enablement hints", async () => {
    const repository = repositoryCreate()
    repository.projects.push(
      docsProjectCreate("leo", "docsapp", ["docs.example"]),
      docsProjectCreate("leo", "disabled-docs", ["disabled.example"], { disabled: true }),
      docsProjectCreate("leo", "no-docs", ["no-docs.example"], { docs: false }),
    )
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const disabled = await requestJson(handler, "/api/v1/users/leo/projects/disabled-docs/docs?path=guide.md", leo)
    expect(disabled.response.status).toBe(409)
    expect(disabled.body).toMatchObject({
      success: false,
      error: {
        code: "projects.disabled",
        hint: "Run: project-registry project edit disabled-docs --enabled --docs",
      },
    })

    const noDocs = await requestJson(handler, "/api/v1/users/leo/projects/no-docs/docs?path=guide.md", leo)
    expect(noDocs.response.status).toBe(409)
    expect(noDocs.body).toMatchObject({
      success: false,
      error: {
        code: "documentation.disabled",
        hint: "Run: project-registry project edit no-docs --docs",
      },
    })

    const invalidPath = await requestJson(handler, "/api/v1/users/leo/projects/docsapp/docs?path=guide.html", leo)
    expect(invalidPath.response.status).toBe(400)
    expect(invalidPath.body).toMatchObject({ success: false, error: { code: "documentation.invalid-path" } })

    const invalidOptions = await requestJson(
      handler,
      "/api/v1/users/leo/projects/docsapp/docs?path=guide.md&scheme=ftp",
      leo,
    )
    expect(invalidOptions.response.status).toBe(400)
    expect(invalidOptions.body).toMatchObject({ success: false, error: { code: "documentation.invalid-options" } })
  })

  test("keeps legacy docs errors scoped, safe, and GET-only", async () => {
    const repository = repositoryCreate()
    repository.projects.push(
      docsProjectCreate("leo", "docsapp", ["docs.example"]),
      docsProjectCreate("leo", "disabled-docs", ["disabled.example"], { disabled: true }),
      docsProjectCreate("leo", "no-docs", ["no-docs.example"], { docs: false }),
      docsProjectCreate("david", "cross-owner", ["private.example"]),
    )
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const notFound = await requestJson(handler, "/projects/unknown/docs?path=guide.md", leo)
    expect(notFound.response.status).toBe(404)
    expect(notFound.body).toEqual({
      success: false,
      op: "projectDocsUrlsUseCase",
      errorMessage: "documentation project is unavailable",
    })

    const crossOwner = await requestJson(handler, "/projects/cross-owner/docs?path=guide.md", leo)
    expect(crossOwner.response.status).toBe(404)
    expect(crossOwner.body).toEqual(notFound.body)

    for (const [name, errorMessage] of [
      ["disabled-docs", "documentation project is disabled"],
      ["no-docs", "documentation is disabled"],
    ] as const) {
      const unavailable = await requestJson(handler, `/projects/${name}/docs?path=guide.md`, leo)
      expect(unavailable.response.status).toBe(400)
      expect(unavailable.body).toEqual({
        success: false,
        op: "projectDocsUrlsUseCase",
        errorMessage,
      })
    }

    for (const path of ["../secret.md", "/etc/passwd", "guide.html", "guide\0.md"]) {
      const invalid = await requestJson(handler, `/projects/docsapp/docs?${new URLSearchParams({ path })}`, leo)
      expect(invalid.response.status).toBe(400)
      expect(invalid.body).toEqual({
        success: false,
        op: "projectDocsUrlsUseCase",
        errorMessage: "documentation path is invalid",
      })
    }

    for (const path of ["/projects/%2Funsafe/docs?path=guide.md", "/projects/%2e%2e/docs?path=guide.md"]) {
      const unsafeProject = await requestJson(handler, path, leo)
      expect(unsafeProject.response.status).toBe(404)
      expect(unsafeProject.body).toMatchObject({ success: false })
    }

    const method = await requestJson(handler, "/projects/docsapp/docs?path=guide.md", leo, "POST")
    expect(method.response.status).toBe(405)
    expect(method.response.headers.get("allow")).toBe("GET")

    const http = await requestJson(handler, "/projects/docsapp/docs?path=guide.md", { transport: "http" })
    expect(http.response.status).toBe(401)
  })

  test("exposes explicit versioned regeneration", async () => {
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository: repositoryCreate(), caddyApplication: application })

    const regenerated = await requestJson(
      handler,
      "/api/v1/caddy/regenerate",
      { transport: "unix", username: "leo" },
      "POST",
    )

    expect(regenerated.response.status).toBe(200)
    expect(regenerated.body).toMatchObject({ success: true, data: { changed: true, applied: true, attempts: 1 } })
    expect(application.regenerations).toBe(1)
  })

  test("serves bounded access-log pages over the shared Unix and HTTP request boundary", async () => {
    const source = accessLogSourceCreate(
      createResult({ records: [caddyAccessLogFixture], next: "next-cursor", partial: false, malformedLines: 0 }),
    )
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
    })
    const access = {
      actorResolve: async () => createResult({ subject: "subject", username: "leo", role: "own" as const }),
      ownerRoleResolve: async () => createResult("own" as const),
    }

    const unix = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs?limit=2&before=opaque", {
      transport: "unix",
      username: "leo",
    })
    const http = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs?limit=2", {
      transport: "http",
      access,
    })

    expect(unix.response.status).toBe(200)
    expect(http.response.status).toBe(200)
    expect(unix.response.headers.get("cache-control")).toBe("no-store")
    expect(http.response.headers.get("cache-control")).toBe("no-store")
    expect(unix.body).toMatchObject({ success: true, data: { next: "next-cursor" } })
    expect(unix.body).toMatchObject({ success: true, data: { records: [caddyAccessLogFixture] } })
    expect(source.calls).toEqual([
      { owner: "leo", name: "opencode", options: { limit: 2, before: "opaque" } },
      { owner: "leo", name: "opencode", options: { limit: 2 } },
    ])
  })

  test("infers ownerless access-log requests from the Unix socket username only", async () => {
    const source = accessLogSourceCreate(
      createResult({ records: [], next: undefined, partial: false, malformedLines: 0 }),
    )
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
    })

    const inferred = await requestJson(handler, "/api/v1/projects/opencode/access-logs", {
      transport: "unix",
      username: "leo",
    })
    const http = await requestJson(handler, "/api/v1/projects/opencode/access-logs", {
      transport: "http",
      access: socketAccessCreate("leo", "own", { leo: "own" }),
    })

    expect(inferred.response.status).toBe(200)
    expect(http.response.status).toBe(404)
    expect(http.body).toMatchObject({ success: false, error: { code: "api.not-found", status: 404 } })
    expect(source.calls).toEqual([{ owner: "leo", name: "opencode", options: { limit: 100 } }])
  })

  test("ignores injected Unix access and resolves only the socket-bound username", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("root", "root-app", ["root.example"]))
    const resolvedUsers: string[] = []
    const handler = projectRegistryApiHandlerCreateProduction({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: accessLogSourceCreate(
        createResult({ records: [], next: undefined, partial: false, malformedLines: 0 }),
      ),
      socketAccessResolve: async (username) => {
        resolvedUsers.push(username)
        return createResult(
          socketAccessCreate(username, username === "root" ? "superadmin" : "own", {
            leo: "own",
            root: "superadmin",
          }),
        )
      },
    })

    const spoofed = await requestJson(handler, "/api/v1/users/root/projects/root-app/access-logs", {
      transport: "unix",
      username: "leo",
      access: socketAccessCreate("root", "superadmin", { root: "superadmin" }),
    } as unknown as ProjectRegistryDaemonRequestContext)

    expect(spoofed.response.status).toBe(404)
    expect(resolvedUsers).toEqual(["leo"])
  })

  test("unscoped versioned list includes shared projects only for members", async () => {
    const repository = repositoryCreate()
    repository.projects.length = 0
    repository.projects.push(
      docsProjectCreate("leo", "own-app", ["own.example"]),
      docsProjectCreate("shared", "shared-app", ["shared.example"]),
      docsProjectCreate("other", "private-app", ["private.example"]),
    )
    for (const member of [true, false]) {
      const handler = projectRegistryApiHandlerCreate({
        repository,
        caddyApplication: caddyApplicationCreate(),
        socketAccessResolve: async (username) =>
          createResult({
            actorResolve: async () => createResult({ subject: username, username, role: "own" as const }),
            ownerRoleResolve: async (owner) =>
              createResult(
                owner === username
                  ? ("own" as const)
                  : owner === "shared" && member
                    ? ("shared-member" as const)
                    : undefined,
              ),
          }),
      })
      const response = await requestJson(handler, "/api/v1/projects", { transport: "unix", username: "leo" })
      expect(response.response.status).toBe(200)
      expect((response.body.data as { projects: Project[] }).projects.map((project) => project.owner).sort()).toEqual(
        member ? ["leo", "shared"] : ["leo"],
      )
    }
  })

  test.each([false, true])(
    "a committed move succeeds and notifies both keys even if Caddy fails (%s)",
    async (fails) => {
      const repository = repositoryCreate()
      repository.projects.length = 0
      repository.projects.push(docsProjectCreate("leo", "app", ["app.example"]))
      const application = caddyApplicationCreate()
      if (fails)
        application.projectChange = async () => {
          application.projectChanges += 1
          return createResultError("projectChange", "TLS binding unavailable")
        }
      const logged = spyOn(console, "error").mockImplementation(() => {})
      const events: string[] = []
      const handler = projectRegistryApiHandlerCreate({
        repository,
        caddyApplication: application,
        socketAccessResolve: async (username) =>
          createResult({
            actorResolve: async () => createResult({ subject: username, username, role: "own" as const }),
            ownerRoleResolve: async (owner) =>
              createResult(
                owner === "leo" ? ("own" as const) : owner === "shared" ? ("shared-member" as const) : undefined,
              ),
          }),
        projectEditAfterPersistence: (previous, project) => events.push(`edit:${previous.owner}:${project.owner}`),
        projectDeleteAfterPersistence: (project) => events.push(`delete:${project.owner}`),
        projectOrganizeAfterPersistence: () => events.push("organize"),
      })
      const response = await requestJson(
        handler,
        "/api/v1/users/leo/projects/app/move",
        { transport: "unix", username: "leo" },
        "POST",
        { toOwner: "shared", expectedRevision: repository.revision },
      )
      expect(response.response.status).toBe(200)
      expect(events).toEqual(["edit:leo:shared", "delete:leo", "organize"])
      expect(application.projectChanges).toBe(1)
      expect(repository.projects.map((project) => project.owner)).toEqual(["shared"])
      expect(response.body).toMatchObject({ success: true, data: { changed: true } })
      if (fails) expect(logged).toHaveBeenCalledWith(expect.stringContaining("TLS binding unavailable"))
      logged.mockRestore()
    },
  )

  test("rejects Unix project access when the trusted socket resolver is absent", async () => {
    const handler = projectRegistryApiHandlerCreateProduction({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
    })

    const response = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs", {
      transport: "unix",
      username: "leo",
      access: socketAccessCreate("root", "superadmin", { leo: "own" }),
    } as unknown as ProjectRegistryDaemonRequestContext)

    expect(response.response.status).toBe(401)
    expect(response.body).toMatchObject({ error: { code: "api.unauthenticated", status: 401 } })
  })

  test("uses trusted socket roles for cross-owner access without changing socket identity", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("root", "root-app", ["root.example"]))
    const source = accessLogSourceCreate(
      createResult({ records: [], next: undefined, partial: false, malformedLines: 0 }),
    )
    const ownerRoles: Record<string, Role | undefined> = { leo: "own", david: "admin", root: "superadmin" }
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
      socketAccessResolve: async (username) => {
        const role = ownerRoles[username]
        return role === undefined
          ? createResultError("socketAccessResolve", "socket actor role is unavailable")
          : createResult(socketAccessCreate(username, role, ownerRoles))
      },
    })

    const admin = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs", {
      transport: "unix",
      username: "david",
    })
    expect(admin.response.status).toBe(200)

    const forgedAdmin = await requestJson(handler, "/api/v1/users/root/projects/root-app/access-logs", {
      transport: "unix",
      username: "david",
    })
    expect(forgedAdmin.response.status).toBe(404)
    expect(forgedAdmin.body).toMatchObject({ error: { code: "access-log.not-found", status: 404 } })

    const own = await requestJson(handler, "/api/v1/users/david/projects/david-app/access-logs", {
      transport: "unix",
      username: "leo",
    })
    expect(own.response.status).toBe(404)

    const superadmin = await requestJson(handler, "/api/v1/users/root/projects/root-app/access-logs", {
      transport: "unix",
      username: "root",
    })
    expect(superadmin.response.status).toBe(200)

    const mismatchedHandler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
      socketAccessResolve: async () => createResult(socketAccessCreate("root", "superadmin", ownerRoles)),
    })
    const mismatched = await requestJson(mismatchedHandler, "/api/v1/users/leo/projects/opencode/access-logs", {
      transport: "unix",
      username: "david",
    })
    expect(mismatched.response.status).toBe(401)

    expect(source.calls.map((call) => `${call.owner}/${call.name}`)).toEqual(["leo/opencode", "root/root-app"])
  })

  test("maps missing and unauthorized projects to indistinguishable 404s", async () => {
    const source = accessLogSourceCreate(createResult({ records: [], partial: false, malformedLines: 0 }))
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
    })

    const missing = await requestJson(handler, "/api/v1/users/leo/projects/missing/access-logs", {
      transport: "unix",
      username: "leo",
    })
    const unauthorized = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs", {
      transport: "unix",
      username: "david",
    })

    expect(missing.response.status).toBe(404)
    expect(unauthorized.response.status).toBe(404)
    expect(missing.body).toEqual(unauthorized.body)
    expect(missing.body).toMatchObject({
      error: {
        code: "access-log.not-found",
        hint: "Check the project name and your access permissions, then refresh the list.",
      },
    })
    expect(missing.response.headers.get("cache-control")).toBe("no-store")
    expect(source.calls).toHaveLength(0)
  })

  test("maps malformed, expired, disabled, catalog-only, and unavailable storage states", async () => {
    const repository = repositoryCreate()
    repository.projects.push(docsProjectCreate("leo", "disabled", ["disabled.example"], { disabled: true }), {
      schemaVersion: 1,
      owner: "leo",
      name: "catalog",
      order: 0,
      services: [],
      labels: {},
    })
    const source = accessLogSourceCreate(createResult({ records: [], partial: false, malformedLines: 0 }))
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      projectAccessLogSource: source,
    })
    const leo = { transport: "unix", username: "leo" } as const

    const malformed = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs?limit=0", leo)
    expect(malformed.response.status).toBe(400)
    expect(malformed.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.invalid-input",
        status: 400,
        hint: "Use a limit from 1 through 1000 and a cursor returned by the API.",
      },
    })

    source.result = {
      ...createResultError("projectAccessLogSourceFile", "access log cursor is invalid"),
      code: "access-log.invalid-cursor",
    } as unknown as Result<ProjectAccessLogPage>
    const invalidCursor = await requestJson(
      handler,
      "/api/v1/users/leo/projects/opencode/access-logs?before=opaque",
      leo,
    )
    expect(invalidCursor.response.status).toBe(400)
    expect(invalidCursor.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.invalid-cursor",
        status: 400,
        hint: "Use a cursor returned by the API.",
      },
    })

    source.result = {
      ...createResultError("projectAccessLogSourceFile", "access log cursor has expired"),
      code: "access-log.cursor-expired",
    } as unknown as Result<ProjectAccessLogPage>
    const expired = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs?before=opaque", leo)
    expect(expired.response.status).toBe(410)
    expect(expired.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.cursor-expired",
        status: 410,
        hint: "Refresh the access-log list to start a new page.",
      },
    })

    source.result = {
      ...createResultError("projectAccessLogSourceFile", "access log storage is unavailable"),
      code: "access-log.storage-unavailable",
    } as unknown as Result<ProjectAccessLogPage>
    const storageUnavailable = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs", leo)
    expect(storageUnavailable.response.status).toBe(503)
    expect(storageUnavailable.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.storage-unavailable",
        status: 503,
        retryable: true,
        hint: "Check the configured access-log directory and daemon permissions, then retry.",
      },
    })

    source.result = {
      ...createResultError("projectAccessLogSourceFile", "access log changed while being read"),
      code: "access-log.rotation-race",
    } as unknown as Result<ProjectAccessLogPage>
    const transient = await requestJson(handler, "/api/v1/users/leo/projects/opencode/access-logs", leo)
    expect(transient.response.status).toBe(503)
    expect(transient.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.rotation-race",
        status: 503,
        retryable: true,
        hint: "The log changed while it was being read. Refresh the list and retry.",
      },
    })

    for (const name of ["disabled", "catalog"]) {
      const unavailable = await requestJson(handler, `/api/v1/users/leo/projects/${name}/access-logs`, leo)
      expect(unavailable.response.status).toBe(503)
      expect(unavailable.body).toMatchObject({
        success: false,
        error: {
          code: "access-log.unavailable",
          status: 503,
          retryable: true,
          hint: "Enable access-log storage in the daemon configuration and retry.",
        },
      })
    }
    expect(source.calls).toHaveLength(4)

    const storageDisabled = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
    })
    const storage = await requestJson(storageDisabled, "/api/v1/users/leo/projects/opencode/access-logs", leo)
    expect(storage.response.status).toBe(503)
    expect(storage.body).toMatchObject({
      success: false,
      error: {
        code: "access-log.unavailable",
        status: 503,
        hint: "Enable access-log storage in the daemon configuration and retry.",
      },
    })
    expect(storage.response.headers.get("cache-control")).toBe("no-store")
  })

  test("keeps real Git history clean and records one actor commit per changed API mutation", async () => {
    const directory = mkdtempSync(join(Bun.env.TMPDIR ?? "/tmp", "project-registry-api-"))
    temporaryDirectories.push(directory)
    const repositoryR = await projectRepositoryOpen({ dir: directory, branch: "main" })
    expect(repositoryR.success).toBe(true)
    if (!repositoryR.success) return
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository: repositoryR.data, caddyApplication: application })
    const leo = { transport: "unix", username: "leo" } as const

    const created = await requestJson(handler, "/api/v1/users/leo/projects", leo, "POST", {
      expectedRevision: "",
      name: "history-app",
      caddy: { port: 4300, domains: ["history.wonder1.de"] },
    })
    expect(created.response.status).toBe(201)
    const createData = created.body.data as ProjectRepositoryMutation

    const unchanged = await requestJson(handler, "/api/v1/users/leo/projects/history-app", leo, "PATCH", {
      expectedRevision: createData.revision,
    })
    expect(unchanged.body).toMatchObject({ success: true, data: { changed: false } })

    const edited = await requestJson(handler, "/api/v1/users/leo/projects/history-app", leo, "PATCH", {
      expectedRevision: createData.revision,
      description: "changed",
    })
    expect(edited.response.status).toBe(200)
    const editData = edited.body.data as ProjectRepositoryMutation

    const deleted = await requestJson(handler, "/api/v1/users/leo/projects/history-app", leo, "DELETE", {
      expectedRevision: editData.revision,
    })
    expect(deleted.response.status).toBe(200)

    const history = await requestJson(handler, "/api/v1/users/leo/projects/history-app/history", leo)
    expect(history.response.status).toBe(200)
    const commits = history.body.data as GitStoreCommitInfo[]
    expect(commits).toHaveLength(3)
    expect(commits.map((entry) => entry.message)).toEqual([
      "project-registry delete leo/history-app actor=leo",
      "project-registry edit leo/history-app actor=leo",
      "project-registry create leo/history-app actor=leo",
    ])
    expect(application.projectChanges).toBe(3)

    const readinessR = await repositoryR.data.readiness()
    expect(readinessR).toMatchObject({ success: true, data: { ready: true, clean: true } })
  })

  test("returns deterministic errors for invalid paths, inputs, methods, and HTTP access", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const leo = { transport: "unix", username: "leo" } as const

    const unknown = await requestJson(handler, "/api/v1/users/leo/projects/opencode/extra", leo)
    expect(unknown.response.status).toBe(404)
    expect(unknown.body).toMatchObject({ success: false, error: { code: "api.not-found", status: 404 } })

    const invalidLimit = await requestJson(handler, "/history?limit=0", leo)
    expect(invalidLimit.response.status).toBe(400)
    expect(invalidLimit.body).toMatchObject({ success: false, code: "request.invalid" })

    const unsupportedRequests: Array<[string, string]> = [
      ["PUT", "/api/v1/users/leo/projects/opencode"],
      ["POST", "/projects"],
      ["POST", "/api/v1/caddy/status"],
      ["GET", "/api/v1/caddy/regenerate"],
      ["GET", "/regenerate"],
    ]
    for (const [methodName, path] of unsupportedRequests) {
      const method = await requestJson(handler, path, leo, methodName)
      expect(method.response.status).toBe(405)
      expect(method.response.headers.get("allow")).not.toBeNull()
    }

    const malformed = await handler(
      new Request("http://localhost/api/v1/users/leo/projects/opencode", { method: "PATCH", body: "{" }),
      leo,
    )
    expect(malformed.status).toBe(400)

    const readsBefore = repository.reads
    for (const path of [
      "/api/v1/users/leo/projects",
      "/api/v1/users/leo/projects/opencode",
      "/api/v1/users/leo/projects/opencode/history",
      "/api/v1/caddy/config",
      "/api/v1/caddy/status",
      "/api/v1/caddy/regenerate",
      "/projects",
      "/projects/opencode",
      "/config",
      "/history",
      "/regenerate",
    ]) {
      const method = path.endsWith("regenerate") ? "POST" : "GET"
      const denied = await requestJson(handler, path, { transport: "http" }, method)
      expect(denied.response.status).toBe(401)
    }
    expect(repository.reads).toBe(readsBefore)
  })

  test("requires authentication and rejects organization project owners outside the route owner", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const body = {
      expectedRevision: revision,
      operation: {
        action: "split",
        source: { owner: "david", name: "david-app" },
        serviceId: "default",
        target: { owner: "david", name: "new-app" },
      },
    }
    const unauthenticated = await requestJson(
      handler,
      "/api/v1/users/leo/projects/organization",
      { transport: "http" },
      "POST",
      body,
    )
    expect(unauthenticated.response.status).toBe(401)

    const mismatch = await requestJson(
      handler,
      "/api/v1/users/leo/projects/organization",
      { transport: "unix", username: "leo" },
      "POST",
      body,
    )
    expect(mismatch.response.status).toBe(400)
    expect(mismatch.body).toMatchObject({ success: false, error: { code: "request.invalid", status: 400 } })
    expect(repository.transactions).toHaveLength(0)
  })

  test("returns a revision conflict and validates malformed organization operations", async () => {
    const repository = repositoryCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const context = { transport: "unix", username: "leo" } as const
    const operation = { action: "sectionRename", section: "", displayName: "Engineering" }

    const invalid = await requestJson(handler, "/api/v1/users/leo/projects/organization", context, "POST", {
      expectedRevision: revision,
      operation: { ...operation, displayName: " " },
    })
    expect(invalid.response.status).toBe(400)
    expect(invalid.body).toMatchObject({ success: false, error: { code: "request.invalid" } })

    const stale = await requestJson(handler, "/api/v1/users/leo/projects/organization", context, "POST", {
      expectedRevision: "c".repeat(40),
      operation,
    })
    expect(stale.response.status).toBe(409)
    expect(stale.body).toMatchObject({ success: false, error: { code: "projects.revision-conflict", status: 409 } })
    expect(repository.transactions).toHaveLength(1)
    expect(repository.transactions[0]?.expectedRevision).toBe("c".repeat(40))
  })

  test("applies owner-scoped merge, split, and section rename through one transaction each", async () => {
    const repository = repositoryCreate()
    const source = { ...repository.projects[0]!, name: "second", labels: { section: "Tools" } }
    repository.projects[0] = { ...repository.projects[0]!, labels: { section: "Tools" } }
    repository.projects.push(source)
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })
    const context = { transport: "unix", username: "leo" } as const
    const target = repository.projects[0]!
    const targetCanonical = projectMigrate(target)
    const sourceCanonical = projectMigrate(source)
    expect(targetCanonical.success && sourceCanonical.success).toBe(true)
    if (!targetCanonical.success || !sourceCanonical.success) throw new Error("fixtures must migrate")
    const entries = [
      ...targetCanonical.data.services.map((service, order) => ({
        project: { owner: "leo", name: "opencode" },
        serviceId: service.id,
        order,
      })),
      ...sourceCanonical.data.services.map((service, order) => ({
        project: { owner: "leo", name: "second" },
        serviceId: service.id,
        order: order + targetCanonical.data.services.length,
      })),
    ]
    const postOrganization = (operation: unknown) =>
      requestJson(handler, "/api/v1/users/leo/projects/organization", context, "POST", {
        expectedRevision: repository.revision,
        operation,
      })

    const merged = await postOrganization({
      action: "merge",
      target: { owner: "leo", name: "opencode" },
      sources: [{ owner: "leo", name: "second" }],
      entries,
    })
    expect(merged.response.status).toBe(200)
    expect(merged.body).toMatchObject({
      success: true,
      data: { action: "transaction", removed: [{ owner: "leo", name: "second" }] },
    })
    expect(repository.projects.some((project) => project.owner === "leo" && project.name === "second")).toBe(false)

    const mergedProject = projectMigrate(repository.projects.find((project) => project.name === "opencode")!)
    expect(mergedProject.success).toBe(true)
    if (!mergedProject.success) throw new Error("merged fixture must migrate")
    const split = await postOrganization({
      action: "split",
      source: { owner: "leo", name: "opencode" },
      serviceId: mergedProject.data.services[0]!.id,
      target: { owner: "leo", name: "split-out" },
      targetDisplayName: "Split service",
    })
    expect(split.response.status).toBe(200)
    expect(split.body).toMatchObject({
      success: true,
      data: {
        action: "transaction",
        written: [
          { owner: "leo", name: "opencode" },
          { owner: "leo", name: "split-out" },
        ],
      },
    })

    const renamed = await postOrganization({ action: "sectionRename", section: "tools", displayName: "Engineering" })
    expect(renamed.response.status).toBe(200)
    expect(renamed.body).toMatchObject({ success: true, data: { action: "transaction" } })
    expect(repository.transactions).toHaveLength(3)
    expect(application.projectChanges).toBe(3)
    expect(
      repository.transactions.every((transaction) =>
        (transaction.writes as Project[]).every((project) => project.owner === "leo"),
      ),
    ).toBe(true)
  })

  test("applies owner-scoped complete multi-project display edits in one revisioned transaction", async () => {
    const repository = repositoryCreate()
    const second = { ...repository.projects[0]!, name: "second" }
    repository.projects.push(second)
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const context = { transport: "unix", username: "leo" } as const
    const first = projectMigrate(repository.projects[0]!)
    const other = projectMigrate(second)
    expect(first.success && other.success).toBe(true)
    if (!first.success || !other.success) throw new Error("fixtures must migrate")
    const operation = {
      action: "displayEdit",
      projects: [
        {
          key: { owner: "leo", name: "opencode" },
          displayName: "Tools",
          services: first.data.services.map((service, order) => ({ id: service.id, displayName: "Web", order })),
        },
        {
          key: { owner: "leo", name: "second" },
          services: other.data.services.map((service, order) => ({ id: service.id, order })),
        },
      ],
    }
    const post = (nextOperation: unknown, expectedRevision = repository.revision) =>
      requestJson(handler, "/api/v1/users/leo/projects/organization", context, "POST", {
        expectedRevision,
        operation: nextOperation,
      })

    const incomplete = await post({ ...operation, projects: [{ ...operation.projects[0], services: [] }] })
    expect(incomplete.response.status).toBe(400)
    expect(repository.transactions).toHaveLength(0)
    const crossOwner = await post({
      ...operation,
      projects: [{ ...operation.projects[0], key: { owner: "david", name: "opencode" } }],
    })
    expect(crossOwner.response.status).toBe(400)
    expect(repository.transactions).toHaveLength(0)
    const stale = await post(operation, "c".repeat(40))
    expect(stale.response.status).toBe(409)
    expect(repository.transactions).toHaveLength(1)
    expect(repository.transactions[0]?.expectedRevision).toBe("c".repeat(40))

    const updated = await post(operation)
    expect(updated.response.status).toBe(200)
    expect(updated.body).toMatchObject({
      success: true,
      data: {
        action: "transaction",
        written: [
          { owner: "leo", name: "opencode" },
          { owner: "leo", name: "second" },
        ],
      },
    })
    expect(repository.transactions).toHaveLength(2)
    expect(repository.transactions[1]?.expectedRevision).toBe(revision)
    expect(repository.projects.find((project) => project.name === "opencode")).toMatchObject({ displayName: "Tools" })
  })

  test("accepts and returns project and service display names and service ordering through PATCH and reads", async () => {
    const repository = repositoryCreate()
    const original = projectMigrate(repository.projects[0]!)
    expect(original.success).toBe(true)
    if (!original.success) throw new Error("fixture must migrate")
    const services = original.data.services.map((service, index) => ({ ...service, order: index }))
    repository.projects[0] = { ...original.data, services }
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: caddyApplicationCreate() })
    const context = { transport: "unix", username: "leo" } as const
    const patch = await requestJson(handler, "/api/v1/users/leo/projects/opencode", context, "PATCH", {
      expectedRevision: revision,
      displayName: "Developer Tools",
      services: services.map((service, index) => ({
        id: service.id,
        displayName: `Service ${index + 1}`,
        order: services.length - index,
      })),
    })
    expect(patch.response.status).toBe(200)
    const read = await requestJson(handler, "/api/v1/users/leo/projects/opencode", context)
    expect(read.body).toMatchObject({
      success: true,
      data: {
        project: {
          displayName: "Developer Tools",
          services: services.map((service, index) => ({
            id: service.id,
            displayName: `Service ${index + 1}`,
            order: services.length - index,
          })),
        },
      },
    })
    const listed = await requestJson(handler, "/api/v1/users/leo/projects", context)
    expect(listed.body).toMatchObject({
      success: true,
      data: {
        projects: [
          {
            displayName: "Developer Tools",
            services: services.map((service, index) => ({
              id: service.id,
              displayName: `Service ${index + 1}`,
              order: services.length - index,
            })),
          },
        ],
      },
    })
  })
})

describe("project route check API", () => {
  const socketContext = { transport: "unix", username: "leo" } as const
  const probed: string[] = []
  const probe = async (hostname: string) => {
    probed.push(hostname)
    return createResult({
      hostname,
      addresses: ["203.0.113.7"],
      tls: { authorized: true, validTo: null as string | null, issuer: "Test CA" },
      httpStatus: 200,
      httpMs: 3,
      ok: true,
      error: null as string | null,
    })
  }

  test("probes served domains for the socket owner and reports per-service rows", async () => {
    probed.length = 0
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      routeCheckProbe: probe,
    })
    const checked = await requestJson(handler, "/api/v1/projects/opencode/route-check", socketContext)
    expect(checked.response.status).toBe(200)
    expect(checked.body).toMatchObject({
      success: true,
      data: {
        project: "opencode",
        rows: [
          { service: "default", hostname: "opencode.example", httpStatus: 200, ok: true },
          { service: "default", hostname: "oc.example", httpStatus: 200, ok: true },
        ],
      },
    })
    expect(probed).toEqual(["opencode.example", "oc.example"])
  })

  test("rejects unknown projects, unknown services, and unwelcome transports or methods", async () => {
    probed.length = 0
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      routeCheckProbe: probe,
    })
    const missing = await requestJson(handler, "/api/v1/projects/missing/route-check", socketContext)
    const wrongService = await requestJson(handler, "/api/v1/projects/opencode/route-check?service=nope", socketContext)
    const anonymous = await requestJson(handler, "/api/v1/projects/opencode/route-check", { transport: "http" })
    const anonymousVersioned = await requestJson(handler, "/api/v1/users/leo/projects/opencode/route-check", {
      transport: "http",
    })
    const foreignOwner = await requestJson(handler, "/api/v1/users/leo/projects/opencode/route-check", {
      transport: "unix",
      username: "david",
    })
    const httpSelf = await requestJson(handler, "/api/v1/projects/opencode/route-check", {
      transport: "http",
      access: socketAccessCreate("leo", "own", { leo: "own" }),
    })
    const wrongMethod = await requestJson(handler, "/api/v1/projects/opencode/route-check", socketContext, "POST")
    expect(missing.response.status).toBe(404)
    expect(wrongService.response.status).toBe(404)
    expect(wrongService.body).toMatchObject({
      success: false,
      error: { code: "route-check.service-not-found" },
    })
    expect(anonymous.response.status).toBe(404)
    expect(anonymousVersioned.response.status).toBe(401)
    expect(foreignOwner.response.status).toBe(403)
    expect(httpSelf.response.status).toBe(404)
    expect(wrongMethod.response.status).toBe(405)
    expect(probed).toEqual([])
  })

  test("serves the versioned owner path for the owning user", async () => {
    probed.length = 0
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      routeCheckProbe: probe,
    })
    const checked = await requestJson(handler, "/api/v1/users/leo/projects/opencode/route-check", socketContext)
    expect(checked.response.status).toBe(200)
    expect(checked.body).toMatchObject({ success: true, data: { project: "opencode" } })
    expect(probed).toEqual(["opencode.example", "oc.example"])
  })
})

describe("dev servers API (dark-gated)", () => {
  const socketContext = { transport: "unix", username: "tim" } as const

  function devLease(owner: string, name: string): DevLeaseRecord {
    return {
      projectKey: { owner, name },
      user: owner,
      port: 4300,
      unit: `dev-${owner}-${name}.service`,
      state: "active",
      ttlMs: 14_400_000,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    }
  }

  function devTrackingCreate(leases: DevLeaseRecord[]): DevLeaseTracking {
    let state: DevLeaseTrackingState = { version: 1, leases }
    return {
      read: async () => createResult(state),
      write: async (next) => {
        state = next
        return createResult(undefined)
      },
    }
  }

  test("rejects dev verbs with 409 while the flag is off", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
    })
    const listed = await requestJson(handler, "/api/v1/users/tim/dev", socketContext)
    expect(listed.response.status).toBe(409)
    expect(listed.body).toMatchObject({
      success: false,
      error: { code: "dev.disabled", message: "Dev servers are disabled." },
    })

    const started = await requestJson(handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })
    expect(started.response.status).toBe(409)
    expect(started.body).toMatchObject({ success: false, error: { code: "dev.disabled" } })

    const stopped = await requestJson(handler, "/api/v1/users/tim/dev/akademie", socketContext, "DELETE", {})
    expect(stopped.response.status).toBe(409)
    expect(stopped.body).toMatchObject({ success: false, error: { code: "dev.disabled" } })
  })

  test("rejects cross-owner dev routes for the socket user", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      dev: { enabled: true, tracking: devTrackingCreate([]) },
    })
    const listed = await requestJson(handler, "/api/v1/users/leo/dev", socketContext)
    expect(listed.response.status).toBe(403)
    expect(listed.body).toMatchObject({ success: false, error: { code: "projects.forbidden" } })
  })

  test("lists only the owning user's leases when enabled", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      dev: { enabled: true, tracking: devTrackingCreate([devLease("tim", "akademie"), devLease("leo", "site")]) },
    })
    const listed = await requestJson(handler, "/api/v1/users/tim/dev", socketContext)
    expect(listed.response.status).toBe(200)
    expect(listed.body).toMatchObject({
      success: true,
      data: { leases: [{ port: 4300, unit: "dev-tim-akademie.service" }] },
    })
    expect(JSON.stringify(listed.body)).not.toContain("leo-site")
  })

  test("parks up and down behind 503 until spawning lands", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      dev: { enabled: true, tracking: devTrackingCreate([]) },
    })
    const started = await requestJson(handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
      ttlMs: 3600000,
    })
    expect(started.response.status).toBe(503)
    expect(started.body).toMatchObject({ success: false, error: { code: "caddy.unavailable" } })

    const invalid = await requestJson(handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "Akademie",
    })
    expect(invalid.response.status).toBe(400)

    const stopped = await requestJson(handler, "/api/v1/users/tim/dev/akademie", socketContext, "DELETE", {})
    expect(stopped.response.status).toBe(503)
    expect(stopped.body).toMatchObject({ success: false, error: { code: "caddy.unavailable" } })
  })
})

describe("dev servers API enabled lifecycle (D2)", () => {
  const socketContext = { transport: "unix", username: "tim" } as const

  type RunnerCall = { command: string; args: readonly string[]; input: string }

  function wiredHandlerCreate(
    options: {
      leases?: DevLeaseRecord[]
      runnerBehavior?: (call: RunnerCall) => { exitCode: number; stdout: string; stderr: string }
      commandFilesystem?: {
        readFile: (path: string) => Promise<string>
        realpath: (path: string) => Promise<string>
        stat: (path: string) => Promise<{ isDirectory(): boolean }>
      }
      fetchBehavior?: () => Promise<Response>
    } = {},
  ) {
    const calls: RunnerCall[] = []
    let state: DevLeaseTrackingState = { version: 1, leases: options.leases ?? [] }
    const tracking: DevLeaseTracking = {
      read: async () => createResult(state),
      write: async (next) => {
        state = next
        return createResult(undefined)
      },
    }
    const runner = async (command: string, args: readonly string[], input: string) => {
      calls.push({ command, args, input })
      if (command === "ss") {
        const start = calls.filter((call) => call.command === "systemd-run").at(-1)
        const port = start?.args
          .find((arg) => arg.startsWith("--setenv=PORT="))
          ?.split("=")
          .at(-1)
        return createResult({
          exitCode: 0,
          stdout: port ? `LISTEN 0 128 127.0.0.1:${port} 0.0.0.0:* cgroup:/test/unit\n` : "",
          stderr: "",
        })
      }
      if (command === "systemctl" && args[0] === "show")
        return createResult({ exitCode: 0, stdout: "/test/unit\n", stderr: "" })
      if (command === "systemctl" && args[0] === "is-active" && calls.some((call) => call.command === "systemd-run")) {
        const stopped = calls.some(
          (call) => call.command === "systemctl" && call.args[0] === "stop" && call.args[1] === args[1],
        )
        return createResult({ exitCode: stopped ? 3 : 0, stdout: stopped ? "inactive\n" : "active\n", stderr: "" })
      }
      const behavior = options.runnerBehavior ?? (() => ({ exitCode: 0, stdout: "", stderr: "" }))
      return createResult(behavior({ command, args, input }))
    }
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: application,
      portRange: { from: 4400, to: 4402 },
      dev: {
        enabled: true,
        tracking,
        processRunner: runner,
        projectsRoot: "/projects",
        userResolve: async () => createResult({ uid: 1002 }),
        commandFilesystem: options.commandFilesystem ?? {
          readFile: async (path: string) => {
            if (path.endsWith("package.json")) return JSON.stringify({ scripts: { dev: "vite" } })
            throw new Error(`ENOENT: ${path}`)
          },
          realpath: async (path: string) => path,
          stat: async () => ({ isDirectory: () => true }),
        },
        pathValue: "/usr/bin",
        fetch: options.fetchBehavior ?? (async () => new Response("ok", { status: 200 })),
        clock: () => 1_700_000_000_000,
        wait: async () => undefined,
      },
    })
    return { handler, application, calls, stateGet: () => state }
  }

  test("up spawns the user-sliced unit and returns the active lease", async () => {
    const wired = wiredHandlerCreate()
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })

    expect(started.response.status).toBe(200)
    expect(started.body).toMatchObject({
      success: true,
      data: {
        port: 4400,
        unit: "dev-tim-akademie.service",
        state: "active",
        user: "tim",
        projectKey: { owner: "tim", name: "akademie" },
        expiresAt: 1_700_000_000_000 + 14_400_000,
      },
    })
    const spawn = wired.calls.find((call) => call.command === "systemd-run")
    expect(spawn?.args).toContain("--property=User=tim")
    expect(spawn?.args).toContain("--property=Slice=user-1002.slice")
    expect(spawn?.args).toContain("--working-directory=/projects/akademie")
    // Localhost-only: dev up injects no Caddy route, so it never regenerates.
    expect(wired.application.regenerations).toBe(0)
    expect(started.body).toMatchObject({ success: true })
    if (started.body.success === true) expect(started.body.data).not.toHaveProperty("hostname")
    expect(wired.stateGet().leases).toHaveLength(1)
  })

  test("up stays dark-gated off and rejects cross-owner routes", async () => {
    const wired = wiredHandlerCreate()
    const dark = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
    })
    const listed = await requestJson(dark, "/api/v1/users/tim/dev", socketContext)
    expect(listed.response.status).toBe(409)
    expect(listed.body).toMatchObject({ error: { code: "dev.disabled" } })

    const foreign = await requestJson(wired.handler, "/api/v1/users/leo/dev", socketContext, "POST", {
      project: "akademie",
    })
    expect(foreign.response.status).toBe(403)
  })

  test("a second up returns the lease unchanged without spawning again", async () => {
    const wired = wiredHandlerCreate({
      runnerBehavior: (call) =>
        call.command === "systemctl" && call.args[0] === "is-active"
          ? { exitCode: 0, stdout: "active\n", stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "" },
    })
    const first = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })
    expect(first.response.status).toBe(200)
    const spawnsBefore = wired.calls.filter((call) => call.command === "systemd-run").length

    const second = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })
    expect(second.response.status).toBe(200)
    expect(second.body).toMatchObject({ success: true, data: { port: 4400 } })
    expect(second.body).toEqual(first.body)
    expect(wired.calls.filter((call) => call.command === "systemd-run")).toHaveLength(spawnsBefore)
    expect(wired.application.regenerations).toBe(0)
  })

  test("down stops the unit and deletes the lease without regenerating Caddy", async () => {
    const wired = wiredHandlerCreate()
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })
    expect(started.response.status).toBe(200)

    const stopped = await requestJson(wired.handler, "/api/v1/users/tim/dev/akademie", socketContext, "DELETE", {})
    expect(stopped.response.status).toBe(200)
    expect(stopped.body).toMatchObject({
      success: true,
      data: { project: "akademie", owner: "tim", stopped: true },
    })
    expect(wired.calls).toContainEqual({
      command: "systemctl",
      args: ["stop", "dev-tim-akademie.service"],
      input: "",
    })
    expect(wired.stateGet().leases).toEqual([])
    expect(wired.application.regenerations).toBe(0)

    const listed = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext)
    expect(listed.body).toMatchObject({ success: true, data: { leases: [] } })
  })

  test("down for an unknown lease reports not found", async () => {
    const wired = wiredHandlerCreate()
    const stopped = await requestJson(wired.handler, "/api/v1/users/tim/dev/akademie", socketContext, "DELETE", {})

    expect(stopped.response.status).toBe(404)
    expect(stopped.body).toMatchObject({ success: false, error: { code: "projects.not-found" } })
  })

  test("up maps a spawn failure to 503 with no lease residue", async () => {
    const wired = wiredHandlerCreate({
      runnerBehavior: (call) =>
        call.command === "systemd-run"
          ? { exitCode: 1, stdout: "", stderr: "Failed" }
          : { exitCode: 0, stdout: "", stderr: "" },
    })
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })

    expect(started.response.status).toBe(503)
    expect(started.body).toMatchObject({ success: false, error: { code: "caddy.unavailable" } })
    expect(wired.stateGet().leases).toEqual([])
    expect(wired.application.regenerations).toBe(0)
  })

  test("up maps a missing project directory to 404 without spawning", async () => {
    const wired = wiredHandlerCreate({
      commandFilesystem: {
        readFile: async () => {
          throw new Error("ENOENT")
        },
        realpath: async () => {
          throw new Error("ENOENT")
        },
        stat: async () => ({ isDirectory: () => true }),
      },
    })
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })

    expect(started.response.status).toBe(404)
    expect(started.body).toMatchObject({ success: false, error: { code: "dev.not-found" } })
    expect(wired.calls).toEqual([])
  })

  test("up maps a missing dev script to 400 without spawning", async () => {
    const wired = wiredHandlerCreate({
      commandFilesystem: {
        readFile: async () => JSON.stringify({ name: "akademie" }),
        realpath: async (path: string) => path,
        stat: async () => ({ isDirectory: () => true }),
      },
    })
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })

    expect(started.response.status).toBe(400)
    expect(started.body).toMatchObject({ success: false, error: { code: "request.invalid" } })
    expect(wired.calls).toEqual([{ command: "ss", args: ["-H", "-ltn", "--cgroup"], input: "" }])
  })

  test("up maps a symlink escape out of the dev root to 403, never 500", async () => {
    const wired = wiredHandlerCreate({
      commandFilesystem: {
        readFile: async () => JSON.stringify({ scripts: { dev: "vite" } }),
        realpath: async (path: string) => (path === "/projects/akademie" ? "/etc" : path),
        stat: async () => ({ isDirectory: () => true }),
      },
    })
    const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", {
      project: "akademie",
    })

    expect(started.response.status).toBe(403)
    expect(started.body).toMatchObject({ success: false, error: { code: "dev.forbidden" } })
    expect(wired.calls).toEqual([])
  })

  test("up rejects a relative --root and an invalid service before touching the filesystem", async () => {
    const wired = wiredHandlerCreate()
    for (const body of [
      { project: "akademie", root: "projects" },
      { project: "akademie", service: "Web" },
    ]) {
      const started = await requestJson(wired.handler, "/api/v1/users/tim/dev", socketContext, "POST", body)
      expect(started.response.status).toBe(400)
    }
    expect(wired.calls).toEqual([])
  })
})

describe("project service delete API", () => {
  const path = "/api/v1/users/david/projects/david-app/services/api"

  function repositoryWithServices(serviceIds: string[]): RepositoryFake {
    const repository = repositoryCreate()
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "david",
      name: "david-app",
      services: serviceIds.map((id, index) => ({
        id,
        units: [],
        ownership: "registry",
        caddy: { port: 4100 + index, domains: [`${id}.david.example`] },
      })),
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    repository.projects = repository.projects.map((project) =>
      project.owner === "david" && project.name === "david-app" ? canonicalR.data : project,
    )
    return repository
  }

  test("persists sibling services and regenerates Caddy", async () => {
    const repository = repositoryWithServices(["api", "default"])
    const application = caddyApplicationCreate()
    const handler = projectRegistryApiHandlerCreate({ repository, caddyApplication: application })

    const result = await requestJson(handler, path, { transport: "unix", username: "david" }, "DELETE", {
      expectedRevision: revision,
    })

    expect(result.response.status).toBe(200)
    expect(result.body).toMatchObject({ success: true, data: { action: "edit", changed: true } })
    const project = repository.projects.find((entry) => entry.name === "david-app")
    expect(project?.services).toHaveLength(1)
    expect(project).toMatchObject({ services: [{ id: "default" }] })
    expect(repository.projects.some((entry) => entry.name === "opencode")).toBe(true)
    expect(application.projectChanges).toBe(1)
  })

  test("rejects the last service and other owners without regenerating Caddy", async () => {
    const application = caddyApplicationCreate()
    const lastRepository = repositoryWithServices(["api"])
    const last = await requestJson(
      projectRegistryApiHandlerCreate({ repository: lastRepository, caddyApplication: application }),
      path,
      { transport: "unix", username: "david" },
      "DELETE",
      { expectedRevision: revision },
    )
    expect(last.response.status).toBe(409)
    expect(last.body).toMatchObject({ success: false, error: { code: "projects.conflict" } })
    expect(lastRepository.projects.find((entry) => entry.name === "david-app")?.services).toHaveLength(1)

    const foreign = await requestJson(
      projectRegistryApiHandlerCreate({
        repository: repositoryWithServices(["api", "default"]),
        caddyApplication: application,
      }),
      path,
      { transport: "unix", username: "leo" },
      "DELETE",
      { expectedRevision: revision },
    )
    expect(foreign.response.status).toBe(403)
    expect(application.projectChanges).toBe(0)
  })
})

describe("Zitadel project owner claim API", () => {
  test("rejects web actors and fails closed when the socket operation is disabled", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
    })
    const path = "/api/v1/zitadel/projects/123/owner-claim"
    const web = await requestJson(
      handler,
      path,
      { transport: "http", access: socketAccessCreate("tim", "own", {}) },
      "POST",
    )
    expect(web.response.status).toBe(403)
    const socket = await requestJson(handler, path, { transport: "unix", username: "tim" }, "POST")
    expect(socket.response.status).toBe(503)
    const wrongMethod = await requestJson(handler, path, { transport: "unix", username: "tim" })
    expect(wrongMethod.response.status).toBe(405)
  })
})

describe("project Pages domain API", () => {
  const sharedPath = "/api/v1/users/shared/projects/freewebkatalog/pages-domains"
  const primary = {
    hostname: "freewebkatalog.contentoren.de",
    pagesProject: "freewebkatalog",
    purpose: "primary",
  } as const
  const wwwRedirect = {
    hostname: "www.freewebkatalog.contentoren.de",
    pagesProject: "freewebkatalog-www-redirect",
    purpose: "www-redirect",
  } as const

  function sharedProjectAdd(repository: RepositoryFake, pagesDomains: unknown[] = []): void {
    const canonicalR = projectMigrate({
      schemaVersion: 2,
      owner: "shared",
      name: "freewebkatalog",
      services: [],
      ...(pagesDomains.length === 0 ? {} : { pagesDomains }),
    })
    if (!canonicalR.success) throw new Error(canonicalR.errorMessage)
    repository.projects.push(canonicalR.data)
  }

  function memberAccess(role: "shared-member" | "reader-all" | "writer-all" | undefined) {
    return async (username: string) =>
      createResult<ProjectAccess>({
        actorResolve: async () => createResult({ subject: `${username}-subject`, username, role: "own" as const }),
        ownerRoleResolve: async (owner) =>
          createResult(owner === "shared" ? role : username === owner ? "own" : undefined),
      })
  }

  function pagesDomainsOf(repository: RepositoryFake): unknown {
    const stored = repository.projects.find(
      (project) => project.owner === "shared" && project.name === "freewebkatalog",
    )
    const canonicalR = projectMigrate(stored)
    return canonicalR.success ? canonicalR.data.pagesDomains : undefined
  }

  test("adds, lists, and removes domains for a shared-project member and notifies the DNS hooks", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const application = caddyApplicationCreate()
    const edits: { previous: unknown; next: unknown }[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: application,
      socketAccessResolve: memberAccess("shared-member"),
      projectEditAfterPersistence: (previous, next) => edits.push({ previous, next }),
    })
    const tim = { transport: "unix", username: "tim" } as const

    const added = await requestJson(handler, sharedPath, tim, "POST", { expectedRevision: revision, ...primary })
    expect(added.response.status).toBe(200)
    expect(added.body).toMatchObject({ success: true, data: { action: "edit", changed: true } })
    expect(pagesDomainsOf(repository)).toEqual([primary])
    expect(edits).toHaveLength(1)
    expect((edits[0]!.next as Project).pagesDomains).toEqual([primary])
    expect(application.projectChanges).toBe(0)

    const second = await requestJson(handler, sharedPath, tim, "POST", {
      expectedRevision: nextRevision,
      ...wwwRedirect,
    })
    expect(second.response.status).toBe(200)
    const listed = await requestJson(handler, sharedPath, tim)
    expect(listed.body).toMatchObject({
      success: true,
      data: { revision: repository.revision, pagesDomains: [primary, wwwRedirect] },
    })

    const removed = await requestJson(handler, `${sharedPath}/${wwwRedirect.hostname}`, tim, "DELETE", {
      expectedRevision: repository.revision,
    })
    expect(removed.response.status).toBe(200)
    expect(pagesDomainsOf(repository)).toEqual([primary])
    expect(edits).toHaveLength(3)
  })

  test("allows a Pages domain matching the same project's external service", async () => {
    const repository = repositoryCreate()
    const project = projectMigrate({
      schemaVersion: 2,
      owner: "shared",
      name: "freewebkatalog",
      services: [{ id: "default", ownership: "external", caddy: { port: 3030, domains: [primary.hostname] } }],
    })
    if (!project.success) throw new Error(project.errorMessage)
    repository.projects.push(project.data)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })
    const result = await requestJson(handler, sharedPath, { transport: "unix", username: "tim" }, "POST", {
      expectedRevision: revision,
      ...primary,
    })
    expect(result.response.status).toBe(200)
    expect(pagesDomainsOf(repository)).toEqual([primary])
  })

  test("removing the last domain clears the desired state", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository, [primary])
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })

    const removed = await requestJson(
      handler,
      `${sharedPath}/${primary.hostname}`,
      { transport: "unix", username: "tim" },
      "DELETE",
      {
        expectedRevision: revision,
      },
    )

    expect(removed.response.status).toBe(200)
    expect(pagesDomainsOf(repository)).toBeUndefined()
  })

  test("identical re-adds are unchanged and do not notify DNS", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository, [primary])
    let notified = 0
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
      projectEditAfterPersistence: () => {
        notified += 1
      },
    })

    const result = await requestJson(handler, sharedPath, { transport: "unix", username: "tim" }, "POST", {
      expectedRevision: revision,
      ...primary,
    })

    expect(result.body).toMatchObject({ success: true, data: { changed: false } })
    expect(notified).toBe(0)
  })

  test("rejects non-members, read-only identities, and anonymous callers without changing state", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const body = { expectedRevision: revision, ...primary }
    const outsider = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess(undefined),
    })
    const reader = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("reader-all"),
    })

    expect(
      (await requestJson(outsider, sharedPath, { transport: "unix", username: "leo" }, "POST", body)).response.status,
    ).toBe(403)
    expect((await requestJson(outsider, sharedPath, { transport: "unix", username: "leo" })).response.status).toBe(403)
    expect(
      (await requestJson(reader, sharedPath, { transport: "unix", username: "ro" }, "POST", body)).response.status,
    ).toBe(403)
    expect(
      (
        await requestJson(
          reader,
          `${sharedPath}/${primary.hostname}/adopt`,
          { transport: "unix", username: "ro" },
          "POST",
        )
      ).response.status,
    ).toBe(403)
    expect((await requestJson(reader, sharedPath, { transport: "unix", username: "ro" })).response.status).toBe(200)
    expect((await requestJson(reader, sharedPath, { transport: "http" }, "POST", body)).response.status).toBe(401)
    expect(pagesDomainsOf(repository)).toBeUndefined()
  })

  test("rejects invalid targets, hostnames, and stale revisions", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })
    const tim = { transport: "unix", username: "tim" } as const
    for (const invalid of [
      { ...primary, pagesProject: "other.pages.dev" },
      { ...primary, hostname: "app.pages.dev" },
      { ...primary, hostname: "*.contentoren.de" },
      { ...primary, purpose: "other" },
      { hostname: primary.hostname },
    ]) {
      const result = await requestJson(handler, sharedPath, tim, "POST", { expectedRevision: revision, ...invalid })
      expect(result.response.status).toBe(400)
      expect(result.body).toMatchObject({ success: false, error: { code: "request.invalid" } })
    }
    const stale = await requestJson(handler, sharedPath, tim, "POST", { expectedRevision: "c".repeat(40), ...primary })
    expect(stale.response.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: "projects.revision-conflict" } })
    expect(pagesDomainsOf(repository)).toBeUndefined()
  })

  test("refuses hostnames served by a project or owned by another project's Pages domains", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const other = projectMigrate({
      schemaVersion: 2,
      owner: "shared",
      name: "other",
      services: [],
      pagesDomains: [wwwRedirect],
    })
    if (!other.success) throw new Error(other.errorMessage)
    repository.projects.push(other.data)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })
    const tim = { transport: "unix", username: "tim" } as const

    const caddyServed = await requestJson(handler, sharedPath, tim, "POST", {
      expectedRevision: revision,
      ...primary,
      hostname: "david.example",
    })
    const pagesOwned = await requestJson(handler, sharedPath, tim, "POST", {
      expectedRevision: revision,
      ...wwwRedirect,
    })
    expect(caddyServed.response.status).toBe(409)
    expect(pagesOwned.response.status).toBe(409)
    expect(pagesDomainsOf(repository)).toBeUndefined()

    const different = await requestJson(handler, `${sharedPath.replace("freewebkatalog", "other")}`, tim, "POST", {
      expectedRevision: revision,
      ...wwwRedirect,
      pagesProject: "changed",
    })
    expect(different.response.status).toBe(409)
  })

  test("reports unknown projects and domains as not found", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })
    const tim = { transport: "unix", username: "tim" } as const

    const missingDomain = await requestJson(handler, `${sharedPath}/${primary.hostname}`, tim, "DELETE", {
      expectedRevision: revision,
    })
    const missingProject = await requestJson(handler, "/api/v1/users/shared/projects/missing/pages-domains", tim)
    expect(missingDomain.response.status).toBe(404)
    expect(missingProject.response.status).toBe(404)
  })

  test("adoption queues only existing desired domains and reports an unavailable DNS queue", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository, [primary])
    const adopted: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
      projectPagesDomainAdopt: (project, hostname) => {
        adopted.push(`${project.owner}/${project.name}:${hostname}`)
        return createResult(undefined)
      },
    })
    const tim = { transport: "unix", username: "tim" } as const

    const queued = await requestJson(handler, `${sharedPath}/${primary.hostname}/adopt`, tim, "POST")
    expect(queued.response.status).toBe(200)
    expect(queued.body).toMatchObject({ success: true, data: { queued: true, domain: primary } })
    expect(adopted).toEqual(["shared/freewebkatalog:freewebkatalog.contentoren.de"])

    const unknown = await requestJson(handler, `${sharedPath}/${wwwRedirect.hostname}/adopt`, tim, "POST")
    expect(unknown.response.status).toBe(404)
    expect(adopted).toHaveLength(1)

    const disabled = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
      projectPagesDomainAdopt: () => createResultError("fakeAdopt", "queue stopped"),
    })
    const refused = await requestJson(disabled, `${sharedPath}/${primary.hostname}/adopt`, tim, "POST")
    expect(refused.response.status).toBe(409)
    expect(refused.body).toMatchObject({ error: { code: "projects.disabled" } })
  })

  test("only advertises the supported methods", async () => {
    const repository = repositoryCreate()
    sharedProjectAdd(repository)
    const handler = projectRegistryApiHandlerCreate({
      repository,
      caddyApplication: caddyApplicationCreate(),
      socketAccessResolve: memberAccess("shared-member"),
    })
    const tim = { transport: "unix", username: "tim" } as const

    expect((await requestJson(handler, sharedPath, tim, "DELETE")).response.headers.get("allow")).toBe("GET, POST")
    expect((await requestJson(handler, `${sharedPath}/${primary.hostname}`, tim)).response.headers.get("allow")).toBe(
      "DELETE",
    )
    expect(
      (await requestJson(handler, `${sharedPath}/${primary.hostname}/adopt`, tim)).response.headers.get("allow"),
    ).toBe("POST")
  })
})

describe("managed service routes", () => {
  const status = {
    owner: "leo",
    project: "archive",
    service: "web",
    unit: "archive-web.service",
    port: 4310,
    domains: ["archive.example"],
    autostart: true,
    activeState: "active",
    subState: "running",
    unitFileState: "enabled",
    mainPid: 42,
  }

  function servicesFake(calls: string[]): Pick<ManagedServices, "enabled" | "status" | "act" | "logs" | "aotRebuild"> {
    return {
      enabled: true,
      aotRebuild: async (actor, input) => {
        calls.push(`aot-rebuild ${actor.username} ${input.project ?? "-"} ${input.force}`)
        return createResult([{ project: "archive", service: "web", status: "skipped", detail: "up to date" }])
      },
      status: async (actor, target) => {
        calls.push(`status ${actor.username} ${target.project} ${target.service ?? "-"}`)
        return createResult([status])
      },
      act: async (actor, action, target) => {
        calls.push(`${action} ${actor.username} ${target.project} ${target.service ?? "-"}`)
        return createResult(status)
      },
      logs: async (actor, target, lines, follow) => {
        calls.push(`logs ${actor.username} ${target.project} ${lines} ${follow}`)
        return createResult({ stream: new Response("line\n").body!, cancel: () => {} })
      },
    }
  }

  test("socket callers reach status, actions, and plain-text logs with the service selector", async () => {
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      managedServices: servicesFake(calls),
    })
    const tim = { transport: "unix", username: "tim" } as const

    const listed = await requestJson(handler, "/api/v1/services/archive/status?service=web", tim)
    expect(listed.body).toEqual({ success: true, data: { services: [status] } })
    const restarted = await requestJson(handler, "/api/v1/services/archive/restart", tim, "POST", { service: "web" })
    expect(restarted.body).toEqual({ success: true, data: { service: status } })
    const logs = await handler(new Request("http://localhost/api/v1/services/archive/logs?lines=20&follow=1"), tim)
    expect(logs.headers.get("content-type")).toStartWith("text/plain")
    expect(await logs.text()).toBe("line\n")
    expect(calls).toEqual(["status tim archive web", "restart tim archive web", "logs tim archive 20 true"])
  })

  test("rejects browser transport, bad selectors, unbounded log requests, and wrong methods", async () => {
    const calls: string[] = []
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      managedServices: servicesFake(calls),
    })
    const tim = { transport: "unix", username: "tim" } as const
    const http = await requestJson(handler, "/api/v1/services/archive/status", {
      transport: "http",
      access: {
        actorResolve: async () => createResult({ subject: "s", username: "tim", role: "own" }),
        ownerRoleResolve: async () => createResult("own"),
      },
    } as ProjectRegistryDaemonRequestContext)
    expect(http.response.status).toBe(404)
    expect(
      (await requestJson(handler, "/api/v1/services/archive/stop", tim, "POST", { service: "../x" })).response.status,
    ).toBe(400)
    expect((await requestJson(handler, "/api/v1/services/archive/logs?lines=100000", tim)).response.status).toBe(400)
    expect((await requestJson(handler, "/api/v1/services/archive/stop", tim)).response.status).toBe(405)
    expect(calls).toEqual([])
  })

  test("answers services.disabled when the daemon has managed services off", async () => {
    const handler = projectRegistryApiHandlerCreate({
      repository: repositoryCreate(),
      caddyApplication: caddyApplicationCreate(),
      managedServices: { ...servicesFake([]), enabled: false },
    })
    const result = await requestJson(handler, "/api/v1/services/archive/status", { transport: "unix", username: "leo" })
    expect(result.response.status).toBe(409)
    expect(result.body).toMatchObject({ success: false, error: { code: "services.disabled" } })
  })
})
