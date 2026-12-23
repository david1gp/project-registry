import { isAbsolute, resolve } from "node:path"
import {
  createResult,
  createResultError,
  createResultErrorCode,
  type PromiseResult,
  type Result,
  type ResultErr,
} from "#result"
import type { Actor } from "../access/Actor.js"
import type { ProjectAccess } from "../access/ProjectAccess.js"
import type { ProjectAccessLogSource } from "../access-log/ProjectAccessLogSource.js"
import { projectAccessLogListUseCase } from "../access-log/projectAccessLogListUseCase.js"
import { projectAccessLogSourceFileCreate } from "../access-log/projectAccessLogSourceFileCreate.js"
import type { CaddyApplication } from "../caddy/CaddyApplication.js"
import type { CaddyApplicationResult } from "../caddy/CaddyApplicationResult.js"
import { caddyConfigInspectUseCase } from "../caddy/caddyConfigInspectUseCase.js"
import type { CaddyConfigOptions } from "../caddy/caddyConfigOptionsSchema.js"
import { projectDocsUrlsUseCase } from "../caddy/projectDocsUrlsUseCase.js"
import type { DevCommandOverride } from "../dev/DevCommandOverride.js"
import type { DevLeaseTracking } from "../dev/DevLeaseTracking.js"
import type { DevProcessRunner } from "../dev/DevProcessRunner.js"
import type { DevProjectFilesystem } from "../dev/DevProjectFilesystem.js"
import type { DevRoot } from "../dev/DevRoot.js"
import { devLeaseDirectoriesResolve } from "../dev/devLeaseDirectoriesResolve.js"
import { devLeaseDownUseCase } from "../dev/devLeaseDownUseCase.js"
import type { DevLeaseRecord } from "../dev/devLeaseRecordSchema.js"
import { devLeaseUpUseCase } from "../dev/devLeaseUpUseCase.js"
import type { ProjectDocsPublicationStore } from "../docs/ProjectDocsPublicationStore.js"
import { projectDocsPagePathIsValid, projectDocsPagePathNormalize } from "../docs/projectDocsPagePathIsValid.js"
import { managedServiceActionSchema } from "../managed-service/ManagedServiceAction.js"
import type { ManagedServices } from "../managed-service/ManagedServices.js"
import {
  managedServiceLogsDefaultLines,
  managedServiceLogsMaximumLines,
} from "../managed-service/managedServiceLogsArgs.js"
import { sharedOwnerRootResolve } from "../perms/sharedOwnerRootResolve.js"
import type { Project } from "../project/Project.js"
import type { ProjectMutationOptions } from "../project/ProjectMutationOptions.js"
import type { ProjectOrganizationRequest } from "../project/ProjectOrganizationRequest.js"
import { projectCanonicalToLegacy } from "../project/projectCanonicalToLegacy.js"
import { projectCreate } from "../project/projectCreate.js"
import { projectDelete } from "../project/projectDelete.js"
import { projectDomainValidate } from "../project/projectDomainValidate.js"
import { projectEdit } from "../project/projectEdit.js"
import { projectGetUseCase } from "../project/projectGetUseCase.js"
import { projectHistory } from "../project/projectHistory.js"
import { projectListUseCase } from "../project/projectListUseCase.js"
import { projectLocalCaddyEntries } from "../project/projectLocalCaddyEntries.js"
import { projectMove } from "../project/projectMove.js"
import { projectOrganize } from "../project/projectOrganize.js"
import { projectOwnerAuthorize } from "../project/projectOwnerAuthorize.js"
import { projectPagesDomainAdd } from "../project/projectPagesDomainAdd.js"
import { projectPagesDomainAdopt } from "../project/projectPagesDomainAdopt.js"
import { projectPagesDomainList } from "../project/projectPagesDomainList.js"
import { projectPagesDomainRemove } from "../project/projectPagesDomainRemove.js"
import { projectListeningPortsRead } from "../project/projectListeningPortsRead.js"
import { type ProjectPortRange, projectPortNext } from "../project/projectPortNext.js"
import type { ProjectUseCaseOptions } from "../project/ProjectUseCaseOptions.js"
import { projectServiceDelete } from "../project/projectServiceDelete.js"
import { type ProjectStaticAclRepairOptions, projectStaticAclRepair } from "../project/projectStaticAclRepair.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { ProjectRepositoryMutation } from "../project-store/ProjectRepositoryMutation.js"
import { projectRegistryVersion } from "../projectRegistryVersion.js"
import type { routeCheckProbe } from "../route-check/routeCheckProbe.js"
import { routeCheckUseCase } from "../route-check/routeCheckUseCase.js"
import type { ProjectRegistryDaemonCloudflareCredentials } from "../runtime/ProjectRegistryDaemonCloudflareCredentials.js"
import type { ProjectRegistryDaemonRequestContext } from "../runtime/ProjectRegistryDaemonRequestContext.js"
import type { ProjectRegistryDaemonRequestHandler } from "../runtime/ProjectRegistryDaemonRequestHandler.js"
import type { ProjectRegistryDaemonSocketAccessResolve } from "../runtime/ProjectRegistryDaemonSocketAccessResolve.js"
import type { ProjectRegistryDaemonZoneGuard } from "../runtime/ProjectRegistryDaemonZoneGuard.js"
import type { ProjectRegistryDaemonCloudflareDnsStatus } from "../runtime/projectRegistryDaemonCloudflareDnsStatusSchema.js"
import type { ProjectRegistryDaemonPrivateDnsStatus } from "../runtime/projectRegistryDaemonPrivateDnsStatusSchema.js"
import type { ProjectRegistryDaemonPrivateTlsStatus } from "../runtime/projectRegistryDaemonPrivateTlsStatusSchema.js"
import { projectOwnerClaim } from "../zitadel/projectOwnerClaim.js"

type ApiHandlerOptions = {
  repository: ProjectRepository
  projectOwnerClaimConfig?: Parameters<typeof projectOwnerClaim>[0]["config"]
  caddyApplication: Pick<CaddyApplication, "projectChange" | "regenerate" | "status">
  configOptions?: CaddyConfigOptions
  portRange?: ProjectPortRange
  listeningPorts?: ProjectUseCaseOptions["listeningPorts"]
  defaultUserDomains?: Readonly<Record<string, string>>
  privateDnsGrandfatheredHostnames?: readonly string[]
  docsPublishers?: Readonly<Record<string, readonly string[]>>
  dev?: {
    enabled: boolean
    tracking?: DevLeaseTracking
    processRunner?: DevProcessRunner
    projectsRoot?: string
    roots?: readonly DevRoot[]
    defaultTtlMs?: number
    healthTimeoutMs?: number
    userResolve?: (username: string) => PromiseResult<{ uid: number }>
    commandFilesystem?: DevProjectFilesystem
    command?: DevCommandOverride
    pathValue?: string
    fetch?: (input: string, init?: RequestInit) => Promise<Response>
    clock?: () => number
    wait?: (ms: number) => Promise<void>
  }
  managedServices?: Pick<ManagedServices, "enabled" | "status" | "act" | "logs" | "aotRebuild">
  projectAccessLogSource?: ProjectAccessLogSource
  projectStaticAclRepair?: typeof projectStaticAclRepair
  routeCheckProbe?: typeof routeCheckProbe
  caddyUser?: string
  docsPublicationStore?: ProjectDocsPublicationStore
  cloudflareCredentials?: Pick<ProjectRegistryDaemonCloudflareCredentials, "tokenSet">
  cloudflareDnsStatus?: () => ProjectRegistryDaemonCloudflareDnsStatus | undefined
  privateDnsStatus?: () => ProjectRegistryDaemonPrivateDnsStatus | undefined
  privateTlsStatus?: () => ProjectRegistryDaemonPrivateTlsStatus | undefined
  socketAccessResolve?: ProjectRegistryDaemonSocketAccessResolve
  projectCreateAfterPersistence?: (project: Project, options: { noDns: boolean }) => void
  projectEditAfterPersistence?: (previous: Project, project: Project) => void
  projectDeleteAfterPersistence?: (project: Project) => void
  projectPagesDomainAdopt?: (project: Project, hostname: string) => Result<void>
  projectOrganizeAfterPersistence?: () => void
  zoneGuard?: Pick<ProjectRegistryDaemonZoneGuard, "audit">
}

type ApiRoute =
  | { kind: "zitadel-owner-claim"; legacy: false; projectId: string }
  | { kind: "projects"; legacy: boolean; owner?: string }
  | { kind: "project-move"; legacy: false; owner: string; name: string }
  | { kind: "organization"; legacy: false; owner: string }
  | { kind: "docs"; legacy: boolean; owner?: string; name: string }
  | { kind: "docs-publication"; legacy: false; owner: string }
  | { kind: "project"; legacy: boolean; owner?: string; name: string }
  | { kind: "project-service"; legacy: false; owner: string; name: string; service: string }
  | { kind: "project-pages-domains"; legacy: false; owner: string; name: string }
  | { kind: "project-pages-domain"; legacy: false; owner: string; name: string; hostname: string }
  | { kind: "project-pages-domain-adopt"; legacy: false; owner: string; name: string; hostname: string }
  | { kind: "project-by-port"; legacy: true; port: number }
  | { kind: "access-logs"; legacy: false; owner: string; name: string }
  | { kind: "route-check"; legacy: false; owner?: string; name: string }
  | { kind: "fix-acl"; legacy: false; owner: string; name: string }
  | { kind: "project-reload"; legacy: false; owner: string; name: string }
  | { kind: "self-access-logs"; legacy: false; name: string }
  | { kind: "history"; legacy: boolean; owner?: string; name?: string }
  | { kind: "config"; legacy: boolean }
  | { kind: "status"; legacy: false }
  | { kind: "port-next"; legacy: false }
  | { kind: "version"; legacy: false }
  | { kind: "regenerate"; legacy: boolean }
  | { kind: "default-domain"; legacy: false; owner: string }
  | { kind: "cloudflare-token"; legacy: false; owner: string }
  | { kind: "dev-ls"; legacy: false; owner: string }
  | { kind: "dev-up"; legacy: false; owner: string }
  | { kind: "dev-down"; legacy: false; owner: string; name: string }
  | { kind: "managed-service"; legacy: false; name: string; verb: "status" | "logs" | ManagedServiceActionName }
  | { kind: "managed-aot-rebuild"; legacy: false }
  | { kind: "zone-audit"; legacy: false; zone: string }

type ManagedServiceActionName = "start" | "stop" | "restart" | "enable" | "disable"

type ResultFailure = ResultErr & { hint?: string }

type ApiFailure = {
  code: string
  message: string
  op: string
  status: number
  retryable: boolean
  details: Record<string, never>
  hint?: string
}

type ApiFailureInput = Omit<ApiFailure, "retryable" | "details"> & { retryable?: boolean }

const apiFailureStatus: Record<string, number> = {
  "api.method-not-allowed": 405,
  "api.not-found": 404,
  "api.unauthenticated": 401,
  "caddy.conflict": 409,
  "caddy.forbidden": 403,
  "caddy.not-found": 404,
  "caddy.unavailable": 503,
  "dev.disabled": 409,
  "dev.forbidden": 403,
  "dev.not-found": 404,
  "services.disabled": 409,
  "services.forbidden": 403,
  "services.not-found": 404,
  "services.unavailable": 503,
  "documentation.disabled": 409,
  "documentation.invalid-configuration": 500,
  "documentation.invalid-options": 400,
  "documentation.invalid-path": 400,
  "documentation.url-generation-failed": 500,
  "owner-claim.actor-unmapped": 403,
  "owner-claim.disabled": 503,
  "owner-claim.owner-exists": 409,
  "owner-claim.project-not-found": 404,
  "owner-claim.project-too-old": 403,
  "owner-claim.upstream": 503,
  "owner-claim.wrong-organization": 403,
  "platform.internal": 500,
  "projects.acl-repair-failed": 500,
  "projects.conflict": 409,
  "projects.disabled": 409,
  "projects.forbidden": 403,
  "projects.no-static-services": 409,
  "projects.not-found": 404,
  "projects.revision-conflict": 409,
  "request.invalid": 400,
  "route-check.service-not-found": 404,
  "zones.forbidden": 403,
  "zones.not-guarded": 404,
  "zones.unavailable": 503,
}

