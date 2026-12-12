import { describe, expect, test } from "bun:test"
import { projectRegistryDaemonConfigFromEnv } from "./projectRegistryDaemonConfigFromEnv.js"

describe("docs publisher configuration", () => {
  test("defaults absent and blank grants to an empty map", () => {
    for (const value of [undefined, "  "]) {
      const result = projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
        PROJECT_REGISTRY_DOCS_PUBLISHERS: value,
      })
      expect(result).toMatchObject({ success: true, data: { docsPublishers: {} } })
    }
  })

  test("parses owner-to-user grants and rejects invalid JSON or schema", () => {
    const environment = { PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" }
    expect(
      projectRegistryDaemonConfigFromEnv({ ...environment, PROJECT_REGISTRY_DOCS_PUBLISHERS: '{"leo":["david"]}' }),
    ).toMatchObject({ success: true, data: { docsPublishers: { leo: ["david"] } } })
    for (const value of ["{", "null", "[]", '{"leo":"david"}', '{"leo":[42]}', '{"bad owner":["david"]}']) {
      expect(
        projectRegistryDaemonConfigFromEnv({ ...environment, PROJECT_REGISTRY_DOCS_PUBLISHERS: value }).success,
      ).toBe(false)
    }
  })
})

describe("projectRegistryDaemonConfigFromEnv dev flag", () => {
  test("expiry defaults on and accepts explicit values", () => {
    const fallback = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" })
    expect(fallback.success).toBe(true)
    if (fallback.success) expect(fallback.data.dev.expiryEnabled).toBe(true)
    for (const [value, expected] of [
      ["false", false],
      ["true", true],
    ] as const) {
      const result = projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
        PROJECT_REGISTRY_DEV_ENABLED: "true",
        PROJECT_REGISTRY_DEV_EXPIRY_ENABLED: value,
      })
      expect(result.success).toBe(true)
      if (result.success) expect(result.data.dev.expiryEnabled).toBe(expected)
    }
    const invalid = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_EXPIRY_ENABLED: "maybe",
    })
    expect(invalid.success).toBe(false)
  })
  test("the old idle-expiry name stays a fallback alias until the new toggle is set", () => {
    const aliased = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED: "false",
    })
    expect(aliased.success).toBe(true)
    if (aliased.success) expect(aliased.data.dev.expiryEnabled).toBe(false)
    const winner = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_EXPIRY_ENABLED: "true",
      PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED: "false",
    })
    expect(winner.success).toBe(true)
    if (winner.success) expect(winner.data.dev.expiryEnabled).toBe(true)
    const invalidAlias = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED: "maybe",
    })
    expect(invalidAlias.success).toBe(false)
  })
  test("the daemon dev TTL defaults to 4h and accepts a positive value up to 24h", () => {
    const fallback = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" })
    expect(fallback.success).toBe(true)
    if (fallback.success) expect(fallback.data.dev.defaultTtlMs).toBe(14_400_000)
    const custom = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_TTL_MS: "3600000",
    })
    expect(custom.success).toBe(true)
    if (custom.success) expect(custom.data.dev.defaultTtlMs).toBe(3_600_000)
    for (const value of ["0", "-1", "1.5", "soon", "86400001"]) {
      expect(
        projectRegistryDaemonConfigFromEnv({
          PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
          PROJECT_REGISTRY_DEV_TTL_MS: value,
        }).success,
      ).toBe(false)
    }
  })
  test("keeps dev verbs off when the flag is unset", () => {
    const result = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.dev).toEqual({ enabled: false, expiryEnabled: true, defaultTtlMs: 14_400_000 })
  })

  test("enables dev verbs for each accepted truthy spelling", () => {
    for (const value of ["1", "true", "yes", "on"]) {
      const result = projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
        PROJECT_REGISTRY_DEV_ENABLED: value,
      })

      expect(result.success).toBe(true)
      if (!result.success) continue
      expect(result.data.dev).toEqual({ enabled: true, expiryEnabled: true, defaultTtlMs: 14_400_000 })
    }
  })

  test("rejects an unparseable flag value", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_ENABLED: "maybe",
    })

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toBe("daemon environment contains an invalid number or boolean")
  })

  test("reads the dev projects root and rejects a relative one", () => {
    const rooted = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_ENABLED: "1",
      PROJECT_REGISTRY_DEV_PROJECTS_ROOT: "/projects",
    })
    expect(rooted.success).toBe(true)
    if (!rooted.success) return
    expect(rooted.data.dev).toEqual({
      enabled: true,
      expiryEnabled: true,
      defaultTtlMs: 14_400_000,
      projectsRoot: "/projects",
    })

    const relative = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_PROJECTS_ROOT: "projects",
    })
    expect(relative.success).toBe(false)
  })

  test("reads per-root dev allowlists, the health timeout, and private DNS wildcard zones", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_DEV_ENABLED: "1",
      PROJECT_REGISTRY_DEV_ROOTS: "/projects:leo,david,tim,mit",
      PROJECT_REGISTRY_DEV_HEALTH_TIMEOUT_MS: "120000",
      PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES: "wonder1.de",
      PROJECT_REGISTRY_PRIVATE_DNS_PUBLIC_PASSTHROUGHS: "assets.coachingcompany.wonder1.de, demos-assets.wonder1.de",
      PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS: "Voices.wonder1.de = 100.119.226.10",
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.dev).toEqual({
      enabled: true,
      expiryEnabled: true,
      defaultTtlMs: 14_400_000,
      roots: [{ path: "/projects", users: ["leo", "david", "tim", "mit"] }],
      healthTimeoutMs: 120_000,
    })
    expect(result.data.privateDns.wildcardZones).toEqual(["wonder1.de"])
    expect(result.data.privateDns.publicPassthroughs).toEqual([
      "assets.coachingcompany.wonder1.de",
      "demos-assets.wonder1.de",
    ])
    expect(result.data.privateDns.staticRecords).toEqual([{ hostname: "voices.wonder1.de", address: "100.119.226.10" }])
  })

  test("rejects malformed dev roots and wildcard zones outside the zone policy", () => {
    for (const environment of [
      { PROJECT_REGISTRY_DEV_ROOTS: "/projects" },
      { PROJECT_REGISTRY_DEV_ROOTS: "projects:leo" },
      { PROJECT_REGISTRY_DEV_HEALTH_TIMEOUT_MS: "soon" },
      { PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES: "example.com" },
      { PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS: "voices.wonder1.de" },
      { PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS: "voices.wonder1.de=46.165.215.123" },
      { PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS: "voices.example.com=100.119.226.10" },
    ]) {
      const result = projectRegistryDaemonConfigFromEnv({
        PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
        ...environment,
      })
      expect(result.success).toBe(false)
    }
  })

  test("managed services stay disabled by default with the projects-user defaults", () => {
    const result = projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.services).toMatchObject({
      enabled: false,
      user: "projects",
      group: "projects",
      homeDirectory: "/home/projects",
      projectsRoot: "/projects",
      allowedUsers: ["leo", "david", "tim", "mit"],
      slice: "projects.slice",
      unitDirectory: "/etc/systemd/system",
    })
  })

  test("managed services read their env overrides and refuse user-mode daemons", () => {
    const result = projectRegistryDaemonConfigFromEnv({
      PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo",
      PROJECT_REGISTRY_SERVICES_ENABLED: "true",
      PROJECT_REGISTRY_SERVICES_USER: "svc",
      PROJECT_REGISTRY_SERVICES_ROOT: "/srv/projects",
      PROJECT_REGISTRY_SERVICES_ALLOWED_USERS: "leo, tim",
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.services).toMatchObject({
      enabled: true,
      user: "svc",
      homeDirectory: "/home/svc",
      projectsRoot: "/srv/projects",
      allowedUsers: ["leo", "tim"],
    })

    for (const environment of [
      { PROJECT_REGISTRY_SERVICES_ENABLED: "maybe" },
      { PROJECT_REGISTRY_SERVICES_ENABLED: "true", PROJECT_REGISTRY_SERVICES_SLICE: "projects" },
      {
        PROJECT_REGISTRY_SERVICES_ENABLED: "true",
        PROJECT_REGISTRY_MODE: "user",
        USER: "leo",
        XDG_RUNTIME_DIR: "/run/user/1000",
      },
    ]) {
      expect(
        projectRegistryDaemonConfigFromEnv({ PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo", ...environment }).success,
      ).toBe(false)
    }
  })
})

test("parses and validates shared owner and credential alias mappings", () => {
  const base = { PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" }
  expect(
    projectRegistryDaemonConfigFromEnv({
      ...base,
      PROJECT_REGISTRY_SHARED_OWNERS: "shared:group, team:other",
      PROJECT_REGISTRY_CREDENTIAL_OWNER_ALIASES: "shared:alice",
    }),
  ).toMatchObject({
    success: true,
    data: { sharedOwners: { shared: "group", team: "other" }, credentialOwnerAliases: { shared: "alice" } },
  })
  for (const name of ["PROJECT_REGISTRY_SHARED_OWNERS", "PROJECT_REGISTRY_CREDENTIAL_OWNER_ALIASES"]) {
    for (const value of ["shared", "shared:", "shared:group,shared:other", "shared:group,", "shared:bad/group"]) {
      expect(projectRegistryDaemonConfigFromEnv({ ...base, [name]: value }).success).toBe(false)
    }
  }
})

describe("write-all identities configuration", () => {
  test("parses unique valid identities and defaults to no writers", () => {
    const base = { PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" }
    expect(projectRegistryDaemonConfigFromEnv(base)).toMatchObject({ success: true, data: { writeAllIdentities: [] } })
    expect(
      projectRegistryDaemonConfigFromEnv({ ...base, PROJECT_REGISTRY_WRITE_ALL_IDENTITIES: " projects , writer " }),
    ).toMatchObject({ success: true, data: { writeAllIdentities: ["projects", "writer"] } })
    for (const value of ["projects,projects", "bad name"]) {
      expect(
        projectRegistryDaemonConfigFromEnv({ ...base, PROJECT_REGISTRY_WRITE_ALL_IDENTITIES: value }).success,
      ).toBe(false)
    }
  })
})

describe("read-all identities configuration", () => {
  test("defaults to an empty list and parses a comma list", () => {
    const base = { PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" }
    expect(projectRegistryDaemonConfigFromEnv(base)).toMatchObject({ success: true, data: { readAllIdentities: [] } })
    expect(
      projectRegistryDaemonConfigFromEnv({ ...base, PROJECT_REGISTRY_READ_ALL_IDENTITIES: " projects , reader " }),
    ).toMatchObject({ success: true, data: { readAllIdentities: ["projects", "reader"] } })
  })

  test("rejects duplicate and invalid identities", () => {
    const base = { PROJECT_REGISTRY_REPOSITORY_PATH: "/tmp/repo" }
    expect(
      projectRegistryDaemonConfigFromEnv({ ...base, PROJECT_REGISTRY_READ_ALL_IDENTITIES: "projects,projects" })
        .success,
    ).toBe(false)
    expect(
      projectRegistryDaemonConfigFromEnv({ ...base, PROJECT_REGISTRY_READ_ALL_IDENTITIES: "bad name" }).success,
    ).toBe(false)
  })
})
