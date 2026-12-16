import { isIP } from "node:net"
import * as a from "valibot"
import { projectAccessLogRootSchema } from "../access-log/projectAccessLogRootSchema.js"
import { caddyConfigOptionsSchema } from "../caddy/caddyConfigOptionsSchema.js"
import { caddyInstanceConfigSchema } from "../caddy/caddyInstanceConfigSchema.js"
import { localDomainsOptionsSchema } from "../local-domains/localDomainsOptionsSchema.js"
import { projectTailscaleZonePolicy } from "../project/projectTailscaleZonePolicy.js"
import { tailscaleAddressIsTailnet } from "../tailscale/tailscaleAddressIsTailnet.js"
import { tailscaleGrandfatheredHostnamesNormalize } from "../tailscale/tailscaleGrandfatheredHostnamesNormalize.js"
import { tailscaleHostnameNormalize } from "../tailscale/tailscaleHostnameNormalize.js"

const loopbackHostnameSchema = a.union([a.literal("127.0.0.1"), a.literal("::1")])

const portSchema = a.pipe(
  a.number(),
  a.integer("port must be an integer"),
  a.minValue(1, "port must be between 1 and 65535"),
  a.maxValue(65535, "port must be between 1 and 65535"),
)

const durationSchema = a.pipe(
  a.number(),
  a.integer("duration must be an integer"),
  a.minValue(1, "duration must be positive"),
)

const usernameSchema = a.pipe(
  a.string(),
  a.maxLength(255, "mapped user name is too long"),
  a.regex(/^[A-Za-z_][A-Za-z0-9_.-]*\$?$/, "mapped user name is invalid"),
)

const absolutePathSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.check((value) => value.startsWith("/"), "path must be absolute"),
  a.check((value) => !value.includes("\0"), "path must not contain NUL bytes"),
)

const branchSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.check(
    (value) =>
      !value.startsWith("-") &&
      [...value].every((character) => {
        const codePoint = character.codePointAt(0)
        return codePoint !== undefined && codePoint > 0x20 && codePoint !== 0x7f
      }),
    "repository branch is invalid",
  ),
)

const httpsListenerSchema = a.pipe(
  a.string(),
  a.regex(/^:\d+$/, "HTTPS listener must use the :<port> form"),
  a.check((value) => {
    const port = Number(value.slice(1))
    return Number.isInteger(port) && port >= 1 && port <= 65535
  }, "HTTPS listener port must be between 1 and 65535"),
)

const portRangeSchema = a.strictObject({
  from: portSchema,
  to: portSchema,
})

const boundedIdentityValueSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.maxLength(256),
  a.check((value) => value.trim() === value, "identity value must not be padded"),
  a.check(
    (value) => [...value].every((character) => character.charCodeAt(0) > 0x1f && character.charCodeAt(0) !== 0x7f),
    "identity value is invalid",
  ),
)

const caddyServiceIdentitySchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.maxLength(256),
  a.check((value) => value !== "0", "Caddy service identity must not be numeric root"),
  a.regex(/^(?:[0-9]+|[A-Za-z_][A-Za-z0-9_.@-]*\$?)$/, "Caddy service identity is invalid"),
)

const identityIssuerSchema = a.pipe(
  a.string(),
  a.maxLength(2048),
  a.check((value) => {
    try {
      const url = new URL(value)
      return (
        url.protocol === "https:" &&
        url.username.length === 0 &&
        url.password.length === 0 &&
        url.hash.length === 0 &&
        url.search.length === 0 &&
        url.pathname === "/" &&
        url.origin === value
      )
    } catch {
      return false
    }
  }, "Zitadel issuer must be an exact HTTPS origin"),
)

const serviceTokenSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.maxLength(8192),
  a.check((value) => value.trim() === value, "service token must not be padded"),
  a.check(
    (value) => [...value].every((character) => character.charCodeAt(0) > 0x1f && character.charCodeAt(0) !== 0x7f),
    "service token is invalid",
  ),
)

const sessionMaxAgeSchema = a.pipe(
  a.number(),
  a.integer("session lifetime must be an integer"),
  a.minValue(1, "session lifetime must be positive"),
  a.maxValue(31_536_000, "session lifetime is too long"),
)