const responseHeaders = { "cache-control": "no-store", "content-type": "application/json" }
const browserAuthenticationHint = "Sign in again, then retry. If the problem persists, contact an administrator."
const socketAuthenticationHint =
  "Check your account access, then retry. If the problem persists, contact an administrator."
const ownerPattern = /^[A-Za-z_][A-Za-z0-9_.-]*\$?$/
const projectNamePattern = /^[a-z0-9][a-z0-9-]*$/
const serviceIdPattern = /^[a-z0-9][a-z0-9-]*$/
const zonePattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/
const maximumCloudflareTokenLength = 8_192
const maximumCloudflareTokenRequestBytes = 16_384

function requestAccessCreate(username: string): ProjectAccess {
  return {
    actorResolve: async () => createResult({ subject: null, username, role: "own" }),
    ownerRoleResolve: async () => createResult("own"),
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: responseHeaders })
}

function successResponse(data: unknown): Response {
  return jsonResponse({ success: true, data })
}

function errorResponse(failure: ApiFailureInput, legacy: boolean, headers?: Record<string, string>): Response {
  if (legacy) {
    const legacyError = {
      success: false,
      op: failure.op,
      errorMessage: failure.message,
      code: failure.code,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }
    return new Response(JSON.stringify(legacyError), {
      status: failure.status,
      headers: { ...responseHeaders, ...headers },
    })
  }
  const { retryable = false, ...failureData } = failure
  const error: ApiFailure = { ...failureData, retryable, details: {} }
  return new Response(JSON.stringify({ success: false, error }), {
    status: failure.status,
    headers: { ...responseHeaders, ...headers },
  })
}

function legacyDocsErrorResponse(result: ResultFailure, status: number): Response {
  return jsonResponse({ success: false, op: result.op, errorMessage: result.errorMessage }, status)
}

function segmentDecode(value: string, pattern: RegExp): string | undefined {
  try {
    const decoded = decodeURIComponent(value)
    if (decoded.includes("/") || decoded.includes("\\") || !pattern.test(decoded)) return undefined
    return decoded
  } catch {
    return undefined
  }
}

function routeParse(path: string, method: string): ApiRoute | undefined {
  const ownerClaim = path.match(/^\/api\/v1\/zitadel\/projects\/([0-9]+)\/owner-claim$/)
  if (ownerClaim !== null) return { kind: "zitadel-owner-claim", legacy: false, projectId: ownerClaim[1]! }
  if (path === "/projects") return { kind: "projects", legacy: true }
  if (path === "/api/v1/projects") return { kind: "projects", legacy: false }
  if (path === "/config") return { kind: "config", legacy: true }
  if (path === "/history") return { kind: "history", legacy: true }
  if (path === "/api/v1/caddy/config") return { kind: "config", legacy: false }
  if (path === "/api/v1/caddy/status") return { kind: "status", legacy: false }
  if (path === "/api/v1/ports/next") return { kind: "port-next", legacy: false }
  if (path === "/api/v1/version") return { kind: "version", legacy: false }
  if (path === "/api/v1/caddy/regenerate") return { kind: "regenerate", legacy: false }
  if (path === "/regenerate") return { kind: "regenerate", legacy: true }

  const versionedDefaultDomain = path.match(/^\/api\/v1\/users\/([^/]+)\/default-domain$/)
  if (versionedDefaultDomain !== null) {
    const owner = segmentDecode(versionedDefaultDomain[1]!, ownerPattern)
    if (owner === undefined) return undefined
    return { kind: "default-domain", legacy: false, owner }
  }

  const docsPublication = path.match(/^\/api\/v1\/users\/([^/]+)\/docs\/publications$/)
  if (docsPublication !== null) {
    const owner = segmentDecode(docsPublication[1]!, ownerPattern)
    if (owner === undefined) return undefined
    return { kind: "docs-publication", legacy: false, owner }
  }

  const versionedOrganization = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/organization$/)
  if (versionedOrganization !== null) {
    const owner = segmentDecode(versionedOrganization[1]!, ownerPattern)
    if (owner === undefined) return undefined
    return { kind: "organization", legacy: false, owner }
  }

  const versionedCloudflareToken = path.match(/^\/api\/v1\/users\/([^/]+)\/cloudflare-token$/)
  if (versionedCloudflareToken !== null) {
    const owner = segmentDecode(versionedCloudflareToken[1]!, ownerPattern)
    if (owner === undefined) return undefined
    return { kind: "cloudflare-token", legacy: false, owner }
  }

  const zoneAudit = path.match(/^\/api\/v1\/zones\/([^/]+)\/audit$/)
  if (zoneAudit !== null) {
    const zone = segmentDecode(zoneAudit[1]!, zonePattern)
    if (zone === undefined) return undefined
    return { kind: "zone-audit", legacy: false, zone }
  }

  const managedService = path.match(/^\/api\/v1\/services\/([^/]+)\/(status|logs|start|stop|restart|enable|disable)$/)
  if (managedService !== null) {
    const name = segmentDecode(managedService[1]!, projectNamePattern)
    if (name === undefined) return undefined
    const verb = managedService[2] as "status" | "logs" | ManagedServiceActionName
    return { kind: "managed-service", legacy: false, name, verb }
  }

  if (path === "/api/v1/aot/rebuild") return { kind: "managed-aot-rebuild", legacy: false }

  const versionedDevDown = path.match(/^\/api\/v1\/users\/([^/]+)\/dev\/([^/]+)$/)
  if (versionedDevDown !== null) {
    const owner = segmentDecode(versionedDevDown[1]!, ownerPattern)
    const name = segmentDecode(versionedDevDown[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "dev-down", legacy: false, owner, name }
  }

  const versionedDev = path.match(/^\/api\/v1\/users\/([^/]+)\/dev$/)
  if (versionedDev !== null) {
    const owner = segmentDecode(versionedDev[1]!, ownerPattern)
    if (owner === undefined) return undefined
    if (method === "POST") return { kind: "dev-up", legacy: false, owner }
    return { kind: "dev-ls", legacy: false, owner }
  }

  const versionedMove = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/move$/)
  if (versionedMove !== null) {
    const owner = segmentDecode(versionedMove[1]!, ownerPattern)
    const name = segmentDecode(versionedMove[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "project-move", legacy: false, owner, name }
  }

  const versionedHistory = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/history$/)
  if (versionedHistory !== null) {
    const owner = segmentDecode(versionedHistory[1]!, ownerPattern)
    const name = segmentDecode(versionedHistory[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "history", legacy: false, owner, name }
  }

  const versionedDocs = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/docs$/)
  if (versionedDocs !== null) {
    const owner = segmentDecode(versionedDocs[1]!, ownerPattern)
    const name = segmentDecode(versionedDocs[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "docs", legacy: false, owner, name }
  }

  const versionedPagesDomains = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/pages-domains$/)
  if (versionedPagesDomains !== null) {
    const owner = segmentDecode(versionedPagesDomains[1]!, ownerPattern)
    const name = segmentDecode(versionedPagesDomains[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "project-pages-domains", legacy: false, owner, name }
  }

  const versionedPagesDomain = path.match(
    /^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/pages-domains\/([^/]+?)(\/adopt)?$/,
  )
  if (versionedPagesDomain !== null) {
    const owner = segmentDecode(versionedPagesDomain[1]!, ownerPattern)
    const name = segmentDecode(versionedPagesDomain[2]!, projectNamePattern)
    const hostname = segmentDecode(versionedPagesDomain[3]!, zonePattern)
    if (owner === undefined || name === undefined || hostname === undefined) return undefined
    if (versionedPagesDomain[4] !== undefined) {
      return { kind: "project-pages-domain-adopt", legacy: false, owner, name, hostname }
    }
    return { kind: "project-pages-domain", legacy: false, owner, name, hostname }
  }

  const versionedService = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/services\/([^/]+)$/)
  if (versionedService !== null) {
    const owner = segmentDecode(versionedService[1]!, ownerPattern)
    const name = segmentDecode(versionedService[2]!, projectNamePattern)
    const service = segmentDecode(versionedService[3]!, serviceIdPattern)
    if (owner === undefined || name === undefined || service === undefined) return undefined
    return { kind: "project-service", legacy: false, owner, name, service }
  }

  const versionedProject = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)$/)
  if (versionedProject !== null) {
    const owner = segmentDecode(versionedProject[1]!, ownerPattern)
    const name = segmentDecode(versionedProject[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "project", legacy: false, owner, name }
  }

  const versionedAccessLogs = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/access-logs$/)
  if (versionedAccessLogs !== null) {
    const owner = segmentDecode(versionedAccessLogs[1]!, ownerPattern)
    const name = segmentDecode(versionedAccessLogs[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "access-logs", legacy: false, owner, name }
  }

  const versionedFixAcl = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/fix-acl$/)
  if (versionedFixAcl !== null) {
    const owner = segmentDecode(versionedFixAcl[1]!, ownerPattern)
    const name = segmentDecode(versionedFixAcl[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "fix-acl", legacy: false, owner, name }
  }

  const versionedReload = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/reload$/)
  if (versionedReload !== null) {
    const owner = segmentDecode(versionedReload[1]!, ownerPattern)
    const name = segmentDecode(versionedReload[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "project-reload", legacy: false, owner, name }
  }

  const selfAccessLogs = path.match(/^\/api\/v1\/projects\/([^/]+)\/access-logs$/)
  if (selfAccessLogs !== null) {
    const name = segmentDecode(selfAccessLogs[1]!, projectNamePattern)
    if (name === undefined) return undefined
    return { kind: "self-access-logs", legacy: false, name }
  }

  const versionedRouteCheck = path.match(/^\/api\/v1\/users\/([^/]+)\/projects\/([^/]+)\/route-check$/)
  if (versionedRouteCheck !== null) {
    const owner = segmentDecode(versionedRouteCheck[1]!, ownerPattern)
    const name = segmentDecode(versionedRouteCheck[2]!, projectNamePattern)
    if (owner === undefined || name === undefined) return undefined
    return { kind: "route-check", legacy: false, owner, name }
  }

  const selfRouteCheck = path.match(/^\/api\/v1\/projects\/([^/]+)\/route-check$/)
  if (selfRouteCheck !== null) {
    const name = segmentDecode(selfRouteCheck[1]!, projectNamePattern)
    if (name === undefined) return undefined
    return { kind: "route-check", legacy: false, name }
  }

  const versionedProjects = path.match(/^\/api\/v1\/users\/([^/]+)\/projects$/)
  if (versionedProjects !== null) {
    const owner = segmentDecode(versionedProjects[1]!, ownerPattern)
    if (owner === undefined) return undefined
    return { kind: "projects", legacy: false, owner }
  }

  const legacyDocs = path.match(/^\/projects\/([^/]+)\/docs$/)
  if (legacyDocs !== null) {
    const name = segmentDecode(legacyDocs[1]!, projectNamePattern)
    if (name === undefined) return undefined
    return { kind: "docs", legacy: true, name }
  }

  const legacyProjectByPort = path.match(/^\/projects\/by-port\/(\d+)$/)
  if (legacyProjectByPort !== null)
    return { kind: "project-by-port", legacy: true, port: Number(legacyProjectByPort[1]) }

  const legacyProject = path.match(/^\/projects\/([^/]+)$/)
  if (legacyProject !== null) {
    const name = segmentDecode(legacyProject[1]!, projectNamePattern)
    if (name === undefined) return undefined
    return { kind: "project", legacy: true, name }
  }
  return undefined
}

