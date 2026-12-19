import type { PromiseResult } from "#result"
import type { ProjectAccessLogSource } from "../access-log/ProjectAccessLogSource.js"
import type { CaddyApplication } from "../caddy/CaddyApplication.js"
import type { CaddyApplicationOptions } from "../caddy/CaddyApplicationOptions.js"
import type { CaddyFetch } from "../caddy/CaddyFetch.js"
import type { CaddyProcessRunner } from "../caddy/CaddyProcessRunner.js"
import type { CaddyTimer } from "../caddy/CaddyTimer.js"
import type { CloudflareDnsFetch } from "../cloudflare/CloudflareDnsFetch.js"
import type { DevLeaseTracking } from "../dev/DevLeaseTracking.js"
import type { DevLeaseTrackingFilesystem } from "../dev/DevLeaseTrackingFilesystem.js"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { DevProjectFilesystem } from "../dev/DevProjectFilesystem.js"
import type { ManagedServiceFilesystem } from "../managed-service/ManagedServiceFilesystem.js"
import type { ManagedServiceLogStreamer } from "../managed-service/ManagedServiceLogStreamer.js"
import type { ProjectPrivateTlsGateSnapshot } from "../project/projectPrivateTlsGate.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { SessionStore } from "../session/SessionStore.js"
import type { TokenReferenceStore } from "../session/TokenReferenceStore.js"
import type { TailscaleSplitDnsFetch } from "../tailscale/TailscaleSplitDnsFetch.js"
import type { ZitadelHttp } from "../zitadel/ZitadelHttp.js"
import type { ProjectRegistryDaemonBrowserAuth } from "./ProjectRegistryDaemonBrowserAuth.js"
import type { ProjectRegistryDaemonCloudflareCredentialsFilesystem } from "./ProjectRegistryDaemonCloudflareCredentialsFilesystem.js"
import type { ProjectRegistryDaemonCloudflareDnsTrackingFilesystem } from "./ProjectRegistryDaemonCloudflareDnsTrackingFilesystem.js"
import type { ProjectRegistryDaemonFilesystem } from "./ProjectRegistryDaemonFilesystem.js"
import type { ProjectRegistryDaemonMappedUsersResolve } from "./ProjectRegistryDaemonMappedUsersResolve.js"
import type { ProjectRegistryDaemonPosix } from "./ProjectRegistryDaemonPosix.js"
import type { ProjectRegistryDaemonPrivateDnsTrackingFilesystem } from "./ProjectRegistryDaemonPrivateDnsTrackingFilesystem.js"
import type { ProjectRegistryDaemonRequestHandler } from "./ProjectRegistryDaemonRequestHandler.js"
import type { ProjectRegistryDaemonServerFactory } from "./ProjectRegistryDaemonServerFactory.js"
import type { ProjectRegistryDaemonServerIpFilesystem } from "./ProjectRegistryDaemonServerIpFilesystem.js"
import type { ProjectRegistryDaemonServerIpLogger } from "./ProjectRegistryDaemonServerIpLogger.js"
import type { ProjectRegistryDaemonSignals } from "./ProjectRegistryDaemonSignals.js"
import type { ProjectRegistryDaemonSocketAccessResolve } from "./ProjectRegistryDaemonSocketAccessResolve.js"
import type { ProjectRegistryDaemonWikiReconcile } from "./ProjectRegistryDaemonWikiReconcile.js"

export type ProjectRegistryDaemonOptions = {
  config: unknown
  repository?: ProjectRepository
  caddyApplication?: CaddyApplication
  projectAccessLogSource?: ProjectAccessLogSource
  browserAuth?: ProjectRegistryDaemonBrowserAuth
  socketAccessResolve?: ProjectRegistryDaemonSocketAccessResolve
  sessions?: SessionStore
  tokenReferences?: TokenReferenceStore
  zitadelHttp?: ZitadelHttp
  groupMembersResolve?: (group: string) => PromiseResult<readonly string[]>
  mappedUsersResolve?: ProjectRegistryDaemonMappedUsersResolve
  requestHandler?: ProjectRegistryDaemonRequestHandler
  filesystem?: ProjectRegistryDaemonFilesystem
  posix?: ProjectRegistryDaemonPosix
  serverFactory?: ProjectRegistryDaemonServerFactory
  signals?: ProjectRegistryDaemonSignals
  timer?: CaddyTimer
  caddyProcessRunner?: CaddyProcessRunner
  devTracking?: DevLeaseTracking
  devTrackingFilesystem?: DevLeaseTrackingFilesystem
  devProcessRunner?: DevProcessRunner
  devCommandFilesystem?: DevProjectFilesystem
  managedServiceFilesystem?: ManagedServiceFilesystem
  managedServiceLogStreamer?: ManagedServiceLogStreamer
  devFetch?: (input: string, init?: RequestInit) => Promise<Response>
  devClock?: () => number
  devWait?: (ms: number) => Promise<void>
  caddyFetch?: CaddyFetch
  /** Pages `_redirects`/`_headers` reader for static roots; defaults to the filesystem reader. */
  pagesRulesRead?: CaddyApplicationOptions["pagesRulesRead"]
  serverIpFilesystem?: ProjectRegistryDaemonServerIpFilesystem
  serverIpFetch?: CaddyFetch
  serverIpLogger?: ProjectRegistryDaemonServerIpLogger
  serverIpClock?: () => number
  cloudflareDnsFetch?: CloudflareDnsFetch
  cloudflareDnsTrackingFilesystem?: ProjectRegistryDaemonCloudflareDnsTrackingFilesystem
  cloudflareDnsCredentialsFilesystem?: ProjectRegistryDaemonCloudflareCredentialsFilesystem
  privateDnsFetch?: TailscaleSplitDnsFetch
  privateDnsTrackingFilesystem?: ProjectRegistryDaemonPrivateDnsTrackingFilesystem
  privateDnsCredentialsFilesystem?: ProjectRegistryDaemonCloudflareCredentialsFilesystem
  privateDnsResolverReload?: () => PromiseResult<void>
  privateTlsTrustedProbe?: (hostname: string) => PromiseResult<"trusted">
  privateTlsGateState?: { update(snapshot: ProjectPrivateTlsGateSnapshot): void }
  wikiReconcile?: ProjectRegistryDaemonWikiReconcile
  requireRoot?: boolean
}
