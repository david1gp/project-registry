import type { CaddyConfigOptions } from "../caddy/caddyConfigOptionsSchema.js"
import type { CaddyInstanceConfig } from "../caddy/caddyInstanceConfigSchema.js"
import type { DevRoot } from "../dev/DevRoot.js"
import type { LocalDomainsOptions } from "../local-domains/localDomainsOptionsSchema.js"
import type { ManagedServiceConfig } from "../managed-service/ManagedServiceConfig.js"
import type { ProjectPortRange } from "../project/projectPortNext.js"
import type { TailscaleDnsmasqStaticRecord } from "../tailscale/TailscaleDnsmasqStaticRecord.js"
import type { ZoneGuardConfig } from "../zone-guard/ZoneGuardConfig.js"

export type ProjectRegistryDaemonConfig = {
  mode: "root" | "user"
  localDomains?: LocalDomainsOptions
  repositoryPath: string
  docsPublicationDirectory: string
  wikiRoot?: string
  repositoryBranch: string
  mappedUsers: readonly string[]
  sharedOwners: Readonly<Record<string, string>>
  readAllIdentities: readonly string[]
  writeAllIdentities: readonly string[]
  credentialOwnerAliases: Readonly<Record<string, string>>
  defaultUserDomains: Readonly<Record<string, string>>
  docsPublishers: Readonly<Record<string, readonly string[]>>
  socketDirectory: string
  webListener: {
    hostname: "127.0.0.1" | "::1"
    port: number
  }
  caddyBinary: string
  caddyAdminUrl: string
  caddyBaseConfigPath?: string
  caddyTlsProtocolMin: "tls1.2" | "tls1.3"
  caddyUser?: string
  caddyGroup?: string
  caddyAccessLogRoot?: string
  httpsListener: string
  caddyInstances?: CaddyInstanceConfig
  oidc: CaddyConfigOptions["oidc"]
  ownerClaim?: {
    issuer: string
    token: string
    subjects: Record<string, { orgId: string; subjectId: string }>
    maxAgeMinutes: number
  }
  zitadel?: {
    issuer: string
    orgId: string
    projectId: string
    serviceToken: string
  }
  session: {
    maxAgeSeconds?: number
    maxEntries?: number
  }
  portRange: ProjectPortRange
  gitPush: boolean
  regenerationIntervalMs: number
  userRefreshIntervalMs: number
  validationTimeoutMs: number
  loadTimeoutMs: number
  shutdownTimeoutMs: number
  initializeFromGeneratedConfig: boolean
  serverIp?: string
  serverIpCachePath: string
  serverIpDiscoveryTimeoutMs: number
  cloudflareDns: {
    enabled: boolean
    credentialsDirectory: string
  }
  dev: {
    enabled: boolean
    expiryEnabled?: boolean
    defaultTtlMs?: number
    projectsRoot?: string
    roots?: DevRoot[]
    healthTimeoutMs?: number
  }
  services: ManagedServiceConfig
  privateDns: {
    enabled: boolean
    grandfatheredHostnames: string[]
    tailnet?: string
    nodeAddress?: string
    apiBaseUrl: string
    dnsmasqConfigPath: string
    resolverUnit: string
    upstreamResolvers: string[]
    credentialsDirectory: string
    wildcardZones: string[]
    publicPassthroughs: string[]
    staticRecords: TailscaleDnsmasqStaticRecord[]
  }
  zoneGuard: ZoneGuardConfig
}