async function socketAccessBind(
  username: string,
  resolve: ProjectRegistryDaemonSocketAccessResolve,
): Promise<Result<ProjectAccess>> {
  const op = "projectRegistryApiSocketAccessResolve"
  let accessR: Result<ProjectAccess>
  try {
    accessR = await resolve(username)
  } catch {
    return createResultError(op, "socket actor role is unavailable")
  }
  if (!accessR.success) return accessR

  let actorR: Awaited<ReturnType<ProjectAccess["actorResolve"]>>
  try {
    actorR = await accessR.data.actorResolve()
  } catch {
    return createResultError(op, "socket actor role is unavailable")
  }
  if (!actorR.success) return actorR
  if (actorR.data.username !== username) return createResultError(op, "socket actor mapping is unavailable")
  const actor = actorR.data
  return createResult({
    actorResolve: async () => createResult(actor),
    ownerRoleResolve: (owner) => accessR.data.ownerRoleResolve(owner),
  })
}

function routeRequiresProjectAccess(route: ApiRoute): boolean {
  return (
    route.kind === "zitadel-owner-claim" ||
    route.kind === "projects" ||
    route.kind === "organization" ||
    route.kind === "project-move" ||
    route.kind === "docs" ||
    route.kind === "docs-publication" ||
    route.kind === "project" ||
    route.kind === "project-service" ||
    route.kind === "project-pages-domains" ||
    route.kind === "project-pages-domain" ||
    route.kind === "project-pages-domain-adopt" ||
    route.kind === "project-by-port" ||
    route.kind === "access-logs" ||
    route.kind === "route-check" ||
    route.kind === "fix-acl" ||
    route.kind === "project-reload" ||
    route.kind === "self-access-logs" ||
    route.kind === "history" ||
    route.kind === "config" ||
    route.kind === "default-domain" ||
    route.kind === "cloudflare-token" ||
    route.kind === "dev-ls" ||
    route.kind === "dev-up" ||
    route.kind === "dev-down" ||
    route.kind === "managed-service" ||
    route.kind === "managed-aot-rebuild"
  )
}

function resultErrorResponse(result: ResultFailure, legacy: boolean, feature: "projects" | "caddy"): Response {
  const code = result.code
  const status = code === undefined ? undefined : apiFailureStatus[code]
  if (code === undefined || status === undefined) {
    return errorResponse(
      {
        code: "platform.internal",
        message: legacy ? result.errorMessage : "The request could not be completed.",
        op: result.op,
        status: 500,
        ...(result.hint === undefined ? {} : { hint: result.hint }),
      },
      legacy,
    )
  }

  return errorResponse(
    {
      code,
      message: code === `${feature}.forbidden` ? "Access is forbidden." : result.errorMessage,
      op: result.op,
      status,
      ...(result.hint === undefined ? {} : { hint: result.hint }),
    },
    legacy,
  )
}

function resultHint(result: ResultFailure): { hint?: string } {
  return result.hint === undefined ? {} : { hint: result.hint }
}

const accessLogHints: Record<string, string> = {
  "access-log.not-found": "Check the project name and your access permissions, then refresh the list.",
  "access-log.unavailable": "Enable access-log storage in the daemon configuration and retry.",
  "access-log.invalid-input": "Use a limit from 1 through 1000 and a cursor returned by the API.",
  "access-log.invalid-cursor": "Use a cursor returned by the API.",
  "access-log.cursor-expired": "Refresh the access-log list to start a new page.",
  "access-log.rotation-race": "The log changed while it was being read. Refresh the list and retry.",
  "access-log.storage-unavailable": "Check the configured access-log directory and daemon permissions, then retry.",
  "access-log.resource-limit": "Reduce the requested page size and retry.",
  "access-log.symlink": "Check the access-log directory and daemon permissions, then retry.",
  "access-log.non-regular-file": "Check the access-log directory and daemon permissions, then retry.",
}

function accessLogHint(code: string | undefined, result?: ResultFailure): { hint?: string } {
  if (result?.hint !== undefined) return { hint: result.hint }
  return code === undefined || accessLogHints[code] === undefined ? {} : { hint: accessLogHints[code] }
}

function accessLogErrorResponse(result: ResultFailure): Response {
  const code = "code" in result && typeof result.code === "string" ? result.code : undefined
  if (code === "access-log.not-found") {
    return errorResponse(
      {
        code,
        message: "Project access logs are unavailable.",
        op: result.op,
        status: 404,
        ...accessLogHint(code, result),
      },
      false,
    )
  }
  if (code === "access-log.invalid-input" || code === "access-log.invalid-cursor") {
    return errorResponse(
      { code, message: result.errorMessage, op: result.op, status: 400, ...accessLogHint(code, result) },
      false,
    )
  }
  if (code === "access-log.cursor-expired") {
    return errorResponse(
      { code, message: result.errorMessage, op: result.op, status: 410, ...accessLogHint(code, result) },
      false,
    )
  }
  if (code === "access-log.unavailable" || code === undefined || code.startsWith("access-log.")) {
    return errorResponse(
      {
        code: code ?? "access-log.unavailable",
        message: "Project access logging is unavailable.",
        op: result.op,
        status: 503,
        retryable: true,
        ...accessLogHint(code ?? "access-log.unavailable", result),
      },
      false,
    )
  }
  return errorResponse(
    {
      code: "platform.internal",
      message: "The request could not be completed.",
      op: result.op,
      status: 500,
      ...resultHint(result),
    },
    false,
  )
}

function routeMethods(route: ApiRoute): readonly string[] {
  if (route.kind === "zitadel-owner-claim") return ["POST"]
  if (route.kind === "project-service") return ["DELETE"]
  if (route.kind === "project-pages-domains") return ["GET", "POST"]
  if (route.kind === "project-pages-domain") return ["DELETE"]
  if (route.kind === "project-pages-domain-adopt") return ["POST"]
  if (route.kind === "fix-acl") return ["POST"]
  if (route.kind === "project-reload") return ["POST"]
  if (route.kind === "projects") return route.legacy ? ["GET"] : ["GET", "POST"]
  if (route.kind === "organization" || route.kind === "project-move") return ["POST"]
  if (route.kind === "docs") return ["GET"]
  if (route.kind === "docs-publication") return ["POST"]
  if (route.kind === "project") return route.legacy ? ["GET", "PUT", "PATCH", "DELETE"] : ["GET", "PATCH", "DELETE"]
  if (route.kind === "project-by-port") return ["DELETE"]
  if (route.kind === "default-domain") return ["GET", "PUT", "DELETE"]
  if (route.kind === "cloudflare-token") return ["PUT"]
  if (route.kind === "port-next") return ["GET"]
  if (route.kind === "dev-ls") return ["GET"]
  if (route.kind === "dev-up") return ["POST"]
  if (route.kind === "dev-down") return ["DELETE"]
  if (route.kind === "managed-service") return route.verb === "status" || route.verb === "logs" ? ["GET"] : ["POST"]
  if (route.kind === "managed-aot-rebuild") return ["POST"]
  if (route.kind === "regenerate") return ["POST"]
  if (route.kind === "zone-audit") return ["GET", "POST"]
  return ["GET"]
}

function accessLogInputParse(url: URL): Result<{ limit?: number; before?: string }> {
  const op = "projectRegistryApiAccessLogsInput"
  const keys = [...url.searchParams.keys()]
  if (keys.some((key) => key !== "limit" && key !== "before")) {
    return { ...createResultError(op, "Access-log query parameters are invalid.") }
  }

  const limits = url.searchParams.getAll("limit")
  if (limits.length > 1 || (limits.length === 1 && !/^[1-9]\d*$/.test(limits[0]!))) {
    return { ...createResultError(op, "Access-log limit must be a positive bounded integer.") }
  }
  if (limits.length === 1) {
    const limit = Number(limits[0])
    if (!Number.isSafeInteger(limit) || limit > 1_000) {
      return { ...createResultError(op, "Access-log limit must be a positive bounded integer.") }
    }
  }

  const cursors = url.searchParams.getAll("before")
  if (cursors.length > 1 || (cursors.length === 1 && (cursors[0] === "" || cursors[0]!.length > 4_096))) {
    return { ...createResultError(op, "Access-log cursor is invalid.") }
  }

  return createResult({
    ...(limits.length === 0 ? {} : { limit: Number(limits[0]) }),
    ...(cursors.length === 0 ? {} : { before: cursors[0] }),
  })
}

function cloudflareTokenOwnerAuthorize(actor: Actor, owner: string): Result<void> {
  const op = "projectRegistryApiCloudflareTokenAuthorize"
  if (actor.username !== owner) return createResultErrorCode(op, "Access is forbidden.", "projects.forbidden")
  return createResult(undefined)
}

function devOwnerAuthorize(actor: Actor, owner: string): Result<void> {
  const op = "projectRegistryApiDevAuthorize"
  if (actor.username !== owner) return createResultErrorCode(op, "Access is forbidden.", "projects.forbidden")
  return createResult(undefined)
}

const maximumDevTtlMs = 86_400_000

function devLeaseWithExpiry(lease: DevLeaseRecord): DevLeaseRecord & { expiresAt: number } {
  return { ...lease, expiresAt: lease.createdAt + lease.ttlMs }
}

type DevUpInput = {
  name: string
  ttlMs?: number
  serviceId?: string
  rootPath?: string
  directory?: string
  directoryExplicit?: boolean
}

function devUpInputParse(input: unknown): Result<DevUpInput> {
  const op = "projectRegistryApiDevUpInputParse"
  const record = recordValue(input)
  const name = record?.project
  if (typeof name !== "string" || !projectNamePattern.test(name)) {
    return createResultErrorCode(op, "A valid dev project name is required.", "request.invalid")
  }
  const parsed: DevUpInput = { name }
  const ttlMs = record?.ttlMs
  if (ttlMs !== undefined) {
    if (!Number.isSafeInteger(ttlMs) || (ttlMs as number) <= 0 || (ttlMs as number) > maximumDevTtlMs) {
      return createResultErrorCode(
        op,
        "Dev TTL must be a positive integer of milliseconds up to 86400000.",
        "request.invalid",
      )
    }
    parsed.ttlMs = ttlMs as number
  }
  const service = record?.service
  if (service !== undefined) {
    if (typeof service !== "string" || !projectNamePattern.test(service)) {
      return createResultErrorCode(op, "A valid dev service ID is required.", "request.invalid")
    }
    parsed.serviceId = service
  }
  const root = record?.root
  if (root !== undefined) {
    if (typeof root !== "string" || !root.startsWith("/") || root.length > 4_096 || root.includes("\0")) {
      return createResultErrorCode(op, "Dev root must be an absolute path.", "request.invalid")
    }
    parsed.rootPath = root
  }
  const directory = record?.directory
  if (directory !== undefined) {
    if (
      typeof directory !== "string" ||
      !directory.startsWith("/") ||
      directory.length > 4096 ||
      directory.includes("\0")
    ) {
      return createResultErrorCode(op, "Dev directory must be an absolute path.", "request.invalid")
    }
    parsed.directory = directory
  }
  if (record?.directoryExplicit !== undefined) {
    if (typeof record.directoryExplicit !== "boolean")
      return createResultErrorCode(op, "Invalid directory selection.", "request.invalid")
    parsed.directoryExplicit = record.directoryExplicit
  }
  return createResult(parsed)
}

function managedServiceIdParse(value: unknown): Result<string | undefined> {
  const op = "projectRegistryApiManagedServiceInput"
  if (value === undefined || value === null || value === "") return createResult(undefined)
  if (typeof value !== "string" || !serviceIdPattern.test(value)) {
    return createResultErrorCode(op, "A valid service ID is required.", "request.invalid")
  }
  return createResult(value)
}

function managedServiceLinesParse(value: string | null): Result<number> {
  const op = "projectRegistryApiManagedServiceInput"
  if (value === null) return createResult(managedServiceLogsDefaultLines)
  const lines = /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(lines) || lines > managedServiceLogsMaximumLines) {
    return createResultErrorCode(
      op,
      `Log lines must be an integer from 1 through ${managedServiceLogsMaximumLines}.`,
      "request.invalid",
    )
  }
  return createResult(lines)
}

function cloudflareTokenIsValid(token: string): boolean {
  if (token.length === 0 || token.length > maximumCloudflareTokenLength || token.trim() !== token) return false
  return [...token].every((character) => {
    const codePoint = character.codePointAt(0)
    return codePoint !== undefined && codePoint > 0x1f && codePoint !== 0x7f
  })
}