const sessionMaxEntriesSchema = a.pipe(
  a.number(),
  a.integer("session capacity must be an integer"),
  a.minValue(1, "session capacity must be positive"),
  a.maxValue(100_000, "session capacity is too large"),
)

const zitadelSchema = a.strictObject({
  issuer: identityIssuerSchema,
  orgId: boundedIdentityValueSchema,
  projectId: boundedIdentityValueSchema,
  serviceToken: serviceTokenSchema,
})

const ownerClaimSchema = a.strictObject({
  issuer: identityIssuerSchema,
  token: serviceTokenSchema,
  subjects: a.pipe(
    a.record(
      usernameSchema,
      a.strictObject({ orgId: boundedIdentityValueSchema, subjectId: boundedIdentityValueSchema }),
    ),
    a.check((value) => Object.keys(value).length > 0, "owner claim subjects must not be empty"),
  ),
  maxAgeMinutes: a.pipe(a.number(), a.safeInteger(), a.minValue(1)),
})

const sessionSchema = a.strictObject({
  maxAgeSeconds: a.optional(sessionMaxAgeSchema),
  maxEntries: a.optional(sessionMaxEntriesSchema),
})

const serverIpSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.check((value) => isIP(value) !== 0, "SERVER_IP must be a valid IPv4 or IPv6 address"),
)

const cloudflareDnsSchema = a.strictObject({
  enabled: a.optional(a.boolean(), true),
  credentialsDirectory: a.optional(absolutePathSchema, "/etc/project-registry/cloudflare"),
})

const devRootSchema = a.strictObject({
  path: absolutePathSchema,
  users: a.optional(a.array(a.pipe(a.string(), a.regex(/^[A-Za-z_][A-Za-z0-9_.-]*\$?$/)))),
})

const devSchema = a.strictObject({
  enabled: a.optional(a.boolean(), false),
  expiryEnabled: a.optional(a.boolean(), true),
  defaultTtlMs: a.optional(a.pipe(a.number(), a.integer(), a.minValue(1), a.maxValue(86_400_000)), 14_400_000),
  projectsRoot: a.optional(absolutePathSchema),
  roots: a.optional(a.array(devRootSchema)),
  healthTimeoutMs: a.optional(a.pipe(a.number(), a.integer(), a.minValue(1_000), a.maxValue(600_000))),
})

const managedServiceIdentitySchema = a.pipe(a.string(), a.regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/))

// Registry-managed permanent services (`svc`). Disabled by default: no unit
// file is ever written or removed until PROJECT_REGISTRY_SERVICES_ENABLED.
const servicesSchema = a.strictObject({
  enabled: a.optional(a.boolean(), false),
  user: a.optional(managedServiceIdentitySchema, "projects"),
  group: a.optional(managedServiceIdentitySchema, "projects"),
  homeDirectory: a.optional(absolutePathSchema),
  projectsRoot: a.optional(absolutePathSchema, "/projects"),
  allowedUsers: a.optional(a.array(usernameSchema), ["leo", "david", "tim", "mit"]),
  slice: a.optional(a.pipe(a.string(), a.regex(/^[A-Za-z0-9_.-]+\.slice$/)), "projects.slice"),
  unitDirectory: a.optional(absolutePathSchema, "/etc/systemd/system"),
  pathValue: a.optional(
    a.pipe(a.string(), a.regex(/^\/[A-Za-z0-9_./-]*(?::\/[A-Za-z0-9_./-]*)*$/)),
    "/usr/local/bin:/usr/bin:/bin",
  ),
  auditLogPath: a.optional(absolutePathSchema, "/var/lib/project-registry/managed-services-audit.jsonl"),
})

const ipv4Schema = a.pipe(
  a.string(),
  a.minLength(1),
  a.check((value) => isIP(value) === 4, "address must be a valid IPv4 address"),
)

const tailscaleApiBaseUrlSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.check((value) => {
    try {
      const url = new URL(value)
      return (
        url.protocol === "https:" &&
        url.username.length === 0 &&
        url.password.length === 0 &&
        url.search.length === 0 &&
        url.hash.length === 0
      )
    } catch {
      return false
    }
  }, "Tailscale API URL must be an HTTPS URL without credentials, query, or fragment"),
)

