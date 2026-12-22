import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { chmod as fsChmod, chown as fsChown, lstat as fsLstat, mkdtemp, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { createResult, createResultError, createResultErrorCode } from "#result"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { Role } from "../access/Role.js"
import type { ProjectAccessLogSource } from "../access-log/ProjectAccessLogSource.js"
import type { CaddyApplication } from "../caddy/CaddyApplication.js"
import { caddyApplicationCreate } from "../caddy/caddyApplicationCreate.js"
import type { DevLeaseRecord } from "../dev/devLeaseRecordSchema.js"
import { devLeaseTrackingCreate } from "../dev/devLeaseTrackingCreate.js"
import { devLeaseTrackingPath } from "../dev/devLeaseTrackingPath.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import { sessionCookieSerialize } from "../session/sessionCookieSerialize.js"
import { sessionStoreCreate } from "../session/sessionStoreCreate.js"
import { tokenReferenceStoreCreate } from "../session/tokenReferenceStoreCreate.js"
import type { ProjectRegistryDaemon } from "./ProjectRegistryDaemon.js"
import type { ProjectRegistryDaemonBrowserAuth } from "./ProjectRegistryDaemonBrowserAuth.js"
import type { ProjectRegistryDaemonConfig } from "./ProjectRegistryDaemonConfig.js"
import type { ProjectRegistryDaemonFileStat } from "./ProjectRegistryDaemonFileStat.js"
import type { ProjectRegistryDaemonFilesystem } from "./ProjectRegistryDaemonFilesystem.js"
import type { ProjectRegistryDaemonMappedUser } from "./ProjectRegistryDaemonMappedUser.js"
import type { ProjectRegistryDaemonServer } from "./ProjectRegistryDaemonServer.js"
import type { ProjectRegistryDaemonServerFactory } from "./ProjectRegistryDaemonServerFactory.js"
import type { ProjectRegistryDaemonServerIpFilesystem } from "./ProjectRegistryDaemonServerIpFilesystem.js"
import type { ProjectRegistryDaemonSignals } from "./ProjectRegistryDaemonSignals.js"
import { projectRegistryDaemonConfigFromEnv } from "./projectRegistryDaemonConfigFromEnv.js"
import { projectRegistryDaemonConfigValidate } from "./projectRegistryDaemonConfigValidate.js"
import { projectRegistryDaemonCreate } from "./projectRegistryDaemonCreate.js"
import { projectRegistryDaemonFilesystemDefault } from "./projectRegistryDaemonFilesystemDefault.js"
import { projectRegistryDaemonOpen } from "./projectRegistryDaemonOpen.js"

function config(overrides: Partial<ProjectRegistryDaemonConfig> = {}): ProjectRegistryDaemonConfig {
  const result = projectRegistryDaemonConfigValidate({
    repositoryPath: "/tmp/project-registry-test",
    serverIp: "127.0.0.1",
    ...overrides,
  })
  if (!result.success) throw new Error(result.errorMessage)
  return result.data
}

function repository(ready = true): ProjectRepository {
  const readiness = () =>
    Promise.resolve(
      createResult({ ready, clean: ready, revision: ready ? "revision" : "", reason: ready ? undefined : "dirty" }),
    )
  return {
    read: () => Promise.resolve(createResult({ projects: [], revision: "revision" })),
    get: async () => createResultError("test", "not found"),
    getUserDefaultDomain: async () => createResultError("test", "not implemented"),
    create: async () => createResultError("test", "not implemented"),
    edit: async () => createResultError("test", "not implemented"),
    delete: async () => createResultError("test", "not implemented"),
    transact: async () => createResultError("test", "not implemented"),
    migrate: async () => createResultError("test", "not implemented"),
    setUserDefaultDomain: async () => createResultError("test", "not implemented"),
    history: async () => createResult([]),
    ownerHistory: async () => createResult([]),
    readiness,
    recover: readiness,
  }
}

function caddyApplication(pending = false): CaddyApplication & { starts: number; stops: number } {
  const value = {
    starts: 0,
    stops: 0,
    start: async () => createResult({ revision: "revision", changed: true, applied: true, attempts: 1 }),
    startup: async () => {
      value.starts += 1
      return createResult({ revision: "revision", changed: true, applied: true, attempts: 1 })
    },
    regenerate: async () => createResult({ revision: "revision", changed: true, applied: true, attempts: 1 }),
    projectChange: async () => createResult({ revision: "revision", changed: false, applied: true, attempts: 0 }),
    status: () => ({ pending }),
    stop: async () => {
      value.stops += 1
    },
  }
  return value
}

function socketAccessCreate(username: string, role: Role, ownerRoles: Record<string, Role | undefined>): ProjectAccess {
  return {
    actorResolve: async () => createResult({ subject: `${username}-subject`, username, role }),
    ownerRoleResolve: async (owner) => createResult(ownerRoles[owner]),
  }
}

function randomBytes(value: number): () => ReturnType<typeof createResult<Uint8Array>> {
  return () => createResult(new Uint8Array(32).fill(value))
}

async function browserAuthCreate(
  input: string | readonly { username: string; role: Role }[],
): Promise<{ auth: ProjectRegistryDaemonBrowserAuth; cookie: string; cookies: Record<string, string> }> {
  const users = typeof input === "string" ? [{ username: input, role: "own" as const }] : input
  const tokenReferences = tokenReferenceStoreCreate({ randomBytes: randomBytes(1) })
  const tokenR = await tokenReferences.save({ accessToken: "browser-access-token", expiresAt: Date.now() + 60_000 })
  if (!tokenR.success) throw new Error(tokenR.errorMessage)
  let sessionRandomValue = 2
  const sessions = sessionStoreCreate({
    tokenReferences,
    randomBytes: () => createResult(new Uint8Array(32).fill(sessionRandomValue++)),
  })
  const cookies: Record<string, string> = {}
  for (const user of users) {
    const sessionR = await sessions.create({
      subject: `${user.username}-subject`,
      username: user.username,
      tokenReference: tokenR.data,
    })
    if (!sessionR.success) throw new Error(sessionR.errorMessage)
    const cookieR = sessionCookieSerialize(sessionR.data.id)
    if (!cookieR.success) throw new Error(cookieR.errorMessage)
    cookies[user.username] = cookieR.data.split(";", 1)[0]!
  }
  const firstUser = users[0]
  if (firstUser === undefined) throw new Error("browser users are required")
  return {
    auth: {
      sessions,
      tokenReferences,
      identityDirectory: {
        usersList: async () =>
          createResult(
            users.map((user) => ({
              subject: `${user.username}-subject`,
              preferredUsername: user.username,
            })),
          ),
        userRolesList: async (subject) => {
          const user = users.find((entry) => `${entry.username}-subject` === subject)
          return createResult(user === undefined ? [] : [user.role])
        },
        userPreferredUsernameResolve: async (subject) => {
          const user = users.find((entry) => `${entry.username}-subject` === subject)
          return user === undefined
            ? createResultError("browserAuthCreate", "user is unavailable")
            : createResult(user.username)
        },
      },
      posixUsers: { usernameExists: async (value) => createResult(users.some((user) => user.username === value)) },
    },
    cookie: cookies[firstUser.username]!,
    cookies,
  }
}

function filesystemCreate(): {
  filesystem: ProjectRegistryDaemonFilesystem
  entries: Map<string, ProjectRegistryDaemonFileStat>
  modes: Array<{ path: string; mode: number }>
  owners: Array<{ path: string; uid: number; gid: number }>
} {
  const entries = new Map<string, ProjectRegistryDaemonFileStat>([
    ["/", { type: "directory", mode: 0o755, uid: 0, gid: 0 }],
    ["/run", { type: "directory", mode: 0o755, uid: 0, gid: 0 }],
  ])
  const modes: Array<{ path: string; mode: number }> = []
  const owners: Array<{ path: string; uid: number; gid: number }> = []
  const filesystem: ProjectRegistryDaemonFilesystem = {
    async lstat(path) {
      return entries.get(path)
    },
    async realpath(path) {
      return path
    },
    async mkdir(path, mode) {
      entries.set(path, { type: "directory", mode, uid: 0, gid: 0 })
    },
    async readdir(path) {
      const prefix = `${path}/`
      return [...entries.keys()]
        .filter((entry) => entry.startsWith(prefix) && !entry.slice(prefix.length).includes("/"))
        .map((entry) => entry.slice(prefix.length))
    },
    async chmod(path, mode) {
      const entry = entries.get(path)
      if (entry === undefined) throw new Error("missing path")
      entry.mode = mode
      modes.push({ path, mode })
    },
    async chown(path, uid, gid) {
      const entry = entries.get(path)
      if (entry === undefined) throw new Error("missing path")
      entry.uid = uid
      entry.gid = gid
      owners.push({ path, uid, gid })
    },
    async unlink(path) {
      entries.delete(path)
    },
  }
  return { filesystem, entries, modes, owners }
}

function serverFactoryCreate(entries: Map<string, ProjectRegistryDaemonFileStat>): {
  factory: ProjectRegistryDaemonServerFactory
  contexts: string[]
  requests: Array<{ context: string; fetch: (request: Request) => Response | Promise<Response> }>
  stops(): number
} {
  const contexts: string[] = []
  const requests: Array<{ context: string; fetch: (request: Request) => Response | Promise<Response> }> = []
  let stops = 0
  const factory: ProjectRegistryDaemonServerFactory = (options) => {
    const context = options.unix !== undefined ? options.unix : "http"
    if (options.unix !== undefined) {
      entries.set(options.unix, { type: "socket", mode: 0o777, uid: 0, gid: 0 })
      contexts.push("unix")
    } else {
      contexts.push("http")
    }
    requests.push({ context, fetch: options.fetch })
    const server: ProjectRegistryDaemonServer = {
      stop: () => {
        stops += 1
      },
    }
    return server
  }
  return { factory, contexts, requests, stops: () => stops }
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolvePromise!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve
  })
  return { promise, resolve: resolvePromise }
}

function signalsCreate(): {
  signals: ProjectRegistryDaemonSignals
  listeners: Record<"SIGINT" | "SIGTERM", Array<() => void>>
} {
  const listeners = { SIGINT: [], SIGTERM: [] } as Record<"SIGINT" | "SIGTERM", Array<() => void>>
  return {
    listeners,
    signals: {
      on(signal, listener) {
        listeners[signal].push(listener)
        return () => {
          const index = listeners[signal].indexOf(listener)
          if (index >= 0) listeners[signal].splice(index, 1)
        }
      },
    },
  }
}