async function requestBodyText(request: Request, maximumBytes: number): Promise<string | Response> {
  const contentLength = request.headers.get("content-length")
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      return errorResponse(
        {
          code: "request.invalid",
          message: "The request body is invalid.",
          op: "projectRegistryApiBodyRead",
          status: 400,
        },
        false,
      )
    }
    const declaredBytes = Number(contentLength)
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maximumBytes) {
      return errorResponse(
        {
          code: "request.invalid",
          message: "The request body is too large.",
          op: "projectRegistryApiBodyRead",
          status: 400,
        },
        false,
      )
    }
  }

  const body = request.body
  if (body === null) return ""
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const chunkR = await reader.read()
      if (chunkR.done) break
      totalBytes += chunkR.value.byteLength
      if (totalBytes > maximumBytes) {
        await reader.cancel()
        return errorResponse(
          {
            code: "request.invalid",
            message: "The request body is too large.",
            op: "projectRegistryApiBodyRead",
            status: 400,
          },
          false,
        )
      }
      chunks.push(chunkR.value)
    }
  } catch {
    return errorResponse(
      {
        code: "request.invalid",
        message: "The request body is invalid.",
        op: "projectRegistryApiBodyRead",
        status: 400,
      },
      false,
    )
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return errorResponse(
      {
        code: "request.invalid",
        message: "The request body must be valid JSON.",
        op: "projectRegistryApiBodyParse",
        status: 400,
      },
      false,
    )
  }
}

async function requestBodyJson(request: Request, legacy: boolean, maximumBytes?: number): Promise<unknown | Response> {
  if (maximumBytes === undefined) {
    try {
      return await request.json()
    } catch {
      return errorResponse(
        {
          code: "request.invalid",
          message: "The request body must be valid JSON.",
          op: "projectRegistryApiBodyParse",
          status: 400,
        },
        legacy,
      )
    }
  }

  const bodyText = await requestBodyText(request, maximumBytes)
  if (bodyText instanceof Response) return bodyText
  try {
    return JSON.parse(bodyText)
  } catch {
    return errorResponse(
      {
        code: "request.invalid",
        message: "The request body must be valid JSON.",
        op: "projectRegistryApiBodyParse",
        status: 400,
      },
      legacy,
    )
  }
}

function recordValue(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined
  return input as Record<string, unknown>
}

function projectTypeInputReject(input: unknown): Result<void> {
  const op = "projectRegistryApiProjectTypeInputReject"
  const record = recordValue(input)
  if (record !== undefined && Object.hasOwn(record, "type")) {
    return createResultErrorCode(op, "project type is no longer accepted; use labels.section", "request.invalid")
  }
  return createResult(undefined)
}

function expectedRevision(input: unknown): ProjectMutationOptions {
  return { expectedRevision: recordValue(input)?.expectedRevision as string }
}

function organizationOwnersMatch(request: unknown, owner: string): boolean {
  const input = recordValue(request)
  if (input === undefined) return false
  const keys =
    input.action === "merge"
      ? [
          input.target,
          ...(Array.isArray(input.sources) ? input.sources : []),
          ...(Array.isArray(input.entries) ? input.entries.map((entry) => recordValue(entry)?.project) : []),
        ]
      : input.action === "split"
        ? [input.source, input.target]
        : input.action === "displayEdit"
          ? Array.isArray(input.projects)
            ? input.projects.map((project) => recordValue(project)?.key)
            : undefined
          : input.action === "sectionRename"
            ? []
            : undefined
  if (keys === undefined) return false
  return keys.every((value) => {
    const key = recordValue(value)
    return key !== undefined && key.owner === owner
  })
}

function projectCreateNoDnsParse(input: Record<string, unknown> | undefined): Result<boolean> {
  const op = "projectRegistryApiProjectCreateNoDnsParse"
  if (input === undefined || !Object.hasOwn(input, "noDns")) return createResult(false)
  if (typeof input.noDns !== "boolean") return createResultErrorCode(op, "noDns must be a boolean", "request.invalid")
  return createResult(input.noDns)
}

const legacyCaddyKeys = [
  "port",
  "domains",
  "path",
  "access",
  "kind",
  "docs",
  "browse",
  "headerUp",
  "disabled",
  "routed",
  "oidcPaths",
  "docsPath",
  "browseTemplate",
  "staticAllow",
  "denyDotfiles",
  "spa",
  "flushInterval",
] as const

function legacyCaddyPatch(input: unknown): Record<string, unknown> | undefined {
  const record = recordValue(input)
  if (record === undefined) return undefined
  const caddy: Record<string, unknown> = Object.create(null)
  for (const key of legacyCaddyKeys) {
    if (Object.hasOwn(record, key)) caddy[key] = record[key]
  }
  return caddy
}

function legacyPutPatch(input: unknown): Record<string, unknown> | undefined {
  const record = recordValue(input)
  if (record === undefined || !Object.hasOwn(record, "port") || !Object.hasOwn(record, "domains")) return undefined
  const provided = legacyCaddyPatch(record)
  if (provided === undefined) return undefined
  return {
    caddy: {
      path: "",
      access: "external",
      kind: "proxy",
      docs: false,
      browse: false,
      headerUp: {},
      disabled: false,
      denyDotfiles: false,
      spa: false,
      ...provided,
    },
  }
}

async function currentRevision(repository: ProjectRepository): Promise<ProjectMutationOptions | ResultFailure> {
  const snapshotR = await repository.read()
  if (!snapshotR.success) return snapshotR
  return { expectedRevision: snapshotR.data.revision }
}

async function caddyProjectChange(
  application: Pick<CaddyApplication, "projectChange">,
  mutation: ProjectRepositoryMutation,
): Promise<{ success: true; data: CaddyApplicationResult } | ResultFailure | undefined> {
  if (!mutation.changed) return undefined
  return application.projectChange()
}

function historyLimitParse(url: URL): number | undefined | null {
  const values = url.searchParams.getAll("limit")
  if (values.length === 0) return undefined
  if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]!)) return null
  const limit = Number(values[0])
  return Number.isSafeInteger(limit) ? limit : null
}

function legacyProjectMap(project: Project): Record<string, unknown> {
  const legacyR = projectCanonicalToLegacy(project)
  const legacy = legacyR.success ? legacyR.data : project
  const caddy = legacy.caddy
  return {
    name: project.name,
    user: project.owner,
    port: caddy?.port,
    domains: caddy?.domains ?? [],
    path: caddy?.path ?? "",
    access: caddy?.access ?? "external",
    kind: caddy?.kind ?? "proxy",
    docs: caddy?.docs ?? false,
    browse: caddy?.browse ?? false,
    headerUp: caddy?.headerUp ?? {},
    shared: false,
    template: false,
    disabled: caddy?.disabled ?? true,
    routed: caddy?.routed,
    oidcPaths: caddy?.oidcPaths,
    docsPath: caddy?.docsPath,
    browseTemplate: caddy?.browseTemplate,
    staticAllow: caddy?.staticAllow,
    denyDotfiles: caddy?.denyDotfiles,
    spa: caddy?.spa,
    flushInterval: caddy?.flushInterval,
  }
}

function legacySummaryMap(entry: Record<string, unknown>): Record<string, unknown> {
  const { owner, ...summary } = entry
  return { ...summary, user: owner }
}