const systemdUnitSchema = a.pipe(
  a.string(),
  a.minLength(1),
  a.maxLength(256),
  a.check(
    (value) => [...value].every((character) => character.charCodeAt(0) > 0x20 && character.charCodeAt(0) !== 0x7f),
    "systemd unit name is invalid",
  ),
  a.check((value) => !value.includes("/") && !value.includes("\0"), "systemd unit name is invalid"),
)

const grandfatheredHostnamesSchema = a.pipe(
  a.array(a.string()),
  a.check(
    (value) => tailscaleGrandfatheredHostnamesNormalize(value) !== undefined,
    "grandfathered hostnames must be exact private FQDNs",
  ),
)

const privateDnsSchema = a.strictObject({
  enabled: a.optional(a.boolean(), false),
  grandfatheredHostnames: a.optional(grandfatheredHostnamesSchema, []),
  tailnet: a.optional(boundedIdentityValueSchema),
  nodeAddress: a.optional(ipv4Schema),
  apiBaseUrl: a.optional(tailscaleApiBaseUrlSchema, "https://api.tailscale.com/api/v2"),
  dnsmasqConfigPath: a.optional(absolutePathSchema, "/etc/project-registry/private-dnsmasq.conf"),
  resolverUnit: a.optional(systemdUnitSchema, "wonder1-tailscale-private-dns"),
  upstreamResolvers: a.optional(a.pipe(a.array(ipv4Schema), a.minLength(1)), ["1.1.1.1", "8.8.8.8"]),
  credentialsDirectory: a.optional(absolutePathSchema, "/etc/project-registry/tailscale"),
  // Zones whose every subdomain answers with the node address on the private
  // resolver (covered private hostnames need no per-host record). Must be zones
  // from the Tailscale zone policy.
  wildcardZones: a.optional(
    a.array(
      a.pipe(
        a.string(),
        a.check(
          (zone) => Object.values(projectTailscaleZonePolicy).some((zones) => zones.includes(zone)),
          "private DNS wildcard zones must be zones from the Tailscale zone policy",
        ),
      ),
    ),
    [],
  ),
  // Exact public names outside the registry (e.g. R2 CNAMEs) that must keep
  // forwarding upstream when a wildcard zone covers them.
  publicPassthroughs: a.optional(grandfatheredHostnamesSchema, []),
  // Exact names served by other tailnet machines (e.g. contentoren-server),
  // answered with their tailnet address so no public record is needed.
  staticRecords: a.optional(
    a.array(
      a.strictObject({
        hostname: a.pipe(
          a.string(),
          a.check(
            (hostname) => tailscaleHostnameNormalize(hostname) !== undefined,
            "private DNS static record hostnames must be exact private FQDNs",
          ),
          a.check(
            (hostname) =>
              Object.values(projectTailscaleZonePolicy).some((zones) =>
                zones.some((zone) => hostname.toLowerCase().endsWith(`.${zone}`)),
              ),
            "private DNS static record hostnames must be in a Tailscale zone",
          ),
        ),
        address: a.pipe(
          a.string(),
          a.check(
            (address: string) => tailscaleAddressIsTailnet(address),
            "private DNS static record addresses must be tailnet IPv4 addresses",
          ),
        ),
      }),
    ),
    [],
  ),
})

const zoneGuardHostnameSchema = a.pipe(
  a.string(),
  a.trim(),
  a.toLowerCase(),
  a.regex(
    /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,
    "zone guard hostname is invalid",
  ),
)

const zoneGuardHostnamesSchema = a.pipe(
  a.array(zoneGuardHostnameSchema),
  a.transform((values) => [...new Set(values)]),
)

// Tailscale-only zone guard: zones whose hosts are never public, plus the
// public exceptions `zone audit` accepts (allowed) or only reports.
const zoneGuardSchema = a.strictObject({
  zones: a.optional(zoneGuardHostnamesSchema, ["wonder1.de"]),
  allowedHostnames: a.optional(zoneGuardHostnamesSchema, []),
  reportOnlyHostnames: a.optional(zoneGuardHostnamesSchema, []),
  operators: a.optional(
    a.pipe(
      a.array(usernameSchema),
      a.transform((values) => [...new Set(values)]),
    ),
    [],
  ),
})