describe("projectRegistryDaemonConfigValidate", () => {
  test("requires an absolute repository and a loopback web listener", () => {
    expect(projectRegistryDaemonConfigValidate({ repositoryPath: "relative" }).success).toBe(false)
    expect(
      projectRegistryDaemonConfigValidate({
        repositoryPath: "/tmp/repository",
        webListener: { hostname: "0.0.0.0", port: 8080 },
      }).success,
    ).toBe(false)
  })

  test("rejects reversed ports and admin credentials", () => {
    expect(
      projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", portRange: { from: 4000, to: 3000 } })
        .success,
    ).toBe(false)
    expect(
      projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyAdminUrl: "http://u:p@localhost" })
        .success,
    ).toBe(false)
  })

  test("accepts loopback Caddy admin URLs with supported schemes and ports", () => {
    for (const caddyAdminUrl of ["http://localhost:2019", "https://127.0.0.1:9443", "https://[::1]:8443"]) {
      const result = projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyAdminUrl })
      expect(result.success).toBe(true)
      if (result.success) expect(result.data.caddyAdminUrl).toBe(caddyAdminUrl)
    }
  })

  test("accepts named root Caddy identities while retaining paired identity validation", () => {
    const rootR = projectRegistryDaemonConfigValidate({
      repositoryPath: "/tmp/repository",
      caddyUser: "root",
      caddyGroup: "root",
    })
    expect(rootR).toMatchObject({ success: true, data: { caddyUser: "root", caddyGroup: "root" } })

    for (const caddyUser of ["0", "root", "root;invalid", " root", "root "]) {
      expect(projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyUser }).success).toBe(false)
    }
    for (const caddyGroup of ["0", "root", "root;invalid", " root", "root "]) {
      expect(projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyGroup }).success).toBe(false)
    }
    expect(projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyUser: "root" }).success).toBe(
      false,
    )
    expect(projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyGroup: "root" }).success).toBe(
      false,
    )
    expect(
      projectRegistryDaemonConfigValidate({
        repositoryPath: "/tmp/repository",
        caddyUser: "caddy",
        caddyGroup: "caddy",
      }).success,
    ).toBe(true)
  })

  test("rejects remote Caddy admin hosts and credentials", () => {
    for (const caddyAdminUrl of [
      "http://192.0.2.1:2019",
      "https://example.com:9443",
      "http://127.0.0.2:2019",
      "http://localhost.evil.example:2019",
      "http://user:password@localhost:2019",
    ]) {
      expect(projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", caddyAdminUrl }).success).toBe(
        false,
      )
    }
  })

  test("returns errors for malformed config and accessor inputs", () => {
    const throwingConfig = new Proxy(
      {},
      {
        get: () => {
          throw new Error("config accessor failed")
        },
      },
    )
    expect(() => projectRegistryDaemonConfigValidate(throwingConfig)).not.toThrow()
    expect(projectRegistryDaemonConfigValidate(throwingConfig).success).toBe(false)
    expect(
      projectRegistryDaemonConfigValidate({ repositoryPath: "/tmp/repository", mappedUsers: ["alice", "alice"] })
        .success,
    ).toBe(false)
  })

  test("rejects malformed environment values without throwing", () => {
    expect(() => projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: 12 } as never)).not.toThrow()
    expect(projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: 12 } as never).success).toBe(false)
    const throwingEnvironment = new Proxy(
      {},
      {
        get: () => {
          throw new Error("environment accessor failed")
        },
      },
    )
    expect(() => projectRegistryDaemonConfigFromEnv(throwingEnvironment)).not.toThrow()
    expect(projectRegistryDaemonConfigFromEnv(throwingEnvironment).success).toBe(false)
  })

  test("defaults and maps generated-config initialization explicitly", () => {
    const defaultsR = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository" })
    expect(defaultsR.success).toBe(true)
    if (!defaultsR.success) return
    expect(defaultsR.data.initializeFromGeneratedConfig).toBe(false)

    const enabledR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG: "true",
    })
    expect(enabledR.success).toBe(true)
    if (!enabledR.success) return
    expect(enabledR.data.initializeFromGeneratedConfig).toBe(true)

    const disabledR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG: "off",
    })
    expect(disabledR.success).toBe(true)
    if (!disabledR.success) return
    expect(disabledR.data.initializeFromGeneratedConfig).toBe(false)

    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG: "sometimes",
      }).success,
    ).toBe(false)
  })

  test("defaults to root mode and requires user-mode identity and absolute runtime paths", () => {
    const rootR = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository" })
    expect(rootR).toMatchObject({ success: true, data: { mode: "root", socketDirectory: "/run/project-registry" } })
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_MODE: "unexpected",
      }).success,
    ).toBe(false)
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_MODE: "user",
        USER: "  ",
        XDG_RUNTIME_DIR: "/run/user/1000",
      }).success,
    ).toBe(false)
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_MODE: "user",
        USER: "david",
        XDG_RUNTIME_DIR: "run/user/1000",
      }).success,
    ).toBe(false)
    const userR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_MODE: "user",
      USER: "  david  ",
      XDG_RUNTIME_DIR: "/run/user/1000",
    })
    expect(userR).toMatchObject({
      success: true,
      data: { mode: "user", mappedUsers: ["david"], socketDirectory: "/run/user/1000/project-registry" },
    })
  })

  test("selects a writable XDG docs path in user mode and preserves the root default", () => {
    const user = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_MODE: "user",
      USER: "david",
      HOME: "/home/david",
      XDG_RUNTIME_DIR: "/run/user/1000",
    })
    expect(user).toMatchObject({
      success: true,
      data: { docsPublicationDirectory: "/home/david/.local/share/project-registry/docs" },
    })
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_DOCS_DIRECTORY: "/srv/david/docs",
      }),
    ).toMatchObject({ success: true, data: { docsPublicationDirectory: "/srv/david/docs" } })
    expect(projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository" })).toMatchObject({
      success: true,
      data: { docsPublicationDirectory: "/var/lib/project-registry-docs" },
    })
  })

  test("user mode defaults Cloudflare credentials to the user config directory and preserves explicit paths", () => {
    const environment = {
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_MODE: "user",
      USER: "david",
      HOME: "/home/david",
      XDG_RUNTIME_DIR: "/run/user/1000",
    }
    expect(projectRegistryDaemonConfigFromEnv(environment)).toMatchObject({
      success: true,
      data: { cloudflareDns: { credentialsDirectory: "/home/david/.config/project-registry/cloudflare" } },
    })
    expect(projectRegistryDaemonConfigFromEnv({ ...environment, XDG_CONFIG_HOME: "/home/david/config" })).toMatchObject(
      {
        success: true,
        data: { cloudflareDns: { credentialsDirectory: "/home/david/config/project-registry/cloudflare" } },
      },
    )
    expect(
      projectRegistryDaemonConfigFromEnv({
        ...environment,
        PROJECT_REGISTRY_CLOUDFLARE_CREDENTIALS_DIR: "/home/david/credentials",
      }),
    ).toMatchObject({
      success: true,
      data: { cloudflareDns: { credentialsDirectory: "/home/david/credentials" } },
    })
    expect(projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository" })).toMatchObject({
      success: true,
      data: { cloudflareDns: { credentialsDirectory: "/etc/project-registry/cloudflare" } },
    })
  })

  test("user mode does not invoke root privilege checks or root Caddy impersonation", async () => {
    const caddy = caddyApplication()
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const runtimeUid = process.getuid?.() ?? 0
    fakeFilesystem.entries.set("/run/user", { type: "directory", mode: 0o755, uid: 0, gid: 0 })
    fakeFilesystem.entries.set("/run/user/1000", { type: "directory", mode: 0o700, uid: runtimeUid, gid: runtimeUid })
    fakeFilesystem.entries.set("/run/user/1000/project-registry", {
      type: "directory",
      mode: 0o700,
      uid: runtimeUid,
      gid: runtimeUid,
    })
    const daemonR = await projectRegistryDaemonOpen({
      config: config({ mode: "user", mappedUsers: [], socketDirectory: "/run/user/1000/project-registry" }),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => {
          throw new Error("must not check for root")
        },
        userResolve: async () => createResultError("test", "unused"),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)
    expect(fakeFilesystem.entries.get("/run/user/1000/project-registry")).toMatchObject({
      uid: runtimeUid,
      mode: 0o700,
    })
    await daemonR.data.shutdown()
  })

  test("parses and normalizes default user domains", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_DEFAULT_USER_DOMAINS: '{"leo":" Leonardomora.DE. "}',
    })

    expect(result).toMatchObject({ success: true, data: { defaultUserDomains: { leo: "leonardomora.de" } } })
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_DEFAULT_USER_DOMAINS: '{"leo":"not a domain"}',
      }).success,
    ).toBe(false)
  })

  test("optionally configures a strict Caddy access-log root", () => {
    const disabledR = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository" })
    expect(disabledR.success).toBe(true)
    if (!disabledR.success) return
    expect(disabledR.data.caddyAccessLogRoot).toBeUndefined()

    const blankR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT: "   ",
    })
    expect(blankR.success).toBe(true)
    if (!blankR.success) return
    expect(blankR.data.caddyAccessLogRoot).toBeUndefined()

    const enabledR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT: "/var/lib/project-registry/logs",
      CADDY_USER: "caddy",
      CADDY_GROUP: "caddy",
    })
    expect(enabledR.success).toBe(true)
    if (!enabledR.success) return
    expect(enabledR.data.caddyAccessLogRoot).toBe("/var/lib/project-registry/logs")
    expect(enabledR.data.caddyUser).toBe("caddy")
    expect(enabledR.data.caddyGroup).toBe("caddy")

    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        CADDY_USER: "caddy",
      }).success,
    ).toBe(false)

    for (const root of [
      "relative",
      "/",
      "/tmp/repository",
      "/tmp/repository/logs",
      "/var/logs/../other",
      "/var/logs/./access",
      "/var/logs/",
      "/var/logs\\access",
      "/var/\0logs",
    ]) {
      expect(
        projectRegistryDaemonConfigFromEnv({
          PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
          PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT: root,
        }).success,
      ).toBe(false)
    }
  })

  test("rejects an unsafe access-log root during startup validation", async () => {
    for (const root of ["/", "/tmp/repository", "/tmp/repository/logs"]) {
      const daemonR = await projectRegistryDaemonOpen({
        config: { repositoryPath: "/tmp/repository", caddyAccessLogRoot: root },
        requireRoot: false,
      })
      expect(daemonR.success).toBe(false)
    }
  })

  test("constructs and validates the Zitadel runtime and session environment", () => {
    const oidcOnlyR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      PROJECT_REGISTRY_OIDC_ISSUER: "https://auth.example",
      PROJECT_REGISTRY_OIDC_CLIENT_ID: "client-id",
      PROJECT_REGISTRY_OIDC_CLIENT_SECRET: "client-secret",
      PROJECT_REGISTRY_OIDC_COOKIE_SECRET: "0".repeat(32),
    })
    expect(oidcOnlyR.success).toBe(true)
    if (oidcOnlyR.success) expect(oidcOnlyR.data.zitadel).toBeUndefined()

    const parsedR = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
      ZITADEL_ISSUER: "https://auth.example",
      ZITADEL_ORG_ID: "org-1",
      ZITADEL_PROJECT_ID: "project-1",
      ZITADEL_MANAGEMENT_TOKEN: "service-token",
      PROJECT_REGISTRY_SESSION_MAX_AGE_SECONDS: "7200",
      PROJECT_REGISTRY_SESSION_MAX_ENTRIES: "5000",
    })
    expect(parsedR.success).toBe(true)
    if (!parsedR.success) return
    expect(parsedR.data.zitadel).toEqual({
      issuer: "https://auth.example",
      orgId: "org-1",
      projectId: "project-1",
      serviceToken: "service-token",
    })
    expect(parsedR.data.session).toEqual({ maxAgeSeconds: 7200, maxEntries: 5000 })
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        ZITADEL_ISSUER: "https://auth.example",
        ZITADEL_ORG_ID: "org-1",
        ZITADEL_PROJECT_ID: "project-1",
      }).success,
    ).toBe(false)
    expect(
      projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repository",
        PROJECT_REGISTRY_SESSION_MAX_ENTRIES: "0",
      }).success,
    ).toBe(false)
  })
})