export function projectRegistryApiHandlerCreate(options: ApiHandlerOptions): ProjectRegistryDaemonRequestHandler {
  const configuredAccessLogSourceR =
    options.projectAccessLogSource === undefined && options.configOptions?.caddyAccessLogRoot !== undefined
      ? projectAccessLogSourceFileCreate({ root: options.configOptions.caddyAccessLogRoot, maxRecords: 1_000 })
      : undefined
  const projectAccessLogSource =
    options.projectAccessLogSource ??
    (configuredAccessLogSourceR?.success === true ? configuredAccessLogSourceR.data : undefined)

  const handle = async (request: Request, context: ProjectRegistryDaemonRequestContext): Promise<Response> => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return errorResponse(
        {
          code: "request.invalid",
          message: "The request URL is invalid.",
          op: "projectRegistryApiHandle",
          status: 400,
        },
        false,
      )
    }

    const route = routeParse(url.pathname, request.method)
    if (route === undefined) {
      const legacy = !url.pathname.startsWith("/api/v1/")
      return errorResponse(
        { code: "api.not-found", message: "The route was not found.", op: "projectRegistryApiHandle", status: 404 },
        legacy,
      )
    }
    if ((route.kind === "self-access-logs" || route.kind === "zone-audit") && context.transport !== "unix") {
      return errorResponse(
        { code: "api.not-found", message: "The route was not found.", op: "projectRegistryApiHandle", status: 404 },
        false,
      )
    }
    if (route.kind === "route-check" && route.owner === undefined && context.transport !== "unix") {
      return errorResponse(
        { code: "api.not-found", message: "The route was not found.", op: "projectRegistryApiHandle", status: 404 },
        false,
      )
    }
    if (
      (context.transport === "http" && context.access === undefined) ||
      (context.transport === "unix" && (context.username === undefined || context.username === ""))
    ) {
      return errorResponse(
        {
          code: "api.unauthenticated",
          message: "Authentication is required.",
          op: "projectRegistryApiAuthenticate",
          status: 401,
          hint: browserAuthenticationHint,
        },
        route.legacy,
      )
    }
    const methods = routeMethods(route)
    if (!methods.includes(request.method)) {
      return errorResponse(
        {
          code: "api.method-not-allowed",
          message: `Supported methods: ${methods.join(", ")}.`,
          op: "projectRegistryApiHandle",
          status: 405,
        },
        route.legacy,
        { allow: methods.join(", ") },
      )
    }

    const username = context.username ?? ""
    let access = context.transport === "http" ? context.access : undefined
    if (context.transport === "unix" && routeRequiresProjectAccess(route)) {
      if (options.socketAccessResolve === undefined) {
        return errorResponse(
          {
            code: "api.unauthenticated",
            message: "Authentication is required.",
            op: "projectRegistryApiSocketAccessResolve",
            status: 401,
            hint: socketAuthenticationHint,
          },
          route.legacy,
        )
      }
      const accessR = await socketAccessBind(username, options.socketAccessResolve)
      if (!accessR.success) {
        return errorResponse(
          {
            code: "api.unauthenticated",
            message: "Authentication is required.",
            op: accessR.op,
            status: 401,
            hint: socketAuthenticationHint,
          },
          route.legacy,
        )
      }
      access = accessR.data
    }
    if (routeRequiresProjectAccess(route) && access === undefined) {
      return errorResponse(
        {
          code: "api.unauthenticated",
          message: "Authentication is required.",
          op: "projectRegistryApiAuthenticate",
          status: 401,
          hint: context.transport === "http" ? browserAuthenticationHint : socketAuthenticationHint,
        },
        route.legacy,
      )
    }
    const resolvedAccess = access ?? requestAccessCreate(username)
    const owner = "owner" in route && route.owner !== undefined ? route.owner : username
    const useCaseOptions = {
      repository: options.repository,
      access: resolvedAccess,
      portRange: options.portRange,
      ...(options.listeningPorts === undefined ? {} : { listeningPorts: options.listeningPorts }),
      defaultUserDomains: options.defaultUserDomains,
      privateDnsGrandfatheredHostnames: options.privateDnsGrandfatheredHostnames,
    }

    if (route.kind === "zitadel-owner-claim") {
      if (context.transport !== "unix") {
        console.info(
          JSON.stringify({
            event: "zitadel.project-owner.claim",
            actor: null,
            projectId: route.projectId,
            subjectId: null,
            outcome: "web-forbidden",
          }),
        )
        return errorResponse(
          {
            code: "projects.forbidden",
            message: "This operation is available only through the Unix socket.",
            op: "projectOwnerClaim",
            status: 403,
          },
          false,
        )
      }
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) {
        console.info(
          JSON.stringify({
            event: "zitadel.project-owner.claim",
            actor: null,
            projectId: route.projectId,
            subjectId: null,
            outcome: "actor-unresolved",
          }),
        )
        return resultErrorResponse(actorR, false, "projects")
      }
      const claimR = await projectOwnerClaim({
        actor: actorR.data,
        projectId: route.projectId,
        config: options.projectOwnerClaimConfig,
      })
      if (!claimR.success) return resultErrorResponse(claimR, false, "projects")
      return successResponse(claimR.data)
    }

    if (route.kind === "project-move") {
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const input = recordValue(body)
      const rewrite = input?.sourcePathRewrite === undefined ? undefined : recordValue(input.sourcePathRewrite)
      if (
        !input ||
        typeof input.toOwner !== "string" ||
        !ownerPattern.test(input.toOwner) ||
        typeof input.expectedRevision !== "string" ||
        (input.sourcePathRewrite !== undefined &&
          (!rewrite ||
            typeof rewrite.from !== "string" ||
            !rewrite.from ||
            typeof rewrite.to !== "string" ||
            !rewrite.to))
      ) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "A valid toOwner, expectedRevision and optional sourcePathRewrite are required.",
            op: "projectRegistryApiMove",
            status: 400,
          },
          false,
        )
      }
      const mutationR = await projectMove(
        useCaseOptions,
        { owner, name: route.name },
        input.toOwner,
        rewrite as { from: string; to: string } | undefined,
        expectedRevision(body),
        (previous, project) => {
          try {
            options.projectEditAfterPersistence?.(previous, project)
          } finally {
            options.projectDeleteAfterPersistence?.(previous)
          }
        },
      )
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      if (mutationR.data.changed) {
        try {
          options.projectOrganizeAfterPersistence?.()
        } catch {
          /* Persistence already succeeded. */
        }
        const applicationR = await options.caddyApplication.projectChange()
        if (!applicationR.success) {
          // The move is committed. Reconciliation remains pending in Caddy status;
          // returning an operation failure here would invite an unsafe retry.
          console.error(`project move committed; Caddy reconciliation pending: ${applicationR.errorMessage}`)
        }
      }
      return successResponse(mutationR.data)
    }

    if (route.kind === "organization") {
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const bodyRecord = recordValue(body)
      const operation = bodyRecord?.operation
      if (
        bodyRecord === undefined ||
        typeof bodyRecord.expectedRevision !== "string" ||
        !organizationOwnersMatch(operation, owner)
      ) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "A valid owner-scoped organization operation and expectedRevision are required.",
            op: "projectRegistryApiOrganize",
            status: 400,
          },
          false,
        )
      }
      const mutationR = await projectOrganize(
        useCaseOptions,
        operation as ProjectOrganizationRequest,
        expectedRevision(body),
        owner,
      )
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      if (mutationR.data.changed) {
        try {
          options.projectOrganizeAfterPersistence?.()
        } catch {
          // Background integrations must not turn a successful persistence into a failed organization.
        }
        const applicationR = await options.caddyApplication.projectChange()
        if (!applicationR.success) return resultErrorResponse(applicationR, false, "caddy")
      }
      return successResponse(mutationR.data)
    }

    if (route.kind === "cloudflare-token") {
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const authorizationR = cloudflareTokenOwnerAuthorize(actorR.data, owner)
      if (!authorizationR.success) return resultErrorResponse(authorizationR, false, "projects")
      if (options.cloudflareCredentials === undefined) {
        return errorResponse(
          {
            code: "platform.internal",
            message: "Cloudflare credentials are unavailable.",
            op: "projectRegistryApiCloudflareTokenSet",
            status: 500,
          },
          false,
        )
      }

      const body = await requestBodyJson(request, false, maximumCloudflareTokenRequestBytes)
      if (body instanceof Response) return body
      const bodyRecord = recordValue(body)
      if (bodyRecord === undefined || typeof bodyRecord.token !== "string") {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Cloudflare API token is required.",
            op: "projectRegistryApiCloudflareTokenSet",
            status: 400,
          },
          false,
        )
      }
      if (!cloudflareTokenIsValid(bodyRecord.token)) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Cloudflare API token is invalid.",
            op: "projectRegistryApiCloudflareTokenSet",
            status: 400,
          },
          false,
        )
      }

      const updatedR = await options.cloudflareCredentials.tokenSet(owner, bodyRecord.token)
      if (!updatedR.success) {
        if (updatedR.code === "request.invalid") {
          return errorResponse(
            {
              code: "request.invalid",
              message: "Cloudflare API token is invalid.",
              op: updatedR.op,
              status: 400,
            },
            false,
          )
        }
        return errorResponse(
          {
            code: "platform.internal",
            message: "Cloudflare credentials could not be updated.",
            op: updatedR.op,
            status: 500,
          },
          false,
        )
      }
      return successResponse({ updated: true })
    }

    if (route.kind === "managed-service") {
      // Socket-only: the svc verbs are operator tools bound to kernel-derived
      // Unix identities, never browser sessions.
      if (context.transport !== "unix") {
        return errorResponse(
          { code: "api.not-found", message: "The route was not found.", op: "projectRegistryApiHandle", status: 404 },
          false,
        )
      }
      const services = options.managedServices
      if (services === undefined || !services.enabled) {
        return errorResponse(
          {
            code: "services.disabled",
            message: "Managed services are disabled.",
            op: "projectRegistryApiManagedServiceGate",
            status: 409,
            hint: "Set PROJECT_REGISTRY_SERVICES_ENABLED=true on the daemon and restart it, then retry.",
          },
          false,
        )
      }
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      let serviceInput: unknown = url.searchParams.get("service") ?? undefined
      if (request.method === "POST") {
        const body = await requestBodyJson(request, false)
        if (body instanceof Response) return body
        serviceInput = recordValue(body)?.service
      }
      const serviceR = managedServiceIdParse(serviceInput)
      if (!serviceR.success) return resultErrorResponse(serviceR, false, "projects")
      const target = { project: route.name, ...(serviceR.data === undefined ? {} : { service: serviceR.data }) }
      if (route.verb === "status") {
        const statusR = await services.status(actorR.data, target)
        if (!statusR.success) return resultErrorResponse(statusR, false, "projects")
        return successResponse({ services: statusR.data })
      }
      if (route.verb === "logs") {
        const linesR = managedServiceLinesParse(url.searchParams.get("lines"))
        if (!linesR.success) return resultErrorResponse(linesR, false, "projects")
        const follow = url.searchParams.get("follow") === "1"
        const logsR = await services.logs(actorR.data, target, linesR.data, follow)
        if (!logsR.success) return resultErrorResponse(logsR, false, "projects")
        const { stream, cancel } = logsR.data
        request.signal.addEventListener("abort", cancel, { once: true })
        return new Response(stream, {
          status: 200,
          headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
        })
      }
      const actionR = managedServiceActionSchema.options.includes(route.verb)
        ? await services.act(actorR.data, route.verb, target)
        : createResultErrorCode("projectRegistryApiManagedService", "Unknown action.", "request.invalid")
      if (!actionR.success) return resultErrorResponse(actionR, false, "projects")
      return successResponse({ service: actionR.data })
    }

    if (route.kind === "managed-aot-rebuild") {
      // Socket-only, same gate as the svc verbs: AOT compiles run as the service user.
      if (context.transport !== "unix") {
        return errorResponse(
          { code: "api.not-found", message: "The route was not found.", op: "projectRegistryApiHandle", status: 404 },
          false,
        )
      }
      const services = options.managedServices
      if (services === undefined || !services.enabled) {
        return errorResponse(
          {
            code: "services.disabled",
            message: "Managed services are disabled.",
            op: "projectRegistryApiManagedServiceGate",
            status: 409,
            hint: "Set PROJECT_REGISTRY_SERVICES_ENABLED=true on the daemon and restart it, then retry.",
          },
          false,
        )
      }
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const input = recordValue(body) ?? {}
      const project = input.project
      if (project !== undefined && (typeof project !== "string" || !projectNamePattern.test(project))) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Project name is invalid.",
            op: "projectRegistryApiAotRebuild",
            status: 400,
          },
          false,
        )
      }
      const rebuildR = await services.aotRebuild(actorR.data, {
        ...(project === undefined ? {} : { project }),
        force: input.force === true,
      })
      if (!rebuildR.success) return resultErrorResponse(rebuildR, false, "projects")
      return successResponse({ results: rebuildR.data })
    }

    if (route.kind === "dev-ls" || route.kind === "dev-up" || route.kind === "dev-down") {
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const authorizationR = devOwnerAuthorize(actorR.data, owner)
      if (!authorizationR.success) return resultErrorResponse(authorizationR, false, "projects")
      if (options.dev?.enabled !== true) {
        return errorResponse(
          {
            code: "dev.disabled",
            message: "Dev servers are disabled.",
            op: "projectRegistryApiDevGate",
            status: 409,
            hint: "Set PROJECT_REGISTRY_DEV_ENABLED=true on the daemon and restart it, then retry.",
          },
          false,
        )
      }
      if (route.kind === "dev-ls") {
        if (options.dev.tracking === undefined) {
          return errorResponse(
            {
              code: "platform.internal",
              message: "Dev lease tracking is unavailable.",
              op: "projectRegistryApiDevList",
              status: 500,
            },
            false,
          )
        }
        const leasesR = await options.dev.tracking.read()
        if (!leasesR.success) return resultErrorResponse(leasesR, false, "projects")
        const roots =
          options.dev.roots ?? (options.dev.projectsRoot === undefined ? [] : [{ path: options.dev.projectsRoot }])
        const leases = await devLeaseDirectoriesResolve(
          leasesR.data.leases.filter((lease) => lease.projectKey.owner === owner),
          roots,
          options.dev.commandFilesystem,
        )
        return successResponse({ leases: leases.map((lease) => devLeaseWithExpiry(lease)) })
      }
      if (route.kind === "dev-up") {
        const body = await requestBodyJson(request, false)
        if (body instanceof Response) return body
        const inputR = devUpInputParse(body)
        if (!inputR.success) return resultErrorResponse(inputR, false, "projects")
        if (options.dev?.tracking === undefined) {
          return errorResponse(
            {
              code: "platform.internal",
              message: "Dev lease tracking is unavailable.",
              op: "projectRegistryApiDevUp",
              status: 500,
            },
            false,
          )
        }
        if (options.dev.processRunner === undefined) {
          return errorResponse(
            {
              code: "caddy.unavailable",
              message: "Dev server spawning is not yet available.",
              op: "projectRegistryApiDevUp",
              status: 503,
            },
            false,
          )
        }
        if (options.dev.userResolve === undefined) {
          return errorResponse(
            {
              code: "platform.internal",
              message: "Dev user resolution is unavailable.",
              op: "projectRegistryApiDevUp",
              status: 500,
            },
            false,
          )
        }
        const snapshotR = await options.repository.read()
        if (!snapshotR.success) return resultErrorResponse(snapshotR, false, "projects")
        const upR = await devLeaseUpUseCase({
          user: owner,
          name: inputR.data.name,
          ...(inputR.data.ttlMs === undefined ? {} : { ttlMs: inputR.data.ttlMs }),
          ...(inputR.data.serviceId === undefined ? {} : { serviceId: inputR.data.serviceId }),
          ...(inputR.data.rootPath === undefined ? {} : { rootPath: inputR.data.rootPath }),
          ...(inputR.data.directory === undefined ? {} : { directory: inputR.data.directory }),
          ...(inputR.data.directoryExplicit === undefined ? {} : { directoryExplicit: inputR.data.directoryExplicit }),
          projects: snapshotR.data.projects,
          ...(useCaseOptions.portRange === undefined ? {} : { portRange: useCaseOptions.portRange }),
          tracking: options.dev.tracking,
          runner: options.dev.processRunner,
          userResolve: options.dev.userResolve,
          ...(options.dev.projectsRoot === undefined ? {} : { projectsRoot: options.dev.projectsRoot }),
          ...(options.dev.roots === undefined ? {} : { roots: options.dev.roots }),
          ...(options.dev.defaultTtlMs === undefined ? {} : { defaultTtlMs: options.dev.defaultTtlMs }),
          ...(options.dev.healthTimeoutMs === undefined ? {} : { healthTimeoutMs: options.dev.healthTimeoutMs }),
          ...(options.dev.commandFilesystem === undefined ? {} : { commandFilesystem: options.dev.commandFilesystem }),
          ...(options.dev.command === undefined ? {} : { command: options.dev.command }),
          ...(options.dev.pathValue === undefined ? {} : { pathValue: options.dev.pathValue }),
          ...(options.dev.fetch === undefined ? {} : { fetch: options.dev.fetch }),
          ...(options.dev.clock === undefined ? {} : { clock: options.dev.clock }),
          ...(options.dev.wait === undefined ? {} : { wait: options.dev.wait }),
        })
        if (!upR.success) return resultErrorResponse(upR, false, "projects")
        return successResponse(devLeaseWithExpiry(upR.data))
      }
      if (options.dev?.tracking === undefined) {
        return errorResponse(
          {
            code: "platform.internal",
            message: "Dev lease tracking is unavailable.",
            op: "projectRegistryApiDevDown",
            status: 500,
          },
          false,
        )
      }
      if (options.dev.processRunner === undefined) {
        return errorResponse(
          {
            code: "caddy.unavailable",
            message: "Dev server stopping is not yet available.",
            op: "projectRegistryApiDevDown",
            status: 503,
          },
          false,
        )
      }
      const downUrl = new URL(request.url)
      const directory = downUrl.searchParams.get("directory")
      const all = downUrl.searchParams.get("all")
      const directoryExplicit = downUrl.searchParams.get("directoryExplicit")
      if (
        (directory !== null && (!directory.startsWith("/") || directory.length > 4096 || directory.includes("\0"))) ||
        (all !== null && all !== "true" && all !== "false") ||
        (directoryExplicit !== null && directoryExplicit !== "true" && directoryExplicit !== "false")
      ) {
        return resultErrorResponse(
          createResultErrorCode("projectRegistryApiDevDown", "Invalid dev down selection.", "request.invalid"),
          false,
          "projects",
        )
      }
      let uid: number | undefined
      if (directoryExplicit === "true") {
        if (options.dev.userResolve === undefined)
          return resultErrorResponse(
            createResultError("projectRegistryApiDevDown", "Dev user resolution is unavailable."),
            false,
            "projects",
          )
        const userR = await options.dev.userResolve(owner)
        if (!userR.success) return resultErrorResponse(userR, false, "projects")
        uid = userR.data.uid
      }
      const downR = await devLeaseDownUseCase({
        user: owner,
        ...(uid === undefined ? {} : { uid, directoryExplicit: true }),
        name: route.name,
        ...(directory === null ? {} : { directory }),
        ...(all === null ? {} : { all: all === "true" }),
        roots:
          options.dev.roots ?? (options.dev.projectsRoot === undefined ? [] : [{ path: options.dev.projectsRoot }]),
        ...(options.dev.commandFilesystem === undefined ? {} : { filesystem: options.dev.commandFilesystem }),
        tracking: options.dev.tracking,
        runner: options.dev.processRunner,
      })
      if (!downR.success) return resultErrorResponse(downR, false, "projects")
      return successResponse(downR.data)
    }

    if (route.kind === "default-domain") {
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const authorizationR = await projectOwnerAuthorize(resolvedAccess, actorR.data, owner)
      if (!authorizationR.success) return resultErrorResponse(authorizationR, false, "projects")

      if (request.method === "GET") {
        const entryR = await options.repository.getUserDefaultDomain(owner)
        if (!entryR.success) return resultErrorResponse(entryR, false, "projects")

        const environmentDomain = options.defaultUserDomains?.[owner]
        if (entryR.data.domain === null) {
          return successResponse({ owner, domain: null, source: "explicit", revision: entryR.data.revision })
        }
        if (entryR.data.domain !== undefined) {
          return successResponse({
            owner,
            domain: entryR.data.domain,
            source: "explicit",
            revision: entryR.data.revision,
          })
        }
        if (environmentDomain !== undefined) {
          const environmentDomainR = projectDomainValidate(environmentDomain, "projectRegistryApiDefaultDomainGet")
          if (!environmentDomainR.success) return resultErrorResponse(environmentDomainR, false, "projects")
          return successResponse({
            owner,
            domain: environmentDomainR.data,
            source: "environment",
            revision: entryR.data.revision,
          })
        }
        return successResponse({ owner, domain: null, source: "none", revision: entryR.data.revision })
      }

      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body

      let domain: string | null
      if (request.method === "PUT") {
        const bodyRecord = recordValue(body)
        const domainR = projectDomainValidate(bodyRecord?.domain, "projectRegistryApiDefaultDomainSet")
        if (!domainR.success) {
          return errorResponse(
            {
              code: "request.invalid",
              message: domainR.errorMessage,
              op: domainR.op,
              status: 400,
            },
            false,
          )
        }
        domain = domainR.data
      } else {
        domain = null
      }

      const mutationR = await options.repository.setUserDefaultDomain(owner, domain, {
        actor: actorR.data.username,
        ...expectedRevision(body),
      })
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      return successResponse(mutationR.data)
    }

    if (route.kind === "zone-audit") {
      if (options.zoneGuard === undefined) {
        return errorResponse(
          {
            code: "zones.unavailable",
            message: "Zone guard is unavailable.",
            op: "projectRegistryApiZoneAudit",
            status: 503,
          },
          false,
        )
      }
      const auditR = await options.zoneGuard.audit({ zone: route.zone, fix: request.method === "POST", username })
      if (!auditR.success) {
        const code = auditR.code
        const status = code === undefined ? undefined : apiFailureStatus[code]
        if (code === undefined || status === undefined || !code.startsWith("zones.")) {
          return resultErrorResponse(auditR, false, "caddy")
        }
        return errorResponse(
          { code, message: auditR.errorMessage, op: auditR.op, status, retryable: code === "zones.unavailable" },
          false,
        )
      }
      return successResponse(auditR.data)
    }

    if (route.kind === "regenerate") {
      const regeneratedR = await options.caddyApplication.regenerate({
        allowRouteDrop: url.searchParams.get("force") === "1",
      })
      if (!regeneratedR.success) return resultErrorResponse(regeneratedR, route.legacy, "caddy")
      return successResponse(regeneratedR.data)
    }

    if (route.kind === "version") return successResponse({ version: projectRegistryVersion })

    if (route.kind === "docs") {
      const projectsR = await projectListUseCase(useCaseOptions, { owner })
      if (!projectsR.success) return resultErrorResponse(projectsR, route.legacy, "projects")
      const docsR = await projectDocsUrlsUseCase({
        actor: { subject: null, username, role: "own" },
        projectList: async () => createResult(projectsR.data.projects),
        owner,
        projectName: route.name,
        relativePath: url.searchParams.get("path") ?? "",
        scheme: url.searchParams.get("scheme") ?? undefined,
      })
      if (docsR.success) return successResponse(docsR.data)
      if (route.legacy) {
        const status =
          docsR.code === "projects.not-found"
            ? 404
            : [
                  "documentation.disabled",
                  "documentation.invalid-options",
                  "documentation.invalid-path",
                  "projects.disabled",
                ].includes(docsR.code ?? "")
              ? 400
              : 500
        return legacyDocsErrorResponse(docsR, status)
      }
      return resultErrorResponse(docsR, false, "projects")
    }

    if (route.kind === "docs-publication") {
      const body = await requestBodyJson(request, false, 1_100_000)
      if (body instanceof Response) return body
      const bodyRecord = recordValue(body)
      const sourcePath = bodyRecord?.sourcePath
      const markdown = bodyRecord?.markdown
      const pagePath =
        typeof bodyRecord?.pagePath === "string"
          ? projectDocsPagePathNormalize(bodyRecord.pagePath)
          : bodyRecord?.pagePath
      if (
        bodyRecord === undefined ||
        typeof sourcePath !== "string" ||
        !isAbsolute(sourcePath) ||
        resolve(sourcePath) !== sourcePath ||
        sourcePath.includes("\0") ||
        typeof markdown !== "string" ||
        Buffer.byteLength(markdown, "utf8") > 1_048_576 ||
        (Object.hasOwn(bodyRecord, "pagePath") && !projectDocsPagePathIsValid(pagePath)) ||
        Object.hasOwn(bodyRecord, "expectedRevision")
      ) {
        return errorResponse(
          {
            code: "request.invalid",
            message:
              "Provide an absolute normalized sourcePath and markdown no larger than 1 MiB; expectedRevision is not accepted.",
            op: "projectDocsPublish",
            status: 400,
          },
          false,
        )
      }
      const store = options.docsPublicationStore
      if (store === undefined) {
        return errorResponse(
          {
            code: "documentation.storage-unavailable",
            message: "Managed documentation storage is not configured.",
            op: "projectDocsPublish",
            status: 503,
          },
          false,
        )
      }
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const authorizationR = await projectOwnerAuthorize(resolvedAccess, actorR.data, owner)
      const granted =
        !authorizationR.success &&
        authorizationR.code === "projects.forbidden" &&
        Object.hasOwn(options.docsPublishers ?? {}, owner) &&
        options.docsPublishers?.[owner]?.includes(actorR.data.username) === true
      if (!authorizationR.success && !granted) return resultErrorResponse(authorizationR, false, "projects")
      // The grant is confined to this operation and owner; other API use cases keep the original access.
      const publicationAccess = granted
        ? {
            actorResolve: async () => createResult(actorR.data),
            ownerRoleResolve: async (requestedOwner: string) =>
              requestedOwner === owner
                ? createResult("shared-member" as const)
                : resolvedAccess.ownerRoleResolve(requestedOwner),
          }
        : resolvedAccess
      if (granted) {
        const grantAuthorizationR = await projectOwnerAuthorize(publicationAccess, actorR.data, owner)
        if (!grantAuthorizationR.success) return resultErrorResponse(grantAuthorizationR, false, "projects")
      }
      const publicationUseCaseOptions = { ...useCaseOptions, access: publicationAccess }

      const defaultDomainR = await options.repository.getUserDefaultDomain(owner)
      if (!defaultDomainR.success) return resultErrorResponse(defaultDomainR, false, "projects")
      const projectsR = await projectListUseCase(publicationUseCaseOptions, { owner })
      if (!projectsR.success) return resultErrorResponse(projectsR, false, "projects")
      const managedProject = projectsR.data.projects.find((project) => project.name === "docs")
      const directory = store.directory(owner)
      const managedProjectValid = (project: Project): boolean =>
        project.labels?.["project-registry.managed-docs"] === "true" &&
        project.services.some(
          (service) =>
            typeof service !== "string" &&
            service.caddy?.docsPath === directory &&
            service.caddy?.path === directory &&
            service.caddy?.docs === true &&
            service.caddy?.disabled !== true &&
            service.caddy?.kind === "static" &&
            service.caddy.staticAllow?.length === 2 &&
            service.caddy.staticAllow.includes("/docs") &&
            service.caddy.staticAllow.includes("/docs/*") &&
            service.ownership !== "external",
        )
      if (managedProject !== undefined) {
        if (!managedProjectValid(managedProject)) {
          return errorResponse(
            {
              code: "projects.conflict",
              message: "An unrelated project named docs already exists; it was not modified.",
              op: "projectDocsPublish",
              status: 409,
            },
            false,
          )
        }
      } else {
        if (typeof defaultDomainR.data.domain !== "string" || defaultDomainR.data.domain.trim() === "") {
          return errorResponse(
            {
              code: "documentation.default-domain-required",
              message: "Set an owner default domain before publishing fallback documentation.",
              op: "projectDocsPublish",
              status: 409,
            },
            false,
          )
        }
        const mutationR = await projectCreate(
          publicationUseCaseOptions,
          {
            owner,
            name: "docs",
            labels: { "project-registry.managed-docs": "true" },
            caddy: {
              domains: [`docs.${defaultDomainR.data.domain}`],
              docs: true,
              docsPath: directory,
              path: directory,
              staticAllow: ["/docs", "/docs/*"],
              kind: "static",
              networkVisibility: "public",
            },
          },
          { expectedRevision: projectsR.data.revision },
          options.projectCreateAfterPersistence === undefined
            ? undefined
            : (project) => options.projectCreateAfterPersistence?.(project, { noDns: false }),
        )
        if (!mutationR.success) {
          if (mutationR.code !== "projects.conflict" && mutationR.code !== "projects.revision-conflict")
            return resultErrorResponse(mutationR, false, "projects")
          const retryR = await projectListUseCase(publicationUseCaseOptions, { owner })
          if (!retryR.success) return resultErrorResponse(retryR, false, "projects")
          const existing = retryR.data.projects.find((project) => project.name === "docs")
          if (existing === undefined) return resultErrorResponse(mutationR, false, "projects")
          if (!managedProjectValid(existing)) {
            return errorResponse(
              {
                code: "projects.conflict",
                message: "An unrelated project named docs already exists; it was not modified.",
                op: "projectDocsPublish",
                status: 409,
              },
              false,
            )
          }
        }
      }

      // Also retry an earlier failed apply on an already-persisted managed project.
      // The Caddy application skips unchanged configurations without reloading.
      const applicationR = await options.caddyApplication.projectChange()
      if (!applicationR.success) return resultErrorResponse(applicationR, false, "caddy")

      const publicationR = await store.publish(owner, sourcePath, markdown, pagePath as string | undefined)
      if (!publicationR.success) {
        return errorResponse(
          {
            code: "documentation.storage-failed",
            message: "The documentation could not be written to managed storage.",
            op: publicationR.op,
            status: 500,
          },
          false,
        )
      }
      const currentProjectsR = await projectListUseCase(publicationUseCaseOptions, { owner })
      if (!currentProjectsR.success) return resultErrorResponse(currentProjectsR, false, "projects")
      const fileUrlsR = await projectDocsUrlsUseCase({
        actor: { subject: actorR.data.subject, username: actorR.data.username, role: "own" },
        projectList: async () => createResult(currentProjectsR.data.projects),
        owner,
        projectName: "docs",
        relativePath: `/docs/${publicationR.data.file}`,
      })
      const indexUrlsR = await projectDocsUrlsUseCase({
        actor: { subject: actorR.data.subject, username: actorR.data.username, role: "own" },
        projectList: async () => createResult(currentProjectsR.data.projects),
        owner,
        projectName: "docs",
        relativePath: publicationR.data.index,
      })
      if (!fileUrlsR.success) return resultErrorResponse(fileUrlsR, false, "projects")
      if (!indexUrlsR.success) return resultErrorResponse(indexUrlsR, false, "projects")
      return successResponse({
        project: "docs",
        file: publicationR.data.file,
        index: publicationR.data.index,
        urls: fileUrlsR.data.urls,
        indexUrls: indexUrlsR.data.urls,
      })
    }

    if (route.kind === "access-logs" || route.kind === "self-access-logs") {
      const inputR = accessLogInputParse(url)
      if (!inputR.success) {
        return errorResponse(
          {
            code: "access-log.invalid-input",
            message: inputR.errorMessage,
            op: inputR.op,
            status: 400,
            ...accessLogHint("access-log.invalid-input"),
          },
          false,
        )
      }
      const logsR = await projectAccessLogListUseCase(
        { repository: options.repository, access: resolvedAccess, source: projectAccessLogSource },
        { owner, name: route.name },
        inputR.data,
      )
      if (!logsR.success) return accessLogErrorResponse(logsR)
      return successResponse(logsR.data)
    }

    if (route.kind === "project-reload") {
      // Re-reads the static roots' `_redirects`/`_headers` and reapplies Caddy when the
      // generated config changed (no forced reload). Same write check as fix-acl.
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const writeR = await projectOwnerAuthorize(resolvedAccess, actorR.data, owner)
      if (!writeR.success) return resultErrorResponse(writeR, false, "projects")
      const projectR = await projectGetUseCase(useCaseOptions, { owner, name: route.name })
      if (!projectR.success) return resultErrorResponse(projectR, false, "projects")
      const roots = [
        ...new Set(
          projectLocalCaddyEntries(projectR.data.project)
            .filter(({ caddy }) => !caddy.disabled && caddy.kind === "static")
            .map(({ caddy }) => caddy.path),
        ),
      ]
      if (roots.length === 0) {
        return errorResponse(
          {
            code: "projects.no-static-services",
            message: "This project has no static Caddy services to reload.",
            op: "projectRegistryApiReload",
            status: 409,
          },
          false,
        )
      }
      const applicationR = await options.caddyApplication.projectChange()
      if (!applicationR.success) return resultErrorResponse(applicationR, false, "caddy")
      if (!applicationR.data.applied) {
        // A deploy script must notice that the new rules are not live (e.g. route-drop guard, invalid config).
        return errorResponse(
          {
            code: "caddy.unavailable",
            message: "Caddy configuration was not applied; see project-registry status.",
            op: "projectRegistryApiReload",
            status: 503,
            retryable: true,
          },
          false,
        )
      }
      return successResponse({ ...applicationR.data, roots })
    }

    if (route.kind === "fix-acl") {
      // POST changes on-disk ACLs: an explicit write check, not the read path.
      const actorR = await resolvedAccess.actorResolve()
      if (!actorR.success) return resultErrorResponse(actorR, false, "projects")
      const writeR = await projectOwnerAuthorize(resolvedAccess, actorR.data, owner)
      if (!writeR.success) return resultErrorResponse(writeR, false, "projects")
      const projectR = await projectGetUseCase(useCaseOptions, { owner, name: route.name })
      if (!projectR.success) return resultErrorResponse(projectR, false, "projects")
      // Use the same local-route selector as Caddy generation: external and
      // Pages-only services are not served by this daemon's Caddy instance.
      const staticEntries = projectLocalCaddyEntries(projectR.data.project).filter(
        ({ caddy }) => !caddy.disabled && caddy.kind === "static",
      )
      const roots = new Set<string>()
      for (const { caddy } of staticEntries) {
        roots.add(caddy.path)
        if (caddy.docs !== true || !caddy.docsPath) continue

        // An explicit docsPath is a second Caddy filesystem root. Reject an
        // out-of-scope configured path before repairing any of the roots.
        const parts = caddy.docsPath.slice(1).split("/")
        if (
          !caddy.docsPath.startsWith("/") ||
          caddy.docsPath.includes("\0") ||
          parts.some((part) => !part || part === "." || part === "..") ||
          !(
            (owner === "shared" && sharedOwnerRootResolve(caddy.docsPath) !== undefined) ||
            (parts[0] === "home" &&
              parts[1] === owner &&
              ((parts[2] === "projects" && parts.length > 3) || (parts[2] === "wiki" && parts.length >= 3)))
          )
        ) {
          return errorResponse(
            {
              code: "projects.acl-repair-failed",
              message: `ACL repair failed for ${caddy.docsPath}: static root outside owner projects/wiki`,
              op: "projectRegistryApiFixAcl",
              status: 500,
            },
            false,
          )
        }
        roots.add(caddy.docsPath)
      }
      if (roots.size === 0) {
        return errorResponse(
          {
            code: "projects.no-static-services",
            message: "This project has no static Caddy services to repair.",
            op: "projectRegistryApiFixAcl",
            status: 409,
          },
          false,
        )
      }
      const results = []
      for (const root of roots) {
        const repairedR = await (options.projectStaticAclRepair ?? projectStaticAclRepair)(owner, root, undefined, {
          caddyUser: options.caddyUser,
        } satisfies ProjectStaticAclRepairOptions)
        if (!repairedR.success) {
          const completedRoots = results.map(({ root: completedRoot }) => completedRoot)
          return errorResponse(
            {
              code: "projects.acl-repair-failed",
              message: `Partial ACL repair (completed roots: ${completedRoots.length ? completedRoots.join(", ") : "none"}; failing root: ${root}): ${repairedR.errorMessage}`,
              op: repairedR.op,
              status: 500,
            },
            false,
          )
        }
        results.push(repairedR.data)
      }
      return successResponse({ roots: results })
    }

    if (request.method !== "GET" && route.kind === "projects") {
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const bodyRecord = recordValue(body)
      if (bodyRecord !== undefined && typeof bodyRecord.owner === "string" && bodyRecord.owner.trim() !== owner) {
        return errorResponse(
          {
            code: "projects.forbidden",
            message: "Access is forbidden.",
            op: "projectRegistryApiCreate",
            status: 403,
          },
          false,
        )
      }
      const noDnsR = projectCreateNoDnsParse(bodyRecord)
      if (!noDnsR.success) return resultErrorResponse(noDnsR, route.legacy, "projects")
      let input: unknown = body
      if (bodyRecord !== undefined) {
        const typeR = projectTypeInputReject(bodyRecord)
        if (!typeR.success) return resultErrorResponse(typeR, route.legacy, "projects")
        const inputRecord = { ...bodyRecord }
        delete inputRecord.noDns
        input = { ...inputRecord, owner }
      }
      const mutationR = await projectCreate(
        useCaseOptions,
        input,
        expectedRevision(body),
        options.projectCreateAfterPersistence === undefined
          ? undefined
          : (project) => options.projectCreateAfterPersistence?.(project, { noDns: noDnsR.data }),
      )
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      const applicationR = await caddyProjectChange(options.caddyApplication, mutationR.data)
      if (applicationR !== undefined && "success" in applicationR && !applicationR.success) {
        return resultErrorResponse(applicationR, false, "caddy")
      }
      return jsonResponse({ success: true, data: mutationR.data }, 201)
    }

    if (route.kind === "project-pages-domains" && request.method === "GET") {
      const listR = await projectPagesDomainList(useCaseOptions, { owner, name: route.name })
      if (!listR.success) return resultErrorResponse(listR, false, "projects")
      return successResponse(listR.data)
    }

    if (route.kind === "project-pages-domains" || route.kind === "project-pages-domain") {
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const key = { owner, name: route.name }
      // Pages domains only change DNS state, so the Caddy application is not regenerated.
      const mutationR =
        route.kind === "project-pages-domains"
          ? await projectPagesDomainAdd(
              useCaseOptions,
              key,
              body,
              expectedRevision(body),
              options.projectEditAfterPersistence,
            )
          : await projectPagesDomainRemove(
              useCaseOptions,
              key,
              route.hostname,
              expectedRevision(body),
              options.projectEditAfterPersistence,
            )
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      return successResponse(mutationR.data)
    }

    if (route.kind === "project-pages-domain-adopt") {
      const adoptR = await projectPagesDomainAdopt(
        useCaseOptions,
        { owner, name: route.name },
        route.hostname,
        options.projectPagesDomainAdopt,
      )
      if (!adoptR.success) return resultErrorResponse(adoptR, false, "projects")
      return successResponse(adoptR.data)
    }

    if (route.kind === "project-service") {
      const body = await requestBodyJson(request, false)
      if (body instanceof Response) return body
      const mutationR = await projectServiceDelete(
        useCaseOptions,
        { owner, name: route.name },
        route.service,
        expectedRevision(body),
        options.projectEditAfterPersistence,
      )
      if (!mutationR.success) return resultErrorResponse(mutationR, false, "projects")
      const applicationR = await caddyProjectChange(options.caddyApplication, mutationR.data)
      if (applicationR !== undefined && "success" in applicationR && !applicationR.success) {
        return resultErrorResponse(applicationR, false, "caddy")
      }
      return successResponse(mutationR.data)
    }

    if (request.method !== "GET" && route.kind === "project") {
      const key = { owner, name: route.name }
      let mutationR: { success: true; data: ProjectRepositoryMutation } | ResultFailure

      if (request.method === "DELETE") {
        let mutationOptions: ProjectMutationOptions
        if (route.legacy) {
          const revisionR = await currentRevision(options.repository)
          if ("success" in revisionR) return resultErrorResponse(revisionR, true, "projects")
          mutationOptions = revisionR
        } else {
          const body = await requestBodyJson(request, false)
          if (body instanceof Response) return body
          mutationOptions = expectedRevision(body)
        }
        mutationR = await projectDelete(useCaseOptions, key, mutationOptions, options.projectDeleteAfterPersistence)
      } else {
        const body = await requestBodyJson(request, route.legacy)
        if (body instanceof Response) return body
        let input: unknown = body
        let mutationOptions: ProjectMutationOptions
        if (route.legacy) {
          const caddy = request.method === "PUT" ? legacyPutPatch(body) : legacyCaddyPatch(body)
          if (caddy === undefined) {
            return errorResponse(
              {
                code: "request.invalid",
                message:
                  request.method === "PUT"
                    ? "Port and domains are required on full replace."
                    : "The request body is invalid.",
                op: "projectRegistryApiLegacyEdit",
                status: 400,
              },
              true,
            )
          }
          input = request.method === "PUT" ? caddy : { caddy }
          const revisionR = await currentRevision(options.repository)
          if ("success" in revisionR) return resultErrorResponse(revisionR, true, "projects")
          mutationOptions = revisionR
        } else {
          const bodyRecord = recordValue(body)
          const typeR = projectTypeInputReject(bodyRecord)
          if (!typeR.success) return resultErrorResponse(typeR, false, "projects")
          if (bodyRecord !== undefined && typeof bodyRecord.owner === "string" && bodyRecord.owner.trim() !== owner) {
            return errorResponse(
              {
                code: "projects.forbidden",
                message: "Access is forbidden.",
                op: "projectRegistryApiEdit",
                status: 403,
              },
              false,
            )
          }
          mutationOptions = expectedRevision(body)
        }
        mutationR = await projectEdit(useCaseOptions, key, input, mutationOptions, options.projectEditAfterPersistence)
      }

      if (!mutationR.success) return resultErrorResponse(mutationR, route.legacy, "projects")
      const applicationR = await caddyProjectChange(options.caddyApplication, mutationR.data)
      if (applicationR !== undefined && "success" in applicationR && !applicationR.success) {
        return resultErrorResponse(applicationR, route.legacy, "caddy")
      }
      if (!route.legacy) return successResponse(mutationR.data)
      if (request.method === "DELETE") return successResponse({ deleted: route.name })

      const projectR = await projectGetUseCase(useCaseOptions, key)
      if (!projectR.success) return resultErrorResponse(projectR, true, "projects")
      return successResponse(legacyProjectMap(projectR.data.project))
    }

    if (route.kind === "project-by-port") {
      const projectsR = await projectListUseCase(useCaseOptions, { owner })
      if (!projectsR.success) return resultErrorResponse(projectsR, true, "projects")
      const project = projectsR.data.projects.find((entry) => {
        const legacyR = projectCanonicalToLegacy(entry)
        return legacyR.success && legacyR.data.caddy?.port === route.port
      })
      if (project === undefined) {
        return errorResponse(
          {
            code: "projects.not-found",
            message: `no project with port ${route.port}`,
            op: "projectDeleteByPort",
            status: 404,
          },
          true,
        )
      }

      const mutationR = await projectDelete(
        useCaseOptions,
        { owner, name: project.name },
        { expectedRevision: projectsR.data.revision },
        options.projectDeleteAfterPersistence,
      )
      if (!mutationR.success) return resultErrorResponse(mutationR, true, "projects")
      const applicationR = await caddyProjectChange(options.caddyApplication, mutationR.data)
      if (applicationR !== undefined && "success" in applicationR && !applicationR.success) {
        return resultErrorResponse(applicationR, true, "caddy")
      }
      return successResponse({ deleted: project.name })
    }

    if (route.kind === "projects") {
      const projectsR = await projectListUseCase(useCaseOptions, { owner: route.legacy ? owner : route.owner })
      if (!projectsR.success) return resultErrorResponse(projectsR, route.legacy, "projects")
      if (!route.legacy) return successResponse(projectsR.data)
      const projects = url.searchParams.get("templates") === "1" ? [] : projectsR.data.projects
      return successResponse(projects.map(legacyProjectMap))
    }

    if (route.kind === "project") {
      const projectR = await projectGetUseCase(useCaseOptions, { owner, name: route.name })
      if (!projectR.success) return resultErrorResponse(projectR, route.legacy, "projects")
      return successResponse(route.legacy ? legacyProjectMap(projectR.data.project) : projectR.data)
    }

    if (route.kind === "route-check") {
      const serviceParam = url.searchParams.get("service")
      if (serviceParam !== null && !serviceIdPattern.test(serviceParam)) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Service id is invalid.",
            op: "projectRegistryApiRouteCheck",
            status: 400,
          },
          false,
        )
      }
      const checkR = await routeCheckUseCase(
        useCaseOptions,
        serviceParam === null ? { owner, name: route.name } : { owner, name: route.name, service: serviceParam },
        options.routeCheckProbe === undefined ? {} : { probe: options.routeCheckProbe },
      )
      if (!checkR.success) return resultErrorResponse(checkR, route.legacy, "projects")
      return successResponse(checkR.data)
    }

    if (route.kind === "port-next") {
      // The port a new service would get right now: outside the port range, not held by a project, and not listened on.
      const snapshotR = await options.repository.read()
      if (!snapshotR.success) return resultErrorResponse(snapshotR, false, "projects")
      const listeningR = await projectListeningPortsRead(useCaseOptions)
      if (!listeningR.success) return resultErrorResponse(listeningR, false, "projects")
      const portR = projectPortNext(snapshotR.data.projects, useCaseOptions.portRange, undefined, listeningR.data)
      if (!portR.success) return resultErrorResponse(portR, false, "projects")
      return successResponse({ port: portR.data })
    }

    if (route.kind === "history") {
      const limit = historyLimitParse(url)
      if (limit === null) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "History limit must be a positive integer.",
            op: "projectRegistryApiHistory",
            status: 400,
          },
          route.legacy,
        )
      }
      const queryNames = url.searchParams.getAll("name")
      if (route.legacy && queryNames.length > 1) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Project name is invalid.",
            op: "projectRegistryApiHistory",
            status: 400,
          },
          true,
        )
      }
      const rawName = route.name ?? queryNames[0]
      const name = rawName === undefined ? undefined : segmentDecode(rawName, projectNamePattern)
      if (rawName !== undefined && name === undefined) {
        return errorResponse(
          {
            code: "request.invalid",
            message: "Project name is invalid.",
            op: "projectRegistryApiHistory",
            status: 400,
          },
          route.legacy,
        )
      }
      if (name !== undefined) {
        const historyR = await projectHistory(useCaseOptions, { owner, name }, limit)
        if (!historyR.success) return resultErrorResponse(historyR, route.legacy, "projects")
        return successResponse(historyR.data)
      }
      const historyR = await options.repository.ownerHistory(owner, limit)
      if (!historyR.success) return resultErrorResponse(historyR, route.legacy, "projects")
      return successResponse(historyR.data)
    }

    if (route.kind === "config") {
      const selector = url.searchParams.get("select") ?? undefined
      const actor = { subject: null, username, role: "own" as const }
      const inspectionR = await caddyConfigInspectUseCase({
        actor,
        configOptions: options.configOptions,
        selector,
        projectList: async () => {
          const projectsR = await projectListUseCase(useCaseOptions, { owner: username })
          if (!projectsR.success) return projectsR
          return createResult(projectsR.data.projects)
        },
      })
      if (!inspectionR.success) return resultErrorResponse(inspectionR, route.legacy, "caddy")
      if (!route.legacy) return successResponse(inspectionR.data)

      const data =
        url.searchParams.get("summary") === "1"
          ? inspectionR.data.summary.map((entry) => legacySummaryMap(entry as unknown as Record<string, unknown>))
          : selector === undefined
            ? inspectionR.data.config
            : inspectionR.data.routes
      if (url.searchParams.get("pretty") === "1" && url.searchParams.get("summary") !== "1") {
        return new Response(JSON.stringify(data, null, 2), { status: 200, headers: responseHeaders })
      }
      return successResponse(data)
    }

    try {
      const caddyStatus = options.caddyApplication.status()
      let cloudflareDns: ProjectRegistryDaemonCloudflareDnsStatus | undefined
      try {
        const dnsStatus = options.cloudflareDnsStatus?.()
        if (dnsStatus !== undefined) {
          let diagnosticOwner = context.transport === "unix" ? username : undefined
          if (context.transport === "http" && access !== undefined) {
            const actor = await access.actorResolve()
            if (actor.success) diagnosticOwner = actor.data.username
          }
          // Queue counts are daemon-wide operational metrics, but record and
          // project diagnostics are owner-scoped just like config inspection.
          cloudflareDns = {
            ...dnsStatus,
            errors: dnsStatus.errors.filter(
              (error) =>
                (diagnosticOwner !== undefined && error.owner === diagnosticOwner) ||
                (error.owner === undefined &&
                  error.project === undefined &&
                  error.hostname === undefined &&
                  error.recordId === undefined),
            ),
          }
        }
      } catch {
        // A failing DNS queue must not break Caddy status reads. Omitting the
        // field lets older or degraded daemons report Caddy health while the
        // CLI reports DNS status as unavailable instead of healthy.
        cloudflareDns = undefined
      }
      let privateDns: ProjectRegistryDaemonPrivateDnsStatus | undefined
      try {
        const dnsStatus = options.privateDnsStatus?.()
        if (dnsStatus !== undefined) {
          let diagnosticOwner = context.transport === "unix" ? username : undefined
          if (context.transport === "http" && access !== undefined) {
            const actor = await access.actorResolve()
            if (actor.success) diagnosticOwner = actor.data.username
          }
          // Queue counts are daemon-wide operational metrics, but record and
          // project diagnostics are owner-scoped just like config inspection.
          privateDns = {
            ...dnsStatus,
            errors: dnsStatus.errors.filter(
              (error) =>
                (diagnosticOwner !== undefined && error.owner === diagnosticOwner) ||
                (error.owner === undefined &&
                  error.project === undefined &&
                  error.hostname === undefined &&
                  error.recordId === undefined),
            ),
          }
        }
      } catch {
        // A failing DNS queue must not break Caddy status reads. Omitting the
        // field lets older or degraded daemons report Caddy health while the
        // CLI reports DNS status as unavailable instead of healthy.
        privateDns = undefined
      }
      let privateTls: ProjectRegistryDaemonPrivateTlsStatus | undefined
      try {
        const tlsStatus = options.privateTlsStatus?.()
        if (tlsStatus !== undefined) {
          let diagnosticOwner = context.transport === "unix" ? username : undefined
          if (context.transport === "http" && access !== undefined) {
            const actor = await access.actorResolve()
            if (actor.success) diagnosticOwner = actor.data.username
          }
          // Owner-scoped like the DNS diagnostics: TLS errors carry owner
          // and hostname only, so global entries stay visible to everyone.
          privateTls = {
            ...tlsStatus,
            errors: tlsStatus.errors.filter(
              (error) =>
                (diagnosticOwner !== undefined && error.owner === diagnosticOwner) ||
                (error.owner === undefined && error.hostname === undefined),
            ),
          }
        }
      } catch {
        // A failing TLS queue must not break Caddy status reads either.
        privateTls = undefined
      }
      return successResponse({
        ...caddyStatus,
        ...(cloudflareDns === undefined ? {} : { cloudflareDns }),
        ...(privateDns === undefined ? {} : { privateDns }),
        ...(privateTls === undefined ? {} : { privateTls }),
        ...(options.repository.historyPush === undefined
          ? {}
          : { historyPush: options.repository.historyPush.status() }),
      })
    } catch {
      return errorResponse(
        {
          code: "platform.internal",
          message: "Caddy status is unavailable.",
          op: "projectRegistryApiCaddyStatus",
          status: 500,
        },
        false,
      )
    }
  }

  return (request, context) =>
    Promise.resolve(handle(request, context)).catch(() => {
      let legacy = false
      try {
        legacy = !new URL(request.url).pathname.startsWith("/api/v1/")
      } catch {
        // Invalid URLs use the versioned error envelope.
      }
      return errorResponse(
        {
          code: "platform.internal",
          message: "The request could not be completed.",
          op: "projectRegistryApiHandle",
          status: 500,
        },
        legacy,
      )
    })
}