export const projectRegistryDaemonConfigSchema = a.strictObject({
  mode: a.optional(a.picklist(["root", "user"]), "root"),
  localDomains: a.optional(localDomainsOptionsSchema),
  repositoryPath: absolutePathSchema,
  docsPublicationDirectory: a.optional(absolutePathSchema, "/var/lib/project-registry-docs"),
  wikiRoot: a.optional(absolutePathSchema),
  repositoryBranch: a.optional(branchSchema, "main"),
  mappedUsers: a.optional(
    a.pipe(
      a.array(usernameSchema),
      a.check((users) => new Set(users).size === users.length, "mapped users must be unique"),
    ),
    [],
  ),
  sharedOwners: a.optional(a.record(usernameSchema, usernameSchema), {}),
  readAllIdentities: a.optional(
    a.pipe(
      a.array(usernameSchema),
      a.check((users) => new Set(users).size === users.length, "read-all identities must be unique"),
    ),
    [],
  ),
  writeAllIdentities: a.optional(
    a.pipe(
      a.array(usernameSchema),
      a.check((users) => new Set(users).size === users.length, "write-all identities must be unique"),
    ),
    [],
  ),
  credentialOwnerAliases: a.optional(a.record(usernameSchema, usernameSchema), {}),
  defaultUserDomains: a.optional(a.record(usernameSchema, a.pipe(a.string(), a.minLength(1))), {}),
  docsPublishers: a.optional(a.record(usernameSchema, a.array(usernameSchema)), {}),
  socketDirectory: a.optional(absolutePathSchema, "/run/project-registry"),
  webListener: a.optional(a.strictObject({ hostname: loopbackHostnameSchema, port: portSchema }), {
    hostname: "127.0.0.1",
    port: 8080,
  }),
  caddyBinary: a.optional(a.pipe(a.string(), a.minLength(1)), "caddy"),
  caddyAdminUrl: a.optional(a.pipe(a.string(), a.minLength(1)), "http://localhost:2019"),
  caddyBaseConfigPath: a.optional(absolutePathSchema),
  caddyTlsProtocolMin: a.optional(a.picklist(["tls1.2", "tls1.3"]), "tls1.3"),
  caddyUser: a.optional(caddyServiceIdentitySchema),
  caddyGroup: a.optional(caddyServiceIdentitySchema),
  caddyAccessLogRoot: a.optional(projectAccessLogRootSchema),
  httpsListener: a.optional(httpsListenerSchema, ":443"),
  caddyInstances: a.optional(caddyInstanceConfigSchema),
  oidc: a.optional(caddyConfigOptionsSchema.entries.oidc),
  zitadel: a.optional(zitadelSchema),
  ownerClaim: a.optional(ownerClaimSchema),
  session: a.optional(sessionSchema, {}),
  portRange: a.optional(portRangeSchema, { from: 3000, to: 3999 }),
  gitPush: a.optional(a.boolean(), false),
  regenerationIntervalMs: a.optional(durationSchema, 60_000),
  userRefreshIntervalMs: a.optional(durationSchema, 30_000),
  validationTimeoutMs: a.optional(durationSchema, 30_000),
  loadTimeoutMs: a.optional(durationSchema, 30_000),
  shutdownTimeoutMs: a.optional(durationSchema, 10_000),
  initializeFromGeneratedConfig: a.optional(a.boolean(), false),
  serverIp: a.optional(serverIpSchema),
  serverIpCachePath: a.optional(absolutePathSchema, "/var/lib/project-registry/server-ip"),
  serverIpDiscoveryTimeoutMs: a.optional(durationSchema, 3_000),
  cloudflareDns: a.optional(cloudflareDnsSchema, { enabled: true }),
  privateDns: a.optional(privateDnsSchema, { enabled: false }),
  dev: a.optional(devSchema, { enabled: false }),
  services: a.optional(servicesSchema, { enabled: false }),
  zoneGuard: a.optional(zoneGuardSchema, {}),
})