describe("projectRegistryDaemonCreate", () => {
  test("loads cached server IP without delaying startup and refreshes it in the background", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const cachePath = "/tmp/project-registry-server-ip"
    const cacheFiles = new Map([[cachePath, "198.51.100.10\n"]])
    const serverIpFilesystem: ProjectRegistryDaemonServerIpFilesystem = {
      async readFile(path) {
        const value = cacheFiles.get(path)
        if (value === undefined) throw Object.assign(new Error("missing cache"), { code: "ENOENT" })
        return value
      },
      async mkdir() {},
      async writeFile(path, value) {
        cacheFiles.set(path, value)
      },
      async rename(source, destination) {
        const value = cacheFiles.get(source)
        if (value === undefined) throw new Error("missing temporary cache")
        cacheFiles.delete(source)
        cacheFiles.set(destination, value)
      },
      async unlink(path) {
        cacheFiles.delete(path)
      },
    }
    const fetchStarted = deferred<void>()
    const discovery = deferred<Response>()
    const daemonR = projectRegistryDaemonCreate({
      config: config({
        serverIp: undefined,
        serverIpCachePath: cachePath,
        serverIpDiscoveryTimeoutMs: 1000,
      }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      serverIpFilesystem,
      serverIpFetch: async () => {
        fetchStarted.resolve()
        return discovery.promise
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    const startR = await daemonR.data.start()
    expect(startR.success).toBe(true)
    await fetchStarted.promise
    expect(daemonR.data.serverIpCurrent()).toBe("198.51.100.10")

    discovery.resolve(new Response("203.0.113.10\n"))
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
    expect(daemonR.data.serverIpCurrent()).toBe("203.0.113.10")
    expect(cacheFiles.get(cachePath)).toBe("203.0.113.10\n")
    await daemonR.data.shutdown()
  })

  test("starts live but not ready after failed generated-config validation and retries", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const intervals: Array<{ callback: () => void; delayMs: number }> = []
    let validations = 0
    let loads = 0
    const daemonR = await projectRegistryDaemonOpen({
      config: config({ initializeFromGeneratedConfig: true, mappedUsers: ["leo"] }),
      repository: repository(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult({ username: "leo", uid: 1001, gid: 1002 }),
      },
      timer: {
        wait: async () => undefined,
        setInterval: (callback, delayMs) => {
          intervals.push({ callback, delayMs })
          return callback
        },
        clearInterval: () => undefined,
      },
      caddyProcessRunner: async () => {
        validations += 1
        return createResult({ exitCode: validations <= 3 ? 1 : 0, stdout: "", stderr: "" })
      },
      caddyFetch: async (_url, init) => {
        // The route-drop guard reads GET /config/ before a periodic first load; only POST /load counts.
        if (init.method === "GET") return Response.json(null)
        loads += 1
        return new Response("", { status: 200 })
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(true)
    expect(validations).toBe(3)
    expect(loads).toBe(0)

    const initialReadinessR = await daemonR.data.readiness()
    expect(initialReadinessR.success).toBe(true)
    if (!initialReadinessR.success) return
    expect(initialReadinessR.data).toMatchObject({ ready: false, caddyReady: false })

    const unix = fakeServers.requests.find((entry) => entry.context.endsWith("/leo.sock"))
    expect(unix).toBeDefined()
    if (unix === undefined) return
    const statusResponse = await unix.fetch(new Request("http://localhost/api/v1/caddy/status"))
    expect(statusResponse.status).toBe(200)
    const statusBody = (await statusResponse.json()) as { data?: { appliedRevision?: string } }
    expect(statusBody).toMatchObject({
      success: true,
      data: {
        desiredRevision: "revision",
        pendingRevision: "revision",
        pending: true,
      },
    })
    expect(statusBody.data?.appliedRevision).toBeUndefined()

    intervals.find((entry) => entry.delayMs === 60_000)?.callback()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(validations).toBe(4)
    expect(loads).toBe(1)
    const recoveredReadinessR = await daemonR.data.readiness()
    expect(recoveredReadinessR.success).toBe(true)
    if (recoveredReadinessR.success) expect(recoveredReadinessR.data.ready).toBe(true)
    await daemonR.data.shutdown()
  })

  test("starts shared HTTP and per-user Unix listeners with private ownership", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const caddy = caddyApplication()
    const users: ProjectRegistryDaemonMappedUser[] = [
      { username: "alice", uid: 1001, gid: 1002 },
      { username: "bob", uid: 1003, gid: 1004 },
    ]
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice", "bob"], socketDirectory: "/run/project-registry" }),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async (username) =>
          createResult(users.find((user) => user.username === username) as ProjectRegistryDaemonMappedUser),
      },
      requireRoot: true,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    const startR = await daemonR.data.start()
    expect(startR.success).toBe(true)
    expect(fakeServers.contexts).toEqual(["http", "unix", "unix"])
    expect(fakeFilesystem.entries.get("/run/project-registry")).toEqual({
      type: "directory",
      mode: 0o755,
      uid: 0,
      gid: 0,
    })
    for (const user of users) {
      const socket = fakeFilesystem.entries.get(`/run/project-registry/${user.username}.sock`)
      expect(socket).toEqual({ type: "socket", mode: 0o600, uid: user.uid, gid: user.gid })
      if (socket === undefined) continue
      expect(socket.mode & 0o077).toBe(0)
    }
    const readinessR = await daemonR.data.readiness()
    expect(readinessR.success && readinessR.data.ready).toBe(true)
    await daemonR.data.shutdown()
    expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
    expect(caddy.stops).toBe(1)
    await daemonR.data.shutdown()
    expect(caddy.stops).toBe(1)
  })

  test("wires health and the owner API to production HTTP and Unix listeners", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const apiRevision = "a".repeat(40)
    const apiRepository = repository()
    apiRepository.read = async () => createResult({ projects: [], revision: apiRevision })
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["leo"], socketDirectory: "/run/project-registry" }),
      repository: apiRepository,
      caddyApplication: caddyApplication(),
      socketAccessResolve: async (username) => createResult(socketAccessCreate(username, "own", { leo: "own" })),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult({ username: "leo", uid: 1001, gid: 1002 }),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const http = fakeServers.requests.find((entry) => entry.context === "http")
    const unix = fakeServers.requests.find((entry) => entry.context.endsWith("/leo.sock"))
    expect(http).toBeDefined()
    expect(unix).toBeDefined()
    if (http === undefined || unix === undefined) return

    const health = await http.fetch(new Request("http://localhost/health/live"))
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ live: true, state: "running" })

    const denied = await http.fetch(new Request("http://localhost/api/v1/users/leo/projects"))
    expect(denied.status).toBe(401)
    expect(await denied.json()).toMatchObject({
      success: false,
      error: {
        code: "api.unauthenticated",
        hint: "Sign in again, then retry. If the problem persists, contact an administrator.",
      },
    })

    const listed = await unix.fetch(new Request("http://localhost/api/v1/users/leo/projects"))
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ success: true, data: { projects: [], revision: apiRevision } })

    await daemonR.data.shutdown()
  })

  test("root mode still requires the existing identity resolver for private sockets", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = await projectRegistryDaemonOpen({
      config: config({ mappedUsers: ["david"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult({ username: "david", uid: 1000, gid: 1000 }),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      expect((await daemonR.data.start()).success).toBe(true)
      const unix = fakeServers.requests.find((entry) => entry.context.endsWith("/david.sock"))
      expect(unix).toBeDefined()
      if (unix === undefined) return
      const response = await unix.fetch(new Request("http://localhost/api/v1/users/david/projects"))
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ success: false, error: { code: "api.unauthenticated" } })
    } finally {
      await daemonR.data.shutdown()
    }
  })

  test("owns the history worker lifecycle, shares its logger, and exposes failures through status", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const apiRepository = repository()
    const historyPush = {
      enabled: true,
      pending: true,
      inFlight: false,
      lastAttemptAt: 100,
      lastSuccessAt: null,
      lastPushedRevision: null,
      lastError: { message: "upstream unavailable", at: 100 },
      consecutiveFailures: 2,
      aheadCount: 3,
    }
    const lifecycle: string[] = []
    const logger = (_message: string) => undefined
    apiRepository.historyPush = {
      start: (writeLog) => {
        expect(writeLog).toBe(logger)
        lifecycle.push("start")
      },
      stop: () => {
        lifecycle.push("stop")
      },
      schedule: () => undefined,
      status: () => historyPush,
    }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["leo"], socketDirectory: "/run/project-registry" }),
      repository: apiRepository,
      caddyApplication: caddyApplication(),
      serverIpLogger: logger,
      socketAccessResolve: async (username) => createResult(socketAccessCreate(username, "own", { leo: "own" })),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: { isRoot: () => true, userResolve: async () => createResult({ username: "leo", uid: 1001, gid: 1002 }) },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      expect((await daemonR.data.start()).success).toBe(true)
      const unix = fakeServers.requests.find((entry) => entry.context.endsWith("/leo.sock"))
      expect(unix).toBeDefined()
      if (unix === undefined) return
      const response = await unix.fetch(new Request("http://localhost/api/v1/caddy/status"))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ success: true, data: { historyPush } })
    } finally {
      await daemonR.data.shutdown()
    }
    expect(lifecycle).toEqual(["start", "stop"])
  })

  test("resolves current Unix roles for cross-owner access without trusting request headers", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const users: ProjectRegistryDaemonMappedUser[] = [
      { username: "alice", uid: 1001, gid: 1002 },
      { username: "bob", uid: 1003, gid: 1004 },
      { username: "root", uid: 1005, gid: 1006 },
    ]
    const projects = [
      { ...caddyConfigGenerateFixtures.proxy, owner: "alice", name: "alice-app" },
      { ...caddyConfigGenerateFixtures.proxy, owner: "bob", name: "other" },
      { ...caddyConfigGenerateFixtures.proxy, owner: "root", name: "root-app" },
    ]
    const apiRepository = repository()
    apiRepository.get = async (key) => {
      const project = projects.find((item) => item.owner === key.owner && item.name === key.name)
      return project === undefined
        ? createResultErrorCode("projectRepositoryGet", "project not found", "projects.not-found")
        : createResult({ project, revision: "a".repeat(40) })
    }
    const ownerRoles: Record<string, Role | undefined> = { alice: "own", bob: "own", root: "superadmin" }
    const resolvedUsers: string[] = []
    const source: ProjectAccessLogSource = {
      read: async () => createResult({ records: [], partial: false, malformedLines: 0 }),
    }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: users.map((user) => user.username), socketDirectory: "/run/project-registry" }),
      repository: apiRepository,
      caddyApplication: caddyApplication(),
      projectAccessLogSource: source,
      socketAccessResolve: async (username) => {
        resolvedUsers.push(username)
        const role = username === "alice" ? "admin" : username === "root" ? "superadmin" : "own"
        return createResult(socketAccessCreate(username, role, ownerRoles))
      },
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async (username) =>
          createResult(users.find((user) => user.username === username) as ProjectRegistryDaemonMappedUser),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const alice = fakeServers.requests.find((entry) => entry.context.endsWith("/alice.sock"))
    const bob = fakeServers.requests.find((entry) => entry.context.endsWith("/bob.sock"))
    const root = fakeServers.requests.find((entry) => entry.context.endsWith("/root.sock"))
    expect(alice).toBeDefined()
    expect(bob).toBeDefined()
    expect(root).toBeDefined()
    if (alice === undefined || bob === undefined || root === undefined) return

    const admin = await alice.fetch(
      new Request("http://localhost/api/v1/users/bob/projects/other/access-logs", {
        headers: { "x-user": "root" },
      }),
    )
    expect(admin.status).toBe(200)

    const adminDenied = await alice.fetch(
      new Request("http://localhost/api/v1/users/root/projects/root-app/access-logs"),
    )
    expect(adminDenied.status).toBe(404)

    const ownDenied = await bob.fetch(new Request("http://localhost/api/v1/users/alice/projects/alice-app/access-logs"))
    expect(ownDenied.status).toBe(404)

    const superadmin = await root.fetch(new Request("http://localhost/api/v1/users/bob/projects/other/access-logs"))
    expect(superadmin.status).toBe(200)
    expect(resolvedUsers).toEqual(["alice", "alice", "bob", "root"])

    await daemonR.data.shutdown()
  })

  test("applies the browser project access role matrix at the live HTTP boundary", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const browser = await browserAuthCreate([
      { username: "leo", role: "own" },
      { username: "alice", role: "admin" },
      { username: "bob", role: "own" },
      { username: "root", role: "superadmin" },
    ])
    const projects = [
      { ...caddyConfigGenerateFixtures.proxy, owner: "leo", name: "leo-app" },
      { ...caddyConfigGenerateFixtures.proxy, owner: "bob", name: "bob-app" },
      { ...caddyConfigGenerateFixtures.proxy, owner: "root", name: "root-app" },
      { ...caddyConfigGenerateFixtures.proxy, owner: "ghost", name: "ghost-app" },
    ]
    const sourceProjects: string[] = []
    const source: ProjectAccessLogSource = {
      read: async (key) => {
        sourceProjects.push(`${key.owner}/${key.name}`)
        return createResult({ records: [], partial: false, malformedLines: 0 })
      },
    }
    const apiRepository = repository()
    apiRepository.get = async (key) => {
      const project = projects.find((item) => item.owner === key.owner && item.name === key.name)
      return project === undefined
        ? createResultErrorCode("projectRepositoryGet", "project not found", "projects.not-found")
        : createResult({ project, revision: "a".repeat(40) })
    }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["leo"], socketDirectory: "/run/project-registry" }),
      repository: apiRepository,
      caddyApplication: caddyApplication(),
      projectAccessLogSource: source,
      browserAuth: browser.auth,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult({ username: "leo", uid: 1001, gid: 1002 }),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const http = fakeServers.requests.find((entry) => entry.context === "http")
    expect(http).toBeDefined()
    if (http === undefined) return

    const forged = await http.fetch(
      new Request("http://localhost/api/v1/users/leo/projects/leo-app/access-logs", {
        headers: { "x-user": "leo" },
      }),
    )
    expect(forged.status).toBe(401)

    const ownProject = await http.fetch(
      new Request("http://localhost/api/v1/users/leo/projects/leo-app/access-logs", {
        headers: { cookie: browser.cookies.leo! },
      }),
    )
    const ownProjectBody = await ownProject.json()
    expect(ownProject.status).toBe(200)
    expect(ownProjectBody).toMatchObject({ success: true, data: { records: [] } })

    const adminAllowed = await http.fetch(
      new Request("http://localhost/api/v1/users/bob/projects/bob-app/access-logs", {
        headers: { cookie: browser.cookies.alice! },
      }),
    )
    expect(adminAllowed.status).toBe(200)

    const adminDenied = await http.fetch(
      new Request("http://localhost/api/v1/users/root/projects/root-app/access-logs", {
        headers: { cookie: browser.cookies.alice! },
      }),
    )
    expect(adminDenied.status).toBe(404)
    const adminDeniedBody = await adminDenied.json()
    expect(adminDeniedBody).toMatchObject({
      success: false,
      error: { code: "access-log.not-found", status: 404 },
    })

    const superadmin = await http.fetch(
      new Request("http://localhost/api/v1/users/root/projects/root-app/access-logs", {
        headers: { cookie: browser.cookies.root! },
      }),
    )
    expect(superadmin.status).toBe(200)

    const unresolvedOwner = await http.fetch(
      new Request("http://localhost/api/v1/users/ghost/projects/ghost-app/access-logs", {
        headers: { cookie: browser.cookies.alice! },
      }),
    )
    expect(unresolvedOwner.status).toBe(404)

    const missingProject = await http.fetch(
      new Request("http://localhost/api/v1/users/leo/projects/missing/access-logs", {
        headers: { cookie: browser.cookies.alice! },
      }),
    )
    expect(missingProject.status).toBe(404)
    expect(await missingProject.json()).toEqual(adminDeniedBody)
    expect(sourceProjects).toEqual(["leo/leo-app", "bob/bob-app", "root/root-app"])

    await daemonR.data.shutdown()
  })

  test("binds Cloudflare token updates to daemon sockets and authenticated browser sessions", async () => {
    const credentialsDirectory = await mkdtemp("/tmp/project-registry-daemon-cloudflare-")
    const users: ProjectRegistryDaemonMappedUser[] = [
      { username: "alice", uid: 1001, gid: 1002 },
      { username: "bob", uid: 1003, gid: 1004 },
      { username: "admin", uid: 1005, gid: 1006 },
    ]
    const browser = await browserAuthCreate([
      { username: "alice", role: "own" },
      { username: "bob", role: "own" },
      { username: "admin", role: "admin" },
      { username: "root", role: "superadmin" },
    ])
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const ownerRoles: Record<string, Role | undefined> = {
      alice: "own",
      bob: "own",
      admin: "admin",
      root: "superadmin",
    }
    const resolvedUsers: string[] = []
    let daemon: ProjectRegistryDaemon | undefined

    try {
      const daemonR = projectRegistryDaemonCreate({
        config: config({
          mappedUsers: users.map((user) => user.username),
          socketDirectory: "/run/project-registry",
          cloudflareDns: { enabled: false, credentialsDirectory },
        }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        browserAuth: browser.auth,
        socketAccessResolve: async (username) => {
          resolvedUsers.push(username)
          const role = username === "admin" ? "admin" : "own"
          return createResult(socketAccessCreate(username, role, ownerRoles))
        },
        filesystem: fakeFilesystem.filesystem,
        serverFactory: fakeServers.factory,
        posix: {
          isRoot: () => true,
          userResolve: async (username) => {
            const user = users.find((entry) => entry.username === username)
            return user === undefined ? createResultError("test", "user is missing") : createResult(user)
          },
        },
        requireRoot: false,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      daemon = daemonR.data
      expect((await daemon.start()).success).toBe(true)

      const aliceSocket = fakeServers.requests.find((entry) => entry.context.endsWith("/alice.sock"))
      const bobSocket = fakeServers.requests.find((entry) => entry.context.endsWith("/bob.sock"))
      const adminSocket = fakeServers.requests.find((entry) => entry.context.endsWith("/admin.sock"))
      const http = fakeServers.requests.find((entry) => entry.context === "http")
      expect(aliceSocket).toBeDefined()
      expect(bobSocket).toBeDefined()
      expect(adminSocket).toBeDefined()
      expect(http).toBeDefined()
      if (aliceSocket === undefined || bobSocket === undefined || adminSocket === undefined || http === undefined)
        return

      const ownSocket = await aliceSocket.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "socket-owner-token" }),
        }),
      )
      expect(ownSocket.status).toBe(200)
      expect(await ownSocket.json()).toEqual({ success: true, data: { updated: true } })
      expect(readFileSync(`${credentialsDirectory}/alice.env`, "utf8")).toBe(
        "CLOUDFLARE_API_TOKEN=socket-owner-token\n",
      )

      const socketCrossOwner = await bobSocket.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "bob-cross-owner-token" }),
        }),
      )
      expect(socketCrossOwner.status).toBe(403)
      expect(JSON.stringify(await socketCrossOwner.json())).not.toContain("bob-cross-owner-token")

      const adminCrossOwner = await adminSocket.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "admin-shared-token" }),
        }),
      )
      expect(adminCrossOwner.status).toBe(403)
      expect(JSON.stringify(await adminCrossOwner.json())).not.toContain("admin-shared-token")
      expect(readFileSync(`${credentialsDirectory}/alice.env`, "utf8")).toBe(
        "CLOUDFLARE_API_TOKEN=socket-owner-token\n",
      )

      const ownWeb = await http.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: { "content-type": "application/json", cookie: browser.cookies.alice! },
          body: JSON.stringify({ token: "web-owner-token" }),
        }),
      )
      expect(ownWeb.status).toBe(200)
      expect(await ownWeb.json()).toEqual({ success: true, data: { updated: true } })
      expect(readFileSync(`${credentialsDirectory}/alice.env`, "utf8")).toBe("CLOUDFLARE_API_TOKEN=web-owner-token\n")

      for (const [username, token] of [
        ["admin", "admin-web-token"],
        ["root", "superadmin-web-token"],
      ] as const) {
        const crossOwner = await http.fetch(
          new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
            method: "PUT",
            headers: { "content-type": "application/json", cookie: browser.cookies[username]! },
            body: JSON.stringify({ token }),
          }),
        )
        expect(crossOwner.status).toBe(403)
        expect(JSON.stringify(await crossOwner.json())).not.toContain(token)
      }

      const missingActor = await http.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "missing-actor-token" }),
        }),
      )
      expect(missingActor.status).toBe(401)

      const invalidSession = await http.fetch(
        new Request("http://localhost/api/v1/users/alice/cloudflare-token", {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            cookie: `__Host-project-registry-session=${"a".repeat(32)}`,
          },
          body: JSON.stringify({ token: "invalid-session-token" }),
        }),
      )
      expect(invalidSession.status).toBe(401)
      expect(readFileSync(`${credentialsDirectory}/alice.env`, "utf8")).toBe("CLOUDFLARE_API_TOKEN=web-owner-token\n")
      expect(resolvedUsers).toEqual(["alice", "bob", "admin"])
    } finally {
      await daemon?.shutdown()
      await rm(credentialsDirectory, { recursive: true, force: true })
    }
  })

  test("keeps readiness false for a dirty repository and missing mapped users", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["missing"] }),
      repository: repository(false),
      caddyApplication: caddyApplication(true),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResultError("userResolve", "Linux user missing does not exist"),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)
    const readinessR = await daemonR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data.ready).toBe(false)
    expect(readinessR.data.repositoryReady).toBe(false)
    expect(readinessR.data.socketsReady).toBe(false)
    await daemonR.data.shutdown()
  })

  test("refuses an existing non-socket path and non-root startup", async () => {
    const fakeFilesystem = filesystemCreate()
    fakeFilesystem.entries.set("/run/project-registry", { type: "directory", mode: 0o755, uid: 0, gid: 0 })
    fakeFilesystem.entries.set("/run/project-registry/alice.sock", { type: "file", mode: 0o644, uid: 0, gid: 0 })
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: { isRoot: () => false, userResolve: async () => createResult({ username: "alice", uid: 1, gid: 1 }) },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(false)
    expect(daemonR.data.healthLive().live).toBe(false)
  })

  test("refreshes dynamic mappings, including UID changes", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    let mappings: ProjectRegistryDaemonMappedUser[] = [
      { username: "alice", uid: 1001, gid: 1002 },
      { username: "bob", uid: 1003, gid: 1004 },
    ]
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice", "bob"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      mappedUsersResolve: () => createResult(mappings),
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult(mappings[0] as ProjectRegistryDaemonMappedUser),
      },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    mappings = [
      { username: "alice", uid: 2001, gid: 2002 },
      { username: "bob", uid: 3001, gid: 3002 },
    ]
    const changedR = await daemonR.data.refreshSockets()
    expect(changedR.success).toBe(true)
    expect(fakeFilesystem.entries.get("/run/project-registry/alice.sock")).toEqual({
      type: "socket",
      mode: 0o600,
      uid: 2001,
      gid: 2002,
    })
    expect(fakeFilesystem.entries.get("/run/project-registry/bob.sock")).toEqual({
      type: "socket",
      mode: 0o600,
      uid: 3001,
      gid: 3002,
    })
    await daemonR.data.shutdown()
  })

  test("keeps valid sockets when one mapped socket fails to start", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice", "bob"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: (options) => {
        if (options.unix?.endsWith("bob.sock")) throw new Error("socket setup failed")
        return fakeServers.factory(options)
      },
      mappedUsersResolve: () =>
        createResult([
          { username: "alice", uid: 1001, gid: 1002 },
          { username: "bob", uid: 1003, gid: 1004 },
        ]),
      posix: { isRoot: () => true, userResolve: async () => createResult({ username: "alice", uid: 1, gid: 1 }) },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    const startR = await daemonR.data.start()
    expect(startR.success).toBe(false)
    expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
    await daemonR.data.shutdown()
  })

  test("rejects a socket directory symlink", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: {
        ...fakeFilesystem.filesystem,
        realpath: async (path) => (path === "/run/project-registry" ? "/tmp/target" : path),
      },
      serverFactory: fakeServers.factory,
      posix: { isRoot: () => true, userResolve: async () => createResult({ username: "alice", uid: 1, gid: 1 }) },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(false)
    expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
    await daemonR.data.shutdown()
  })

  test("rejects malformed mapped-user and POSIX results", async () => {
    const malformedMappedUsers = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: filesystemCreate().filesystem,
      mappedUsersResolve: () => ({ success: true, data: { username: "alice" } }) as never,
      requireRoot: false,
    })
    expect(malformedMappedUsers.success).toBe(true)
    if (!malformedMappedUsers.success) return
    expect((await malformedMappedUsers.data.start()).success).toBe(false)
    await malformedMappedUsers.data.shutdown()

    const malformedPosix = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: filesystemCreate().filesystem,
      posix: {
        isRoot: () => true,
        userResolve: async () => ({ success: true, data: { username: "alice", uid: 0x1_0000_0000, gid: 1 } }) as never,
      },
      requireRoot: true,
    })
    expect(malformedPosix.success).toBe(true)
    if (!malformedPosix.success) return
    expect((await malformedPosix.data.start()).success).toBe(false)
    await malformedPosix.data.shutdown()
  })

  test("retries failed socket cleanup before applying a UID change", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    let unlinkFailures = 1
    const filesystem: ProjectRegistryDaemonFilesystem = {
      ...fakeFilesystem.filesystem,
      async unlink(path) {
        if (unlinkFailures > 0) {
          unlinkFailures -= 1
          throw new Error("unlink failed")
        }
        await fakeFilesystem.filesystem.unlink(path)
      },
    }
    let mapping: ProjectRegistryDaemonMappedUser = { username: "alice", uid: 1001, gid: 1002 }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem,
      serverFactory: fakeServers.factory,
      mappedUsersResolve: () => createResult([mapping]),
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)
    mapping = { username: "alice", uid: 2001, gid: 2002 }
    expect((await daemonR.data.refreshSockets()).success).toBe(false)
    expect(fakeFilesystem.entries.get("/run/project-registry/alice.sock")?.uid).toBe(1001)
    expect((await daemonR.data.refreshSockets()).success).toBe(true)
    expect(fakeFilesystem.entries.get("/run/project-registry/alice.sock")).toEqual({
      type: "socket",
      mode: 0o600,
      uid: 2001,
      gid: 2002,
    })
    await daemonR.data.shutdown()
  })

  test("installs signals before a deferred HTTP factory and stops a late server", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeSignals = signalsCreate()
    const serverDeferred = deferred<ProjectRegistryDaemonServer>()
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 100 }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      signals: fakeSignals.signals,
      serverFactory: (options) => {
        if (options.unix !== undefined) return { stop: () => undefined }
        return serverDeferred.promise
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    const startPromise = daemonR.data.start()
    await Promise.resolve()
    expect(fakeSignals.listeners.SIGINT).toHaveLength(1)
    expect(fakeSignals.listeners.SIGTERM).toHaveLength(1)

    const terminationPromise = daemonR.data.termination()
    const shutdownPromise = daemonR.data.shutdown()
    const lateServer: ProjectRegistryDaemonServer = { stop: () => undefined }
    serverDeferred.resolve(lateServer)
    expect((await startPromise).success).toBe(false)
    expect((await shutdownPromise).success).toBe(true)
    expect(await terminationPromise).toEqual(await shutdownPromise)
    expect(daemonR.data.healthLive().live).toBe(false)
    expect(fakeSignals.listeners.SIGINT).toHaveLength(0)
    expect(fakeSignals.listeners.SIGTERM).toHaveLength(0)
  })

  test("rolls back every resource after a Caddy startup failure", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    let stops = 0
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: {
        start: async () => createResultError("caddy", "startup failed"),
        startup: async () => createResultError("caddy", "startup failed"),
        regenerate: async () => createResultError("caddy", "not started"),
        projectChange: async () => createResultError("caddy", "not started"),
        status: () => ({ pending: false }),
        stop: async () => {
          stops += 1
        },
      },
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: { isRoot: () => true, userResolve: async () => createResult({ username: "alice", uid: 1, gid: 1 }) },
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(false)
    expect(daemonR.data.healthLive().live).toBe(false)
    expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
    expect(fakeServers.contexts).toEqual(["http", "unix"])
    expect(fakeServers.stops()).toBe(2)
    expect(stops).toBe(1)
    const readinessR = await daemonR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (readinessR.success) expect(readinessR.data.ready).toBe(false)
  })

  test("keeps readiness false for a Caddy status error with no pending work", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const caddy = caddyApplication()
    caddy.status = () => ({ pending: false, error: "secret caddy error" })
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(true)
    const readinessR = await daemonR.data.readiness()
    expect(readinessR.success).toBe(true)
    if (!readinessR.success) return
    expect(readinessR.data).toMatchObject({ ready: false, caddyReady: false, reason: "Caddy application is not ready" })
    expect(readinessR.data.reason).not.toContain("secret")
    await daemonR.data.shutdown()
  })

  test("waits for an in-flight Git operation before normal shutdown", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const readDeferred = deferred<ReturnType<typeof createResult>>()
    const testRepository = repository()
    testRepository.read = () => readDeferred.promise as never
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 1000 }),
      repository: testRepository,
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const readPromise = daemonR.data.repository.read()
    await Promise.resolve()
    let shutdownDone = false
    const shutdownPromise = daemonR.data.shutdown().then(() => {
      shutdownDone = true
    })
    await Promise.resolve()
    expect(shutdownDone).toBe(false)
    readDeferred.resolve(createResult({ projects: [], revision: "revision" }) as never)
    await readPromise
    await shutdownPromise
    expect(shutdownDone).toBe(true)
  })

  test("bounds Caddy shutdown and still closes the listener", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const caddyStopDeferred = deferred<void>()
    const caddy = caddyApplication()
    caddy.stop = () => caddyStopDeferred.promise
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 5 }),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const shutdownR = await daemonR.data.shutdown()
    expect(shutdownR).toEqual({
      success: false,
      op: "projectRegistryDaemonShutdown",
      errorMessage: "daemon shutdown degraded",
    })
    expect(await daemonR.data.termination()).toEqual(shutdownR)
    expect(daemonR.data.healthLive().live).toBe(false)
    expect(fakeServers.stops()).toBe(1)
    caddyStopDeferred.resolve(undefined)
  })

  test("signal shutdown refuses new publishes immediately and awaits the Caddy load acknowledgement", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const fakeSignals = signalsCreate()
    const loadStarted = deferred<void>()
    const response = deferred<Response>()
    let signal: AbortSignal | null | undefined
    let loads = 0
    const applicationR = caddyApplicationCreate({
      repository: repository(),
      initializeFromGeneratedConfig: true,
      timer: { wait: async () => undefined, setInterval: () => undefined, clearInterval: () => undefined },
      processRunner: async () => createResult({ exitCode: 0, stdout: "", stderr: "" }),
      fetch: async (_input, init) => {
        loads += 1
        signal = init.signal
        loadStarted.resolve()
        return response.promise
      },
    })
    expect(applicationR.success).toBe(true)
    if (!applicationR.success) return
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 1000 }),
      repository: repository(),
      caddyApplication: applicationR.data,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      signals: fakeSignals.signals,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)
    const active = applicationR.data.regenerate()
    await loadStarted.promise
    let terminated = false
    void daemonR.data.termination().then(() => {
      terminated = true
    })

    fakeSignals.listeners.SIGTERM[0]?.()
    expect(daemonR.data.healthLive().state).toBe("stopping")
    expect((await applicationR.data.regenerate()).success).toBe(false)
    const unavailable = await fakeServers.requests[0]!.fetch(new Request("http://localhost/projects"))
    expect(unavailable.status).toBe(503)
    expect(terminated).toBe(false)
    expect(signal?.aborted).toBe(false)
    response.resolve(new Response("", { status: 200 }))
    expect(await daemonR.data.termination()).toEqual(createResult(undefined))
    expect(await daemonR.data.shutdown()).toEqual(createResult(undefined))
    expect((await active).success).toBe(false)
    expect(loads).toBe(1)
  })

  test("Caddy drain failure reaches signal termination and remains a failure on shutdown retry", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const fakeSignals = signalsCreate()
    const caddy = caddyApplication()
    caddy.stop = async () => createResultError("caddyApplicationStop", "caddy admin load timed out")
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      signals: fakeSignals.signals,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    fakeSignals.listeners.SIGTERM[0]?.()
    const failure = createResultError("projectRegistryDaemonShutdown", "daemon shutdown degraded")
    expect(await daemonR.data.termination()).toEqual(failure)
    expect(await daemonR.data.shutdown()).toEqual(failure)
    expect(fakeServers.stops()).toBe(1)
  })

  test("shares signal-triggered shutdown and removes signal handlers once", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const fakeSignals = signalsCreate()
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      signals: fakeSignals.signals,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const first = fakeSignals.listeners.SIGTERM[0]
    const second = fakeSignals.listeners.SIGINT[0]
    first?.()
    second?.()
    expect(await daemonR.data.shutdown()).toEqual(await daemonR.data.shutdown())
    expect(fakeSignals.listeners.SIGTERM).toHaveLength(0)
    expect(fakeSignals.listeners.SIGINT).toHaveLength(0)
  })

  test("retries a failed web listener stop on the next shutdown", async () => {
    const fakeFilesystem = filesystemCreate()
    let stops = 0
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: (options) => {
        if (options.unix !== undefined) return { stop: () => undefined }
        return {
          stop: () => {
            stops += 1
            if (stops === 1) throw new Error("web stop failed")
          },
        }
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(true)
    expect((await daemonR.data.shutdown()).success).toBe(false)
    expect(stops).toBe(1)
    expect((await daemonR.data.shutdown()).success).toBe(true)
    expect(stops).toBe(2)
  })

  test("retries a failed Caddy stop on the next shutdown", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const caddy = caddyApplication()
    let stops = 0
    caddy.stop = async () => {
      stops += 1
      if (stops === 1) throw new Error("Caddy stop failed")
    }
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddy,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(true)
    expect((await daemonR.data.shutdown()).success).toBe(false)
    expect(stops).toBe(1)
    expect((await daemonR.data.shutdown()).success).toBe(true)
    expect(stops).toBe(2)
  })

  test("retains and retries a late server returned during shutdown", async () => {
    const fakeFilesystem = filesystemCreate()
    const bobFactoryStarted = deferred<void>()
    const bobServerDeferred = deferred<ProjectRegistryDaemonServer>()
    let bobAvailable = false
    let bobStops = 0
    const alice: ProjectRegistryDaemonMappedUser = { username: "alice", uid: 1001, gid: 1002 }
    const bob: ProjectRegistryDaemonMappedUser = { username: "bob", uid: 1003, gid: 1004 }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice", "bob"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      posix: {
        isRoot: () => true,
        userResolve: async (username) => {
          if (username === "alice") return createResult(alice)
          if (bobAvailable) return createResult(bob)
          return createResultError("userResolve", "Linux user bob does not exist")
        },
      },
      serverFactory: (options) => {
        if (options.unix !== undefined) {
          fakeFilesystem.entries.set(options.unix, { type: "socket", mode: 0o777, uid: 0, gid: 0 })
        }
        if (options.unix?.endsWith("bob.sock")) {
          bobFactoryStarted.resolve()
          return bobServerDeferred.promise
        }
        return { stop: () => undefined }
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(true)
    bobAvailable = true
    const refreshPromise = daemonR.data.refreshSockets()
    await bobFactoryStarted.promise
    const shutdownPromise = daemonR.data.shutdown()
    bobServerDeferred.resolve({
      stop: () => {
        bobStops += 1
        if (bobStops === 1) throw new Error("late server stop failed")
      },
    })
    await refreshPromise
    expect((await shutdownPromise).success).toBe(false)
    expect(bobStops).toBe(2)
    expect(fakeFilesystem.entries.has("/run/project-registry/bob.sock")).toBe(false)
    expect((await daemonR.data.shutdown()).success).toBe(true)
    expect(bobStops).toBe(2)
  })

  test("bounds startup rollback while continuing listener cleanup", async () => {
    const fakeFilesystem = filesystemCreate()
    const caddyStopDeferred = deferred<void>()
    const webStopped = deferred<void>()
    let timeoutCallback: (() => void) | undefined
    let webStops = 0
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 10 }),
      repository: repository(),
      caddyApplication: {
        start: async () => createResultError("caddy", "startup failed"),
        startup: async () => createResultError("caddy", "startup failed"),
        regenerate: async () => createResultError("caddy", "not started"),
        projectChange: async () => createResultError("caddy", "not started"),
        status: () => ({ pending: false }),
        stop: () => caddyStopDeferred.promise,
      },
      filesystem: fakeFilesystem.filesystem,
      serverFactory: (options) => {
        if (options.unix !== undefined) return { stop: () => undefined }
        return {
          stop: () => {
            webStops += 1
            webStopped.resolve()
          },
        }
      },
      timer: {
        wait: async () => undefined,
        setInterval: () => undefined,
        clearInterval: () => undefined,
        setTimeout: (callback) => {
          timeoutCallback = callback
          return callback
        },
        clearTimeout: () => undefined,
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    const startPromise = daemonR.data.start()
    for (let index = 0; index < 20 && timeoutCallback === undefined; index += 1) await Promise.resolve()
    if (timeoutCallback === undefined) await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
    expect(timeoutCallback).toBeDefined()
    timeoutCallback?.()
    expect((await startPromise).success).toBe(false)
    await webStopped.promise
    expect(webStops).toBe(1)
    caddyStopDeferred.resolve()
    expect((await daemonR.data.shutdown()).success).toBe(true)
  })

  test("keeps the startup cause when startup rollback also fails", async () => {
    const fakeFilesystem = filesystemCreate()
    const daemonR = projectRegistryDaemonCreate({
      config: config({ shutdownTimeoutMs: 1_000 }),
      repository: repository(),
      caddyApplication: {
        start: async () => createResultError("caddy", "startup failed"),
        startup: async () => createResultError("caddy", "startup failed"),
        regenerate: async () => createResultError("caddy", "not started"),
        projectChange: async () => createResultError("caddy", "not started"),
        status: () => ({ pending: false }),
        stop: async () => {
          throw new Error("caddy stop unavailable")
        },
      },
      filesystem: fakeFilesystem.filesystem,
      serverFactory: () => ({ stop: () => undefined }),
      timer: {
        wait: async () => undefined,
        setInterval: () => undefined,
        clearInterval: () => undefined,
        setTimeout: (callback) => callback,
        clearTimeout: () => undefined,
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    const started = await daemonR.data.start()
    expect(started.success).toBe(false)
    if (started.success) return
    expect(started.errorMessage).toContain("startup failed")
    expect(started.errorMessage).toContain("daemon startup rollback failed")
    await daemonR.data.shutdown()
  })

  test("cleans a socket entry left by a failed server factory", async () => {
    const fakeFilesystem = filesystemCreate()
    let unlinkFailures = 1
    const filesystem: ProjectRegistryDaemonFilesystem = {
      ...fakeFilesystem.filesystem,
      unlink: async (path) => {
        if (unlinkFailures > 0) {
          unlinkFailures -= 1
          throw new Error("entry unlink failed")
        }
        await fakeFilesystem.filesystem.unlink(path)
      },
    }
    const daemonR = projectRegistryDaemonCreate({
      config: config({ mappedUsers: ["alice"] }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem,
      serverFactory: (options) => {
        if (options.unix !== undefined) {
          fakeFilesystem.entries.set(options.unix, { type: "socket", mode: 0o777, uid: 0, gid: 0 })
          throw new Error("server factory failed")
        }
        return { stop: () => undefined }
      },
      mappedUsersResolve: () => createResult([{ username: "alice", uid: 1001, gid: 1002 }]),
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(false)
    expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
    await daemonR.data.shutdown()
  })

  test("rejects custom mapped users that omit or add configured users", async () => {
    for (const resolvedUsers of [
      [],
      [
        { username: "alice", uid: 1001, gid: 1002 },
        { username: "bob", uid: 1003, gid: 1004 },
      ],
    ]) {
      const fakeFilesystem = filesystemCreate()
      const daemonR = projectRegistryDaemonCreate({
        config: config({ mappedUsers: ["alice"] }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        filesystem: fakeFilesystem.filesystem,
        mappedUsersResolve: () => createResult(resolvedUsers),
        requireRoot: false,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) continue

      expect((await daemonR.data.start()).success).toBe(false)
      expect(fakeFilesystem.entries.has("/run/project-registry/alice.sock")).toBe(false)
      await daemonR.data.shutdown()
    }
  })
})

describe("projectRegistryDaemonOpen production identity composition", () => {
  test("resolves authenticated HTTP and Unix roles through Zitadel and POSIX adapters", async () => {
    const now = Date.now()
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const tokenReferences = tokenReferenceStoreCreate({ clock: () => now, randomBytes: randomBytes(21) })
    const tokenR = await tokenReferences.save({ accessToken: "browser-token", expiresAt: now + 60_000 })
    expect(tokenR.success).toBe(true)
    if (!tokenR.success) return
    const sessions = sessionStoreCreate({
      tokenReferences,
      clock: () => now,
      randomBytes: randomBytes(22),
      maxAgeSeconds: 60,
    })
    const sessionR = await sessions.create({ subject: "subject-1", username: "alice", tokenReference: tokenR.data })
    expect(sessionR.success).toBe(true)
    if (!sessionR.success) return
    const cookieR = sessionCookieSerialize(sessionR.data.id)
    expect(cookieR.success).toBe(true)
    if (!cookieR.success) return
    const cookie = cookieR.data.split(";", 1)[0]!

    const project = { ...caddyConfigGenerateFixtures.proxy, owner: "alice", name: "production" }
    const apiRepository = repository()
    apiRepository.get = async (key) =>
      key.owner === project.owner && key.name === project.name
        ? createResult({ project, revision: "a".repeat(40) })
        : createResultError("projectRepositoryGet", "project not found")
    const source: ProjectAccessLogSource = {
      read: async () => createResult({ records: [], partial: false, malformedLines: 0 }),
    }
    const seenTokens: string[] = []
    const grantResponse = JSON.stringify({
      result: [
        {
          userId: "subject-1",
          preferredLoginName: "alice",
          projectId: "project-1",
          orgId: "org-1",
          roleKeys: ["admin"],
          state: "USER_GRANT_STATE_ACTIVE",
        },
      ],
      details: { totalResult: 1 },
    })
    const daemonR = await projectRegistryDaemonOpen({
      config: config({
        mappedUsers: ["alice"],
        socketDirectory: "/run/project-registry",
        zitadel: {
          issuer: "https://auth.example",
          orgId: "org-1",
          projectId: "project-1",
          serviceToken: "service-token",
        },
        session: { maxAgeSeconds: 60, maxEntries: 10 },
      }),
      repository: apiRepository,
      caddyApplication: caddyApplication(),
      projectAccessLogSource: source,
      sessions,
      tokenReferences,
      zitadelHttp: async (_input, init) => {
        seenTokens.push(new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "")
        return new Response(grantResponse, { status: 200 })
      },
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      posix: {
        isRoot: () => true,
        userResolve: async () => createResult({ username: "alice", uid: 1001, gid: 1002 }),
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    expect((await daemonR.data.start()).success).toBe(true)

    const http = fakeServers.requests.find((entry) => entry.context === "http")
    const unix = fakeServers.requests.find((entry) => entry.context.endsWith("/alice.sock"))
    expect(http).toBeDefined()
    expect(unix).toBeDefined()
    if (http === undefined || unix === undefined) return

    const authenticatedHttp = await http.fetch(
      new Request("http://localhost/api/v1/users/alice/projects/production/access-logs", {
        headers: { cookie, "x-user": "forged" },
      }),
    )
    expect(authenticatedHttp.status).toBe(200)

    const authenticatedUnix = await unix.fetch(
      new Request("http://localhost/api/v1/users/alice/projects/production/access-logs", {
        headers: { "x-user": "root" },
      }),
    )
    expect(authenticatedUnix.status).toBe(200)
    expect(seenTokens).toContain("browser-token")
    expect(seenTokens).toContain("service-token")

    await daemonR.data.shutdown()
  })
})

describe("projectRegistryDaemon socket directory", () => {
  test("rejects an insecure existing ancestor", async () => {
    const fakeFilesystem = filesystemCreate()
    fakeFilesystem.entries.set("/run/insecure", { type: "directory", mode: 0o777, uid: 0, gid: 0 })
    const daemonR = projectRegistryDaemonCreate({
      config: config({ socketDirectory: "/run/insecure/project-registry" }),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return

    expect((await daemonR.data.start()).success).toBe(false)
    expect(fakeFilesystem.entries.has("/run/insecure/project-registry")).toBe(false)
  })

  test("corrects world-writable and wrong modes on a real root-owned temp directory", async () => {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return
    const directory = await mkdtemp(join("/run", "project-registry-"))
    try {
      for (const mode of [0o1777, 0o755]) {
        await fsChmod(directory, mode)
        const daemonR = projectRegistryDaemonCreate({
          config: config({ socketDirectory: directory }),
          repository: repository(),
          caddyApplication: caddyApplication(),
          filesystem: projectRegistryDaemonFilesystemDefault(),
          requireRoot: true,
        })
        expect(daemonR.success).toBe(true)
        if (!daemonR.success) return
        expect((await daemonR.data.start()).success).toBe(true)
        expect((await fsLstat(directory)).mode & 0o7777).toBe(0o755)
        await daemonR.data.shutdown()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("rejects a real symlink replacement instead of following it", async () => {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return
    const parent = await mkdtemp(join("/run", "project-registry-"))
    const directory = join(parent, "sockets")
    const target = join(parent, "target")
    try {
      await rm(directory, { recursive: true, force: true })
      await rm(target, { recursive: true, force: true })
      await symlink(target, directory)
      const daemonR = projectRegistryDaemonCreate({
        config: config({ socketDirectory: directory }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        filesystem: projectRegistryDaemonFilesystemDefault(),
        requireRoot: true,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      expect((await daemonR.data.start()).success).toBe(false)
      expect(await fsLstat(target).catch(() => undefined)).toBeUndefined()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  test("changes socket ownership on a real temp directory", async () => {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return
    const directory = await mkdtemp(join("/run", "project-registry-"))
    const servers: ProjectRegistryDaemonServer[] = []
    try {
      let mapping: ProjectRegistryDaemonMappedUser = { username: "alice", uid: 1001, gid: 1002 }
      const daemonR = projectRegistryDaemonCreate({
        config: config({ mappedUsers: ["alice"], socketDirectory: directory }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        filesystem: projectRegistryDaemonFilesystemDefault(),
        serverFactory: (options) => {
          if (options.unix === undefined) return { stop: () => undefined }
          const server = Bun.serve({ unix: options.unix, fetch: options.fetch })
          const value: ProjectRegistryDaemonServer = {
            stop: (stopOptions) => server.stop(stopOptions?.closeActiveConnections),
          }
          servers.push(value)
          return value
        },
        mappedUsersResolve: () => createResult([mapping]),
        requireRoot: true,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      expect((await daemonR.data.start()).success).toBe(true)
      mapping = { username: "alice", uid: 1003, gid: 1004 }
      expect((await daemonR.data.refreshSockets()).success).toBe(true)
      expect((await fsLstat(directory)).mode & 0o7777).toBe(0o755)
      const stat = await fsLstat(join(directory, "alice.sock"))
      expect({ uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777 }).toEqual({ uid: 1003, gid: 1004, mode: 0o600 })
      await daemonR.data.shutdown()
    } finally {
      for (const server of servers) {
        try {
          await Promise.resolve(server.stop({ closeActiveConnections: true }))
        } catch {
          // The daemon normally stops every server before removing the temp directory.
        }
      }
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("retries failed cleanup of a real socket before recreating it", async () => {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return
    const directory = await mkdtemp(join("/run", "project-registry-"))
    const baseFilesystem = projectRegistryDaemonFilesystemDefault()
    const servers: ProjectRegistryDaemonServer[] = []
    let unlinkFailures = 1
    let stopFailures = 1
    let mapping: ProjectRegistryDaemonMappedUser = { username: "alice", uid: 1001, gid: 1002 }
    const filesystem: ProjectRegistryDaemonFilesystem = {
      ...baseFilesystem,
      async unlink(path) {
        if (unlinkFailures > 0) {
          unlinkFailures -= 1
          throw new Error("unlink failed")
        }
        await baseFilesystem.unlink(path)
      },
    }
    try {
      const daemonR = projectRegistryDaemonCreate({
        config: config({ mappedUsers: ["alice"], socketDirectory: directory }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        filesystem,
        serverFactory: (options) => {
          if (options.unix === undefined) return { stop: () => undefined }
          const server = Bun.serve({ unix: options.unix, fetch: options.fetch })
          const value: ProjectRegistryDaemonServer = {
            stop: (stopOptions) => {
              if (stopFailures > 0) {
                stopFailures -= 1
                throw new Error("stop failed")
              }
              return server.stop(stopOptions?.closeActiveConnections)
            },
          }
          servers.push(value)
          return value
        },
        mappedUsersResolve: () => createResult([mapping]),
        requireRoot: true,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      expect((await daemonR.data.start()).success).toBe(true)
      mapping = { username: "alice", uid: 1003, gid: 1004 }
      expect((await daemonR.data.refreshSockets()).success).toBe(false)
      expect((await daemonR.data.refreshSockets()).success).toBe(true)
      const stat = await fsLstat(join(directory, "alice.sock"))
      expect({ uid: stat.uid, gid: stat.gid }).toEqual({ uid: 1003, gid: 1004 })
      await daemonR.data.shutdown()
    } finally {
      for (const server of servers) {
        try {
          await Promise.resolve(server.stop({ closeActiveConnections: true }))
        } catch {
          // The daemon normally stops every server before removing the temp directory.
        }
      }
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("rejects a wrong-owner real temp directory", async () => {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return
    const directory = await mkdtemp(join("/run", "project-registry-"))
    try {
      await fsChown(directory, 1001, 1001)
      const daemonR = projectRegistryDaemonCreate({
        config: config({ socketDirectory: directory }),
        repository: repository(),
        caddyApplication: caddyApplication(),
        filesystem: projectRegistryDaemonFilesystemDefault(),
        requireRoot: true,
      })
      expect(daemonR.success).toBe(true)
      if (!daemonR.success) return
      expect((await daemonR.data.start()).success).toBe(false)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe("projectRegistryDaemonCreate dev lifecycle", () => {
  type RunnerCall = { command: string; args: readonly string[] }

  function leaseCreate(overrides: {
    name: string
    state?: "starting" | "active" | "stopping"
    lastSeenAt?: number
    ttlMs?: number
  }): DevLeaseRecord {
    return {
      projectKey: { owner: "tim", name: overrides.name },
      user: "tim",
      port: 4400,
      unit: `dev-tim-${overrides.name}.service`,
      state: overrides.state ?? "active",
      ttlMs: overrides.ttlMs ?? 14_400_000,
      lastSeenAt: overrides.lastSeenAt ?? 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    }
  }

  function trackingFilesystemCreate(files: Map<string, string>) {
    return {
      async readFile(path: string) {
        const value = files.get(path)
        if (value === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" })
        return value
      },
      async mkdir() {},
      async writeFile(path: string, value: string) {
        files.set(path, value)
      },
      async rename(source: string, destination: string) {
        const value = files.get(source)
        if (value === undefined) throw new Error("missing rename source")
        files.set(destination, value)
        files.delete(source)
      },
      async unlink(path: string) {
        files.delete(path)
      },
    }
  }

  async function conditionWait(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
    }
  }

  test("drops dead-unit leases at startup and reaps idle leases on the unref'd interval", async () => {
    const daemonConfig = config({ dev: { enabled: true, expiryEnabled: true, projectsRoot: "/projects" } })
    const files = new Map<string, string>()
    const writerR = devLeaseTrackingCreate({
      path: devLeaseTrackingPath(daemonConfig.serverIpCachePath),
      filesystem: trackingFilesystemCreate(files),
    })
    expect(writerR.success).toBe(true)
    if (!writerR.success) return
    const deadLease = leaseCreate({ name: "alt", lastSeenAt: 1_700_000_000_000 })
    await expect(writerR.data.write({ version: 1 as const, leases: [deadLease] })).resolves.toMatchObject({
      success: true,
    })

    const calls: RunnerCall[] = []
    const aliveUnits = new Set<string>()
    const intervals: Array<{ callback: () => void; delayMs: number }> = []
    let regenerations = 0
    const application: CaddyApplication = {
      start: async () => createResult({ revision: "r", changed: true, applied: true, attempts: 1 }),
      startup: async () => createResult({ revision: "r", changed: true, applied: true, attempts: 1 }),
      regenerate: async () => {
        regenerations += 1
        return createResult({ revision: "r", changed: true, applied: true, attempts: 1 })
      },
      projectChange: async () => createResult({ revision: "r", changed: false, applied: true, attempts: 1 }),
      status: () => ({ pending: false }),
      stop: async () => undefined,
    }
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: daemonConfig,
      repository: repository(),
      caddyApplication: application,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      serverIpFetch: async () => new Response("203.0.113.10\n"),
      devTrackingFilesystem: trackingFilesystemCreate(files),
      devProcessRunner: async (command, args) => {
        calls.push({ command, args })
        if (command === "systemctl" && args[0] === "is-active") {
          const unit = args[1] ?? ""
          return createResult({ exitCode: aliveUnits.has(unit) ? 0 : 3, stdout: "", stderr: "" })
        }
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      },
      timer: {
        wait: async () => undefined,
        setInterval: (callback: () => void, delayMs: number) => {
          intervals.push({ callback, delayMs })
          return intervals.length
        },
        clearInterval: () => undefined,
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      expect((await daemonR.data.start()).success).toBe(true)
      // The startup reconcile drops the dead-unit lease before Caddy loads.
      const droppedR = await writerR.data.read()
      expect(droppedR.success && droppedR.data.leases).toEqual([])
      expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-alt.service"] })

      const reap = intervals.find((entry) => entry.delayMs === 60_000)
      expect(reap).toBeDefined()
      // An alive but long-idle lease expires on the next tick. Localhost-only:
      // no Caddy route exists, so the reaper never regenerates.
      aliveUnits.add("dev-tim-neu.service")
      const idle = { ...leaseCreate({ name: "neu" }), unit: "dev-tim-neu.service", lastSeenAt: 0, ttlMs: 1_000 }
      await expect(writerR.data.write({ version: 1 as const, leases: [idle] })).resolves.toMatchObject({
        success: true,
      })
      reap!.callback()
      await conditionWait(() =>
        calls.some(
          (call) => call.command === "systemctl" && call.args[0] === "stop" && call.args[1] === "dev-tim-neu.service",
        ),
      )
      const reapedR = await writerR.data.read()
      expect(reapedR.success && reapedR.data.leases).toEqual([])
      expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-neu.service"] })
      expect(regenerations).toBe(0)
    } finally {
      await daemonR.data.shutdown()
    }
  })

  test("a hard-expired lease is reaped across reaper ticks without any Caddy regenerate", async () => {
    const daemonConfig = config({ dev: { enabled: true, expiryEnabled: true, projectsRoot: "/projects" } })
    const files = new Map<string, string>()
    const writerR = devLeaseTrackingCreate({
      path: devLeaseTrackingPath(daemonConfig.serverIpCachePath),
      filesystem: trackingFilesystemCreate(files),
    })
    expect(writerR.success).toBe(true)
    if (!writerR.success) return
    // Expired long past its hard TTL: the next tick reaps it. Localhost-only:
    // there is no activity signal and no Caddy route, so nothing regenerates.
    const idle = { ...leaseCreate({ name: "neu" }), unit: "dev-tim-neu.service", lastSeenAt: 0, ttlMs: 1_000 }
    await expect(writerR.data.write({ version: 1 as const, leases: [idle] })).resolves.toMatchObject({
      success: true,
    })

    const calls: RunnerCall[] = []
    const intervals: Array<{ callback: () => void; delayMs: number }> = []
    let regenerations = 0
    const application: CaddyApplication = {
      start: async () => createResult({ revision: "r", changed: true, applied: true, attempts: 1 }),
      startup: async () => createResult({ revision: "r", changed: true, applied: true, attempts: 1 }),
      regenerate: async () => {
        regenerations += 1
        return createResult({ revision: "r", changed: true, applied: true, attempts: 1 })
      },
      projectChange: async () => createResult({ revision: "r", changed: false, applied: true, attempts: 0 }),
      status: () => ({ pending: false }),
      stop: async () => undefined,
    }
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const daemonR = projectRegistryDaemonCreate({
      config: daemonConfig,
      repository: repository(),
      caddyApplication: application,
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      serverIpFetch: async () => new Response("203.0.113.10\n"),
      devTrackingFilesystem: trackingFilesystemCreate(files),
      devProcessRunner: async (command, args) => {
        calls.push({ command, args })
        if (command === "systemctl" && args[0] === "is-active") {
          const unit = args[1] ?? ""
          const alive = unit === "dev-tim-neu.service"
          return createResult({ exitCode: alive ? 0 : 3, stdout: alive ? "active\n" : "inactive\n", stderr: "" })
        }
        return createResult({ exitCode: 0, stdout: "", stderr: "" })
      },
      timer: {
        wait: async () => undefined,
        setInterval: (callback: () => void, delayMs: number) => {
          intervals.push({ callback, delayMs })
          return intervals.length
        },
        clearInterval: () => undefined,
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      expect((await daemonR.data.start()).success).toBe(true)
      // Reseed after startup so the tick below is what reaps the lease.
      await expect(writerR.data.write({ version: 1 as const, leases: [idle] })).resolves.toMatchObject({
        success: true,
      })
      // The startup tick already stopped this unit once; clear so the wait
      // below only sees the reaper tick's stop.
      calls.length = 0
      const reap = intervals.find((entry) => entry.delayMs === 60_000)
      expect(reap).toBeDefined()
      reap!.callback()
      await conditionWait(() =>
        calls.some(
          (call) => call.command === "systemctl" && call.args[0] === "stop" && call.args[1] === "dev-tim-neu.service",
        ),
      )
      // Hard expiry stops and drops the lease with no Caddy regenerate.
      const reapedR = await writerR.data.read()
      expect(reapedR.success).toBe(true)
      if (!reapedR.success) return
      expect(reapedR.data.leases).toEqual([])
      expect(regenerations).toBe(0)
      expect(calls).toContainEqual({ command: "systemctl", args: ["stop", "dev-tim-neu.service"] })
    } finally {
      await daemonR.data.shutdown()
    }
  })

  test("registers no reap interval while the dev flag is dark", async () => {
    const fakeFilesystem = filesystemCreate()
    const fakeServers = serverFactoryCreate(fakeFilesystem.entries)
    const intervals: Array<{ delayMs: number }> = []
    const daemonR = projectRegistryDaemonCreate({
      config: config(),
      repository: repository(),
      caddyApplication: caddyApplication(),
      filesystem: fakeFilesystem.filesystem,
      serverFactory: fakeServers.factory,
      serverIpFetch: async () => new Response("203.0.113.10\n"),
      timer: {
        wait: async () => undefined,
        setInterval: (_callback: () => void, delayMs: number) => {
          intervals.push({ delayMs })
          return intervals.length
        },
        clearInterval: () => undefined,
      },
      requireRoot: false,
    })
    expect(daemonR.success).toBe(true)
    if (!daemonR.success) return
    try {
      expect((await daemonR.data.start()).success).toBe(true)
      expect(intervals.some((entry) => entry.delayMs === 60_000)).toBe(false)
    } finally {
      await daemonR.data.shutdown()
    }
  })
})
