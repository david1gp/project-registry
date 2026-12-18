import { createResultError, type Result } from "#result"
import { caddyConfigOptionsFromEnv } from "../caddy/caddyConfigOptionsFromEnv.js"
import type { DevRoot } from "../dev/DevRoot.js"
import { devRootsParse } from "../dev/devRootsParse.js"
import type { ProjectRegistryDaemonConfig } from "./ProjectRegistryDaemonConfig.js"
import { projectRegistryDaemonConfigValidate } from "./projectRegistryDaemonConfigValidate.js"

type Environment = Record<string, string | undefined>

function environmentInteger(environment: Environment, name: string): number | undefined {
  const value = environment[name]
  if (value === undefined || value.trim() === "") return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : Number.NaN
}

function environmentBoolean(environment: Environment, name: string): boolean | undefined {
  const value = environment[name]?.trim().toLowerCase()
  if (value === undefined || value === "") return undefined
  if (["1", "true", "yes", "on", "auto", "enabled"].includes(value)) return true
  if (["0", "false", "no", "off", "never", "disabled"].includes(value)) return false
  return undefined
}

function environmentList<K extends string>(
  environment: Environment,
  name: string,
  key: K,
): Partial<Record<K, string[]>> {
  const value = environment[name]?.trim()
  if (value === undefined || value === "") return {}
  return {
    [key]: value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  } as Partial<Record<K, string[]>>
}

function environmentTrimmed<K extends string>(
  environment: Environment,
  name: string,
  key: K,
): Partial<Record<K, string>> {
  const value = environment[name]?.trim()
  if (value === undefined || value === "") return {}
  return { [key]: value } as Partial<Record<K, string>>
}

export function projectRegistryDaemonConfigFromEnv(
  environment: unknown = Bun.env,
): Result<ProjectRegistryDaemonConfig> {
  const op = "projectRegistryDaemonConfigFromEnv"
  try {
    if (!environment || typeof environment !== "object" || Array.isArray(environment)) {
      return createResultError(op, "invalid daemon environment")
    }
    const values = environment as Environment
    const names = [
      "PROJECT_REGISTRY_REPOSITORY_PATH",
      "PROJECT_REGISTRY_DOCS_DIRECTORY",
      "PROJECT_REGISTRY_WIKI_ROOT",
      "XDG_DATA_HOME",
      "PROJECT_REGISTRY_MODE",
      "PROJECT_REGISTRY_LOCAL_DOMAINS_ENABLED",
      "PROJECT_REGISTRY_LOCAL_MKCERT_BINARY",
      "PROJECT_REGISTRY_LOCAL_CERTIFICATES_STATE_DIRECTORY",
      "PROJECT_REGISTRY_LOCAL_HOSTS_FILE",
      "PROJECT_REGISTRY_REPOSITORY_BRANCH",
      "PROJECT_REGISTRY_USERS",
      "PROJECT_REGISTRY_SHARED_OWNERS",
      "PROJECT_REGISTRY_READ_ALL_IDENTITIES",
      "PROJECT_REGISTRY_WRITE_ALL_IDENTITIES",
      "PROJECT_REGISTRY_CREDENTIAL_OWNER_ALIASES",
      "PROJECT_REGISTRY_DEFAULT_USER_DOMAINS",
      "PROJECT_REGISTRY_DOCS_PUBLISHERS",
      "PROJECT_REGISTRY_SOCKET_DIRECTORY",
      "PROJECT_REGISTRY_WEB_HOST",
      "PROJECT_REGISTRY_CADDY_BINARY",
      "PROJECT_REGISTRY_CADDY_ADMIN_URL",
      "PROJECT_REGISTRY_CADDY_BASE_CONFIG_PATH",
      "PROJECT_REGISTRY_CADDY_TLS_PROTOCOL_MIN",
      "CADDY_USER",
      "CADDY_GROUP",
      "PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT",
      "PROJECT_REGISTRY_HTTPS_LISTENER",
      "PROJECT_REGISTRY_CADDY_INSTANCES",
      "ZITADEL_ISSUER",
      "ZITADEL_ORG_ID",
      "ZITADEL_PROJECT_ID",
      "ZITADEL_MANAGEMENT_TOKEN",
      "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_ISSUER",
      "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_TOKEN",
      "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS",
      "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES",
      "PROJECT_REGISTRY_PORT_FROM",
      "PROJECT_REGISTRY_PORT_TO",
      "PROJECT_REGISTRY_WEB_PORT",
      "PROJECT_REGISTRY_REGENERATION_INTERVAL_MS",
      "PROJECT_REGISTRY_USER_REFRESH_INTERVAL_MS",
      "PROJECT_REGISTRY_VALIDATION_TIMEOUT_MS",
      "PROJECT_REGISTRY_LOAD_TIMEOUT_MS",
      "PROJECT_REGISTRY_SHUTDOWN_TIMEOUT_MS",
      "PROJECT_REGISTRY_SESSION_MAX_AGE_SECONDS",
      "PROJECT_REGISTRY_SESSION_MAX_ENTRIES",
      "PROJECT_REGISTRY_GIT_PUSH",
      "PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG",
      "SERVER_IP",
      "PROJECT_REGISTRY_SERVER_IP_CACHE_PATH",
      "PROJECT_REGISTRY_SERVER_IP_DISCOVERY_TIMEOUT_MS",
      "PROJECT_REGISTRY_CLOUDFLARE_CREDENTIALS_DIR",
      "PROJECT_REGISTRY_CLOUDFLARE_DNS_ENABLED",
      "PROJECT_REGISTRY_DEV_ENABLED",
      "PROJECT_REGISTRY_DEV_EXPIRY_ENABLED",
      "PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED",
      "PROJECT_REGISTRY_DEV_TTL_MS",
      "PROJECT_REGISTRY_DEV_PROJECTS_ROOT",
      "PROJECT_REGISTRY_DEV_ROOTS",
      "PROJECT_REGISTRY_DEV_HEALTH_TIMEOUT_MS",
      "PROJECT_REGISTRY_SERVICES_ENABLED",
      "PROJECT_REGISTRY_SERVICES_USER",
      "PROJECT_REGISTRY_SERVICES_GROUP",
      "PROJECT_REGISTRY_SERVICES_HOME",
      "PROJECT_REGISTRY_SERVICES_ROOT",
      "PROJECT_REGISTRY_SERVICES_ALLOWED_USERS",
      "PROJECT_REGISTRY_SERVICES_SLICE",
      "PROJECT_REGISTRY_SERVICES_UNIT_DIR",
      "PROJECT_REGISTRY_SERVICES_PATH",
      "PROJECT_REGISTRY_SERVICES_AUDIT_LOG",
      "PROJECT_REGISTRY_PRIVATE_DNS_ENABLED",
      "PROJECT_REGISTRY_PRIVATE_DNS_TAILNET",
      "PROJECT_REGISTRY_PRIVATE_DNS_NODE_ADDRESS",
      "PROJECT_REGISTRY_PRIVATE_DNS_API_BASE",
      "PROJECT_REGISTRY_PRIVATE_DNS_DNSMASQ_CONFIG",
      "PROJECT_REGISTRY_PRIVATE_DNS_RESOLVER_UNIT",
      "PROJECT_REGISTRY_PRIVATE_DNS_UPSTREAMS",
      "PROJECT_REGISTRY_PRIVATE_DNS_CREDENTIALS_DIR",
      "PROJECT_REGISTRY_PRIVATE_DNS_GRANDFATHERED_HOSTS",
      "PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES",
      "PROJECT_REGISTRY_PRIVATE_DNS_PUBLIC_PASSTHROUGHS",
      "PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS",
      "PROJECT_REGISTRY_ZONE_GUARD_ZONES",
      "PROJECT_REGISTRY_ZONE_GUARD_ALLOWED_HOSTS",
      "PROJECT_REGISTRY_ZONE_GUARD_REPORT_ONLY_HOSTS",
      "PROJECT_REGISTRY_ZONE_GUARD_OPERATORS",
    ]
    for (const name of names) {
      const value = values[name]
      if (value !== undefined && typeof value !== "string") return createResultError(op, `${name} must be a string`)
    }

    const repositoryPath = values.PROJECT_REGISTRY_REPOSITORY_PATH
    if (repositoryPath === undefined || repositoryPath.trim() === "") {
      return createResultError(op, "PROJECT_REGISTRY_REPOSITORY_PATH is required")
    }

    const mode = values.PROJECT_REGISTRY_MODE ?? "root"
    if (mode !== "root" && mode !== "user") {
      return createResultError(op, "PROJECT_REGISTRY_MODE must be 'root' or 'user'")
    }
    const home = values.HOME?.trim()
    const runtimeDirectory = values.XDG_RUNTIME_DIR?.trim()
    const stateDirectory = values.XDG_STATE_HOME?.trim() || (home ? `${home}/.local/state` : undefined)
    const dataDirectory = values.XDG_DATA_HOME?.trim() || (home ? `${home}/.local/share` : undefined)
    const configDirectory = values.XDG_CONFIG_HOME?.trim() || (home ? `${home}/.config` : undefined)
    const username = values.USER?.trim()
    if (mode === "user" && !username) {
      return createResultError(op, "USER is required in user mode")
    }
    if (mode === "user" && (runtimeDirectory === undefined || !runtimeDirectory.startsWith("/"))) {
      return createResultError(op, "XDG_RUNTIME_DIR must be an absolute path in user mode")
    }

    const oidcR = caddyConfigOptionsFromEnv(values)
    if (!oidcR.success) return oidcR
    const portFrom = environmentInteger(values, "PROJECT_REGISTRY_PORT_FROM")
    const portTo = environmentInteger(values, "PROJECT_REGISTRY_PORT_TO")
    const webPort = environmentInteger(values, "PROJECT_REGISTRY_WEB_PORT")
    const regenerationIntervalMs = environmentInteger(values, "PROJECT_REGISTRY_REGENERATION_INTERVAL_MS")
    const userRefreshIntervalMs = environmentInteger(values, "PROJECT_REGISTRY_USER_REFRESH_INTERVAL_MS")
    const validationTimeoutMs = environmentInteger(values, "PROJECT_REGISTRY_VALIDATION_TIMEOUT_MS")
    const loadTimeoutMs = environmentInteger(values, "PROJECT_REGISTRY_LOAD_TIMEOUT_MS")
    const shutdownTimeoutMs = environmentInteger(values, "PROJECT_REGISTRY_SHUTDOWN_TIMEOUT_MS")
    const serverIpDiscoveryTimeoutMs = environmentInteger(values, "PROJECT_REGISTRY_SERVER_IP_DISCOVERY_TIMEOUT_MS")
    const sessionMaxAgeSeconds = environmentInteger(values, "PROJECT_REGISTRY_SESSION_MAX_AGE_SECONDS")
    const sessionMaxEntries = environmentInteger(values, "PROJECT_REGISTRY_SESSION_MAX_ENTRIES")
    const devHealthTimeoutMs = environmentInteger(values, "PROJECT_REGISTRY_DEV_HEALTH_TIMEOUT_MS")
    const gitPush = environmentBoolean(values, "PROJECT_REGISTRY_GIT_PUSH")
    const initializeFromGeneratedConfig = environmentBoolean(
      values,
      "PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG",
    )
    const cloudflareDnsEnabled = environmentBoolean(values, "PROJECT_REGISTRY_CLOUDFLARE_DNS_ENABLED")
    const devEnabled = environmentBoolean(values, "PROJECT_REGISTRY_DEV_ENABLED")
    // The old idle-expiry name stays readable only while the new toggle is
    // unset; an explicitly set new toggle always wins.
    const devExpiryEnabled =
      values.PROJECT_REGISTRY_DEV_EXPIRY_ENABLED === undefined
        ? environmentBoolean(values, "PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED")
        : environmentBoolean(values, "PROJECT_REGISTRY_DEV_EXPIRY_ENABLED")
    const devTtlMs = environmentInteger(values, "PROJECT_REGISTRY_DEV_TTL_MS")
    const servicesEnabled = environmentBoolean(values, "PROJECT_REGISTRY_SERVICES_ENABLED")
    const privateDnsEnabled = environmentBoolean(values, "PROJECT_REGISTRY_PRIVATE_DNS_ENABLED")
    const localDomainsEnabled = environmentBoolean(values, "PROJECT_REGISTRY_LOCAL_DOMAINS_ENABLED")
    let defaultUserDomains: unknown
    const defaultUserDomainsValue = values.PROJECT_REGISTRY_DEFAULT_USER_DOMAINS?.trim()
    if (defaultUserDomainsValue !== undefined && defaultUserDomainsValue !== "") {
      try {
        defaultUserDomains = JSON.parse(defaultUserDomainsValue)
      } catch {
        return createResultError(op, "PROJECT_REGISTRY_DEFAULT_USER_DOMAINS must be valid JSON")
      }
    }
    let docsPublishers: unknown
    const docsPublishersValue = values.PROJECT_REGISTRY_DOCS_PUBLISHERS?.trim()
    if (docsPublishersValue !== undefined && docsPublishersValue !== "") {
      try {
        docsPublishers = JSON.parse(docsPublishersValue)
      } catch {
        return createResultError(op, "PROJECT_REGISTRY_DOCS_PUBLISHERS must be valid JSON")
      }
      if (docsPublishers === null || typeof docsPublishers !== "object" || Array.isArray(docsPublishers)) {
        return createResultError(op, "PROJECT_REGISTRY_DOCS_PUBLISHERS must be a JSON object")
      }
    }
    let caddyInstances: unknown
    const caddyInstancesValue = values.PROJECT_REGISTRY_CADDY_INSTANCES?.trim()
    if (caddyInstancesValue !== undefined && caddyInstancesValue !== "") {
      try {
        caddyInstances = JSON.parse(caddyInstancesValue)
      } catch {
        return createResultError(op, "PROJECT_REGISTRY_CADDY_INSTANCES must be valid JSON")
      }
    }
    const caddyAccessLogRoot =
      values.PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT?.trim() === ""
        ? undefined
        : values.PROJECT_REGISTRY_CADDY_ACCESS_LOG_ROOT
    const wikiRoot = values.PROJECT_REGISTRY_WIKI_ROOT?.trim() || undefined
    const caddyUser = values.CADDY_USER?.trim() === "" ? undefined : values.CADDY_USER
    const caddyGroup = values.CADDY_GROUP?.trim() === "" ? undefined : values.CADDY_GROUP
    const zitadelIssuer = values.ZITADEL_ISSUER?.trim() || oidcR.data.oidc?.issuer
    const zitadelValues = [
      values.ZITADEL_ISSUER,
      values.ZITADEL_ORG_ID,
      values.ZITADEL_PROJECT_ID,
      values.ZITADEL_MANAGEMENT_TOKEN,
    ]
    const zitadelConfigured = zitadelValues.some((value) => value !== undefined && value.trim() !== "")
    const claimIssuer = values.PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_ISSUER?.trim() || zitadelIssuer
    const claimToken = values.PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_TOKEN
    const claimSubjectsValue = values.PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS
    const claimMaxAgeValue = values.PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES
    const claimConfigured = [
      values.PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_ISSUER,
      claimToken,
      claimSubjectsValue,
      claimMaxAgeValue,
    ].some((value) => value !== undefined)
    const claimSubjects: Record<string, { orgId: string; subjectId: string }> = Object.create(null)
    if (claimConfigured) {
      if (!claimToken?.trim() || !claimSubjectsValue?.trim() || !claimIssuer) {
        return createResultError(op, "owner claim requires ZITADEL_ISSUER, token and subjects")
      }
      for (const entry of claimSubjectsValue.split(",")) {
        const match = /^\s*([^=\s]+)\s*=\s*([^:\s]+)\s*:\s*([^:\s]+)\s*$/.exec(entry)
        if (!match || Object.hasOwn(claimSubjects, match[1]!)) {
          return createResultError(
            op,
            "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_SUBJECTS contains an invalid or duplicate mapping",
          )
        }
        claimSubjects[match[1]!] = { orgId: match[2]!, subjectId: match[3]! }
      }
      if (claimMaxAgeValue !== undefined && claimMaxAgeValue.trim() === "") {
        return createResultError(op, "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES must be a positive integer")
      }
    }

    const numericValues = [
      portFrom,
      portTo,
      webPort,
      regenerationIntervalMs,
      userRefreshIntervalMs,
      validationTimeoutMs,
      loadTimeoutMs,
      shutdownTimeoutMs,
      sessionMaxAgeSeconds,
      sessionMaxEntries,
      serverIpDiscoveryTimeoutMs,
      devHealthTimeoutMs,
    ]
    const devTtlMsInvalid =
      devTtlMs !== undefined && (!Number.isSafeInteger(devTtlMs) || devTtlMs <= 0 || devTtlMs > 86_400_000)
    if (
      numericValues.some((value) => Number.isNaN(value)) ||
      devTtlMsInvalid ||
      (values.PROJECT_REGISTRY_GIT_PUSH !== undefined && gitPush === undefined) ||
      (values.PROJECT_REGISTRY_CADDY_INITIALIZE_FROM_GENERATED_CONFIG !== undefined &&
        initializeFromGeneratedConfig === undefined) ||
      (values.PROJECT_REGISTRY_CLOUDFLARE_DNS_ENABLED !== undefined && cloudflareDnsEnabled === undefined) ||
      (values.PROJECT_REGISTRY_DEV_ENABLED !== undefined && devEnabled === undefined) ||
      (values.PROJECT_REGISTRY_DEV_EXPIRY_ENABLED !== undefined && devExpiryEnabled === undefined) ||
      (values.PROJECT_REGISTRY_DEV_EXPIRY_ENABLED === undefined &&
        values.PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED !== undefined &&
        devExpiryEnabled === undefined) ||
      (values.PROJECT_REGISTRY_SERVICES_ENABLED !== undefined && servicesEnabled === undefined) ||
      (values.PROJECT_REGISTRY_PRIVATE_DNS_ENABLED !== undefined && privateDnsEnabled === undefined) ||
      (values.PROJECT_REGISTRY_LOCAL_DOMAINS_ENABLED !== undefined && localDomainsEnabled === undefined)
    ) {
      return createResultError(op, "daemon environment contains an invalid number or boolean")
    }

    const privateDnsUpstreamsValue = values.PROJECT_REGISTRY_PRIVATE_DNS_UPSTREAMS?.trim()
    let privateDnsUpstreams: string[] | undefined
    if (privateDnsUpstreamsValue !== undefined && privateDnsUpstreamsValue !== "") {
      privateDnsUpstreams = privateDnsUpstreamsValue
        .split(",")
        .map((upstream) => upstream.trim())
        .filter(Boolean)
    }

    // PROJECT_REGISTRY_DEV_ROOTS (e.g. `/projects:leo,david,tim,mit`) wins;
    // the legacy single PROJECT_REGISTRY_DEV_PROJECTS_ROOT allows every user.
    const devRootsValue = values.PROJECT_REGISTRY_DEV_ROOTS?.trim()
    let devRoots: DevRoot[] | undefined
    if (devRootsValue !== undefined && devRootsValue !== "") {
      const rootsR = devRootsParse(devRootsValue)
      if (!rootsR.success) return createResultError(op, `PROJECT_REGISTRY_DEV_ROOTS is invalid: ${rootsR.errorMessage}`)
      devRoots = rootsR.data
    }

    const privateDnsWildcardZonesValue = values.PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES?.trim()
    const privateDnsWildcardZones =
      privateDnsWildcardZonesValue === undefined || privateDnsWildcardZonesValue === ""
        ? undefined
        : privateDnsWildcardZonesValue
            .split(",")
            .map((zone) => zone.trim().toLowerCase())
            .filter(Boolean)

    const privateDnsPassthroughsValue = values.PROJECT_REGISTRY_PRIVATE_DNS_PUBLIC_PASSTHROUGHS?.trim()
    const privateDnsPassthroughs =
      privateDnsPassthroughsValue === undefined || privateDnsPassthroughsValue === ""
        ? undefined
        : privateDnsPassthroughsValue
            .split(",")
            .map((hostname) => hostname.trim().toLowerCase())
            .filter(Boolean)

    // `host=tailnet-ip` pairs, comma-separated (e.g. `voices.wonder1.de=100.119.226.10`).
    const privateDnsStaticRecordsValue = values.PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS?.trim()
    let privateDnsStaticRecords: { hostname: string; address: string }[] | undefined
    if (privateDnsStaticRecordsValue !== undefined && privateDnsStaticRecordsValue !== "") {
      privateDnsStaticRecords = []
      for (const entry of privateDnsStaticRecordsValue.split(",")) {
        if (entry.trim() === "") continue
        const [hostname, address, ...rest] = entry.split("=").map((part) => part.trim())
        if (!hostname || !address || rest.length > 0) {
          return createResultError(
            op,
            `PROJECT_REGISTRY_PRIVATE_DNS_STATIC_RECORDS entry ${JSON.stringify(entry)} must be host=address`,
          )
        }
        privateDnsStaticRecords.push({ hostname: hostname.toLowerCase(), address })
      }
    }

    const privateDnsGrandfatheredValue = values.PROJECT_REGISTRY_PRIVATE_DNS_GRANDFATHERED_HOSTS?.trim()
    let privateDnsGrandfathered: string[] | undefined
    if (privateDnsGrandfatheredValue !== undefined && privateDnsGrandfatheredValue !== "") {
      privateDnsGrandfathered = privateDnsGrandfatheredValue
        .split(",")
        .map((hostname) => hostname.trim())
        .filter(Boolean)
    }

    const mappings: Record<string, Record<string, string>> = {}
    for (const name of ["PROJECT_REGISTRY_SHARED_OWNERS", "PROJECT_REGISTRY_CREDENTIAL_OWNER_ALIASES"]) {
      const result: Record<string, string> = Object.create(null)
      const value = values[name]?.trim()
      if (value) {
        for (const pair of value.split(",")) {
          const parts = pair.split(":").map((part) => part.trim())
          if (parts.length !== 2 || !parts[0] || !parts[1] || Object.hasOwn(result, parts[0])) {
            return createResultError(op, `${name} must contain unique owner:value pairs`)
          }
          result[parts[0]] = parts[1]
        }
      }
      mappings[name] = result
    }

    const readAllValue = values.PROJECT_REGISTRY_READ_ALL_IDENTITIES?.trim()
    const readAllIdentities =
      readAllValue === undefined || readAllValue === ""
        ? []
        : readAllValue
            .split(",")
            .map((identity) => identity.trim())
            .filter(Boolean)

    const writeAllIdentities = (values.PROJECT_REGISTRY_WRITE_ALL_IDENTITIES ?? "")
      .split(",")
      .map((identity) => identity.trim())
      .filter(Boolean)

    return projectRegistryDaemonConfigValidate({
      sharedOwners: mappings.PROJECT_REGISTRY_SHARED_OWNERS,
      readAllIdentities,
      writeAllIdentities,
      credentialOwnerAliases: mappings.PROJECT_REGISTRY_CREDENTIAL_OWNER_ALIASES,
      mode,
      ...(localDomainsEnabled === true
        ? {
            localDomains: {
              mkcertBinary: values.PROJECT_REGISTRY_LOCAL_MKCERT_BINARY,
              stateDirectory: values.PROJECT_REGISTRY_LOCAL_CERTIFICATES_STATE_DIRECTORY,
              hostsFilePath: values.PROJECT_REGISTRY_LOCAL_HOSTS_FILE,
            },
          }
        : {}),
      repositoryPath,
      docsPublicationDirectory:
        values.PROJECT_REGISTRY_DOCS_DIRECTORY?.trim() ||
        (mode === "user" && dataDirectory
          ? `${dataDirectory}/project-registry/docs`
          : "/var/lib/project-registry-docs"),
      repositoryBranch: values.PROJECT_REGISTRY_REPOSITORY_BRANCH,
      ...(wikiRoot === undefined ? {} : { wikiRoot }),
      mappedUsers: (values.PROJECT_REGISTRY_USERS ?? (mode === "user" ? username : undefined))
        ?.split(",")
        .map((user) => user.trim())
        .filter(Boolean),
      ...(defaultUserDomains === undefined ? {} : { defaultUserDomains }),
      ...(docsPublishers === undefined ? {} : { docsPublishers }),
      socketDirectory:
        values.PROJECT_REGISTRY_SOCKET_DIRECTORY ??
        (mode === "user" ? `${runtimeDirectory}/project-registry` : undefined),
      webListener: {
        hostname: values.PROJECT_REGISTRY_WEB_HOST ?? "127.0.0.1",
        port: webPort ?? 8080,
      },
      caddyBinary: values.PROJECT_REGISTRY_CADDY_BINARY,
      caddyAdminUrl: values.PROJECT_REGISTRY_CADDY_ADMIN_URL,
      caddyBaseConfigPath: values.PROJECT_REGISTRY_CADDY_BASE_CONFIG_PATH,
      caddyTlsProtocolMin: values.PROJECT_REGISTRY_CADDY_TLS_PROTOCOL_MIN,
      caddyUser,
      caddyGroup,
      caddyAccessLogRoot,
      httpsListener: values.PROJECT_REGISTRY_HTTPS_LISTENER,
      caddyInstances,
      oidc: oidcR.data.oidc,
      ...(claimConfigured
        ? {
            ownerClaim: {
              issuer: claimIssuer,
              token: claimToken,
              subjects: claimSubjects,
              maxAgeMinutes: environmentInteger(values, "PROJECT_REGISTRY_ZITADEL_OWNER_CLAIM_MAX_AGE_MINUTES") ?? 30,
            },
          }
        : {}),
      ...(zitadelConfigured
        ? {
            zitadel: {
              issuer: zitadelIssuer,
              orgId: values.ZITADEL_ORG_ID,
              projectId: values.ZITADEL_PROJECT_ID,
              serviceToken: values.ZITADEL_MANAGEMENT_TOKEN,
            },
          }
        : {}),
      session: {
        ...(sessionMaxAgeSeconds === undefined ? {} : { maxAgeSeconds: sessionMaxAgeSeconds }),
        ...(sessionMaxEntries === undefined ? {} : { maxEntries: sessionMaxEntries }),
      },
      portRange: { from: portFrom ?? 3000, to: portTo ?? 3999 },
      gitPush,
      regenerationIntervalMs,
      userRefreshIntervalMs,
      validationTimeoutMs,
      loadTimeoutMs,
      shutdownTimeoutMs,
      initializeFromGeneratedConfig,
      serverIp: values.SERVER_IP?.trim() || undefined,
      serverIpCachePath:
        values.PROJECT_REGISTRY_SERVER_IP_CACHE_PATH?.trim() ||
        (mode === "user" && stateDirectory ? `${stateDirectory}/project-registry/server-ip` : undefined),
      serverIpDiscoveryTimeoutMs,
      dev: {
        // Deliberately inverted from this file's default-on idiom
        // (cloudflareDns above): dev verbs stay dark until the cutover.
        enabled: devEnabled === true,
        ...(devExpiryEnabled === undefined ? {} : { expiryEnabled: devExpiryEnabled }),
        ...(devTtlMs === undefined ? {} : { defaultTtlMs: devTtlMs }),
        ...(values.PROJECT_REGISTRY_DEV_PROJECTS_ROOT?.trim()
          ? { projectsRoot: values.PROJECT_REGISTRY_DEV_PROJECTS_ROOT.trim() }
          : {}),
        ...(devRoots === undefined ? {} : { roots: devRoots }),
        ...(devHealthTimeoutMs === undefined ? {} : { healthTimeoutMs: devHealthTimeoutMs }),
      },
      services: {
        // Dark by default like dev: no unit file is written until enabled.
        enabled: servicesEnabled === true,
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_USER", "user"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_GROUP", "group"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_HOME", "homeDirectory"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_ROOT", "projectsRoot"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_SLICE", "slice"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_UNIT_DIR", "unitDirectory"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_PATH", "pathValue"),
        ...environmentTrimmed(values, "PROJECT_REGISTRY_SERVICES_AUDIT_LOG", "auditLogPath"),
        ...(values.PROJECT_REGISTRY_SERVICES_ALLOWED_USERS?.trim()
          ? {
              allowedUsers: values.PROJECT_REGISTRY_SERVICES_ALLOWED_USERS.split(",")
                .map((user) => user.trim())
                .filter(Boolean),
            }
          : {}),
      },
      cloudflareDns: {
        enabled: cloudflareDnsEnabled !== false,
        ...(!values.PROJECT_REGISTRY_CLOUDFLARE_CREDENTIALS_DIR?.trim()
          ? mode === "user" && configDirectory
            ? { credentialsDirectory: `${configDirectory}/project-registry/cloudflare` }
            : {}
          : { credentialsDirectory: values.PROJECT_REGISTRY_CLOUDFLARE_CREDENTIALS_DIR?.trim() }),
      },
      privateDns: {
        // Disabled by default until the Phase 1 admin bulk import converges
        // the resolver, split-DNS, and TLS for the migrated scopes.
        enabled: privateDnsEnabled === true,
        ...(values.PROJECT_REGISTRY_PRIVATE_DNS_TAILNET?.trim()
          ? { tailnet: values.PROJECT_REGISTRY_PRIVATE_DNS_TAILNET.trim() }
          : {}),
        ...(values.PROJECT_REGISTRY_PRIVATE_DNS_NODE_ADDRESS?.trim()
          ? { nodeAddress: values.PROJECT_REGISTRY_PRIVATE_DNS_NODE_ADDRESS.trim() }
          : {}),
        ...(values.PROJECT_REGISTRY_PRIVATE_DNS_API_BASE?.trim()
          ? { apiBaseUrl: values.PROJECT_REGISTRY_PRIVATE_DNS_API_BASE.trim() }
          : {}),
        ...(!values.PROJECT_REGISTRY_PRIVATE_DNS_DNSMASQ_CONFIG?.trim()
          ? mode === "user" && configDirectory
            ? { dnsmasqConfigPath: `${configDirectory}/project-registry/private-dnsmasq.conf` }
            : {}
          : { dnsmasqConfigPath: values.PROJECT_REGISTRY_PRIVATE_DNS_DNSMASQ_CONFIG.trim() }),
        ...(values.PROJECT_REGISTRY_PRIVATE_DNS_RESOLVER_UNIT?.trim()
          ? { resolverUnit: values.PROJECT_REGISTRY_PRIVATE_DNS_RESOLVER_UNIT.trim() }
          : {}),
        ...(privateDnsUpstreams === undefined ? {} : { upstreamResolvers: privateDnsUpstreams }),
        ...(privateDnsGrandfathered === undefined ? {} : { grandfatheredHostnames: privateDnsGrandfathered }),
        ...(privateDnsWildcardZones === undefined ? {} : { wildcardZones: privateDnsWildcardZones }),
        ...(privateDnsPassthroughs === undefined ? {} : { publicPassthroughs: privateDnsPassthroughs }),
        ...(privateDnsStaticRecords === undefined ? {} : { staticRecords: privateDnsStaticRecords }),
        ...(!values.PROJECT_REGISTRY_PRIVATE_DNS_CREDENTIALS_DIR?.trim()
          ? mode === "user" && configDirectory
            ? { credentialsDirectory: `${configDirectory}/project-registry/tailscale` }
            : {}
          : { credentialsDirectory: values.PROJECT_REGISTRY_PRIVATE_DNS_CREDENTIALS_DIR?.trim() }),
      },
      zoneGuard: {
        ...environmentList(values, "PROJECT_REGISTRY_ZONE_GUARD_ZONES", "zones"),
        ...environmentList(values, "PROJECT_REGISTRY_ZONE_GUARD_ALLOWED_HOSTS", "allowedHostnames"),
        ...environmentList(values, "PROJECT_REGISTRY_ZONE_GUARD_REPORT_ONLY_HOSTS", "reportOnlyHostnames"),
        ...environmentList(values, "PROJECT_REGISTRY_ZONE_GUARD_OPERATORS", "operators"),
      },
    })
  } catch (error) {
    return createResultError(op, error instanceof Error ? error.message : "invalid daemon environment")
  }
}
