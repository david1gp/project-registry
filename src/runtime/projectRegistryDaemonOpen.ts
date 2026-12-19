import { createResult, createResultError, type PromiseResult, type Result } from "#result"
import { projectAccessCreate } from "../access/projectAccessCreate.js"
import type { CaddyApplicationOptions } from "../caddy/CaddyApplicationOptions.js"
import type { CaddyConfig } from "../caddy/CaddyConfig.js"
import { caddyApplicationCreate } from "../caddy/caddyApplicationCreate.js"
import { caddyConfigBaseMerge } from "../caddy/caddyConfigBaseMerge.js"
import { caddyConfigBaseRead } from "../caddy/caddyConfigBaseRead.js"
import { caddyConfigTlsMinimumApply } from "../caddy/caddyConfigTlsMinimumApply.js"
import { caddyInstanceTargetsResolve } from "../caddy/caddyInstanceTargetsResolve.js"
import { caddyPagesRulesReaderCreate } from "../caddy/caddyPagesRulesReaderCreate.js"
import { caddyProcessRunnerAsUser } from "../caddy/caddyProcessRunnerAsUser.js"
import { devLeaseTrackingCreate } from "../dev/devLeaseTrackingCreate.js"
import { devLeaseTrackingFilesystemDefault } from "../dev/devLeaseTrackingFilesystemDefault.js"
import { devLeaseTrackingPath } from "../dev/devLeaseTrackingPath.js"
import { posixUserDirectoryCreate } from "../identity/posixUserDirectoryCreate.js"
import { localDomainsCaddyConfigReconcileCreate } from "../local-domains/localDomainsCaddyConfigReconcileCreate.js"
import { projectPrivateTlsGateStateCreate } from "../project/projectPrivateTlsGate.js"
import { projectRepositoryOpen } from "../project-store/projectRepositoryOpen.js"
import { sessionStoreCreate } from "../session/sessionStoreCreate.js"
import { tokenReferenceStoreCreate } from "../session/tokenReferenceStoreCreate.js"
import { zitadelIdentityDirectoryCreate } from "../zitadel/zitadelIdentityDirectoryCreate.js"
import type { ProjectRegistryDaemon } from "./ProjectRegistryDaemon.js"
import type { ProjectRegistryDaemonBrowserAuth } from "./ProjectRegistryDaemonBrowserAuth.js"
import type { ProjectRegistryDaemonConfig } from "./ProjectRegistryDaemonConfig.js"
import type { ProjectRegistryDaemonOptions } from "./ProjectRegistryDaemonOptions.js"
import { projectRegistryDaemonCaddyTargetCreate } from "./projectRegistryDaemonCaddyTargetCreate.js"
import { projectRegistryDaemonConfigValidate } from "./projectRegistryDaemonConfigValidate.js"
import { projectRegistryDaemonCreate } from "./projectRegistryDaemonCreate.js"
import { projectRegistryDaemonPosixDefault } from "./projectRegistryDaemonPosixDefault.js"

function identityDependenciesCreate(
  options: ProjectRegistryDaemonOptions,
  config: ProjectRegistryDaemonConfig,
  posix: NonNullable<ProjectRegistryDaemonOptions["posix"]>,
): Result<ProjectRegistryDaemonBrowserAuth | undefined> {
  const op = "projectRegistryDaemonIdentityDependenciesCreate"
  if (options.browserAuth !== undefined) return createResult(options.browserAuth)
  if (config.zitadel === undefined) {
    return config.oidc === undefined
      ? createResult(undefined)
      : createResultError(op, "Zitadel runtime identity is not configured")
  }

  const identityR = zitadelIdentityDirectoryCreate({
    http: options.zitadelHttp ?? ((input, init) => globalThis.fetch(input, init)),
    issuer: config.zitadel.issuer,
    orgId: config.zitadel.orgId,
    projectId: config.zitadel.projectId,
    timeoutMs: config.loadTimeoutMs,
  })
  if (!identityR.success) return identityR

  const posixUsers = posixUserDirectoryCreate(posix)
  const tokenReferences =
    options.tokenReferences ?? tokenReferenceStoreCreate({ maxEntries: config.session.maxEntries })
  if (options.sessions !== undefined && options.tokenReferences === undefined) {
    return createResultError(op, "session storage must share its token-reference store")
  }
  const sessions =
    options.sessions ??
    sessionStoreCreate({
      tokenReferences,
      maxAgeSeconds: config.session.maxAgeSeconds,
      maxEntries: config.session.maxEntries,
    })
  return createResult({
    sessions,
    tokenReferences,
    identityDirectory: identityR.data,
    posixUsers,
    timeoutMs: config.loadTimeoutMs,
  })
}

function socketAccessResolveCreate(
  options: ProjectRegistryDaemonOptions,
  config: ProjectRegistryDaemonConfig,
  browserAuth: ProjectRegistryDaemonBrowserAuth | undefined,
): ProjectRegistryDaemonOptions["socketAccessResolve"] {
  if (options.socketAccessResolve !== undefined) return options.socketAccessResolve
  // User mode derives its owner-only actor from the verified private local socket,
  // not from the browser/network identity directory.
  if (config.mode === "user") return undefined
  if (config.zitadel === undefined || browserAuth === undefined) return undefined
  const serviceToken = config.zitadel.serviceToken
  return async (username) =>
    createResult(
      projectAccessCreate({
        identityDirectory: browserAuth.identityDirectory,
        posixUsers: browserAuth.posixUsers,
        transport: {
          transport: "unix",
          username,
          accessToken: serviceToken,
          timeoutMs: browserAuth.timeoutMs,
        },
      }),
    )
}

export async function projectRegistryDaemonOpen(
  options: ProjectRegistryDaemonOptions,
): PromiseResult<ProjectRegistryDaemon> {
  const op = "projectRegistryDaemonOpen"
  const configR = projectRegistryDaemonConfigValidate(options.config)
  if (!configR.success) return configR

  const posix = options.posix ?? projectRegistryDaemonPosixDefault()
  if (configR.data.mode === "root" && options.requireRoot !== false) {
    try {
      const root = posix.isRoot()
      if (!(await root)) return createResultError(op, "project-registryd must run as root")
    } catch {
      return createResultError(op, "root privilege check failed")
    }
  }

  const config = configR.data
  // The dev-lease sidecar is created once here and shared: daemonCreate owns
  // all writes (up/down/reaper) through this instance, so the write
  // serialization queue stays single-writer. Localhost-only dev leases
  // inject nothing into the Caddy config: no route injection, no access
  // log, and no activity source.
  const devTrackingR = devLeaseTrackingCreate({
    path: devLeaseTrackingPath(config.serverIpCachePath),
    filesystem: options.devTrackingFilesystem ?? devLeaseTrackingFilesystemDefault(),
  })
  if (!devTrackingR.success) return devTrackingR
  const devTracking = devTrackingR.data
  const instances = caddyInstanceTargetsResolve(config)
  // The TLS gate cell is shared by the tracker (writer, via daemonCreate)
  // and the private regenerate hook (reader). It exists only behind the
  // private-DNS switch on dual instances; otherwise both sides behave
  // exactly as if private TLS did not exist.
  const privateTlsGate =
    config.privateDns.enabled && config.caddyInstances !== undefined && instances.private !== undefined
      ? projectPrivateTlsGateStateCreate()
      : undefined
  let targets: CaddyApplicationOptions["targets"]
  if (config.caddyInstances !== undefined) {
    const publicR = await projectRegistryDaemonCaddyTargetCreate(instances.public, config)
    if (!publicR.success) return publicR
    targets = { public: publicR.data }
    if (instances.private !== undefined) {
      const privateR = await projectRegistryDaemonCaddyTargetCreate(
        instances.private,
        config,
        privateTlsGate === undefined
          ? undefined
          : {
              privateTls: {
                enabled: config.privateDns.enabled,
                snapshotCurrent: privateTlsGate.current,
                ...(config.privateDns.nodeAddress === undefined
                  ? {}
                  : { privateListenerAddresses: [config.privateDns.nodeAddress] }),
              },
            },
      )
      if (!privateR.success) return privateR
      targets.private = privateR.data
    }
  }
  const baseR =
    targets !== undefined || config.caddyBaseConfigPath === undefined
      ? createResult(undefined)
      : await caddyConfigBaseRead(config.caddyBaseConfigPath)
  if (!baseR.success) return baseR
  const localReconcile =
    config.localDomains === undefined ? undefined : localDomainsCaddyConfigReconcileCreate(config.localDomains)
  const caddyProcessRunner =
    options.caddyProcessRunner ??
    (config.mode === "user" || config.caddyUser === undefined || config.caddyGroup === undefined
      ? undefined
      : caddyProcessRunnerAsUser(config.caddyUser, config.caddyGroup))
  const authR = identityDependenciesCreate(options, config, posix)
  if (!authR.success) return authR
  const socketAccessResolve = socketAccessResolveCreate(options, config, authR.data)
  const repositoryR =
    options.repository === undefined
      ? await projectRepositoryOpen({
          dir: config.repositoryPath,
          branch: config.repositoryBranch,
          autoPush: config.gitPush,
          asyncPush: true,
        })
      : createResult(options.repository)
  if (!repositoryR.success) return repositoryR

  const caddyR =
    options.caddyApplication === undefined
      ? caddyApplicationCreate({
          repository: repositoryR.data,
          ...(targets === undefined
            ? {
                ...{
                  configReconcile: async (generated, projects) => {
                    // No baseline ownership is inferred from Registry/services metadata.
                    // Runtime intentionally grants no managedHosts replacement authority.
                    const mergedR = caddyConfigBaseMerge(generated, { baseConfig: baseR.data })
                    if (!mergedR.success) return mergedR
                    const merged = mergedR.data as unknown as CaddyConfig
                    const localR =
                      localReconcile === undefined ? createResult(merged) : await localReconcile(merged, projects)
                    if (!localR.success) return localR
                    return createResult(caddyConfigTlsMinimumApply(localR.data, config.caddyTlsProtocolMin))
                  },
                },
                configOptions: {
                  httpsListener: config.httpsListener,
                  oidc: config.oidc,
                  ...(config.caddyAccessLogRoot === undefined ? {} : { caddyAccessLogRoot: config.caddyAccessLogRoot }),
                },
                caddyBin: config.caddyBinary,
                adminUrl: config.caddyAdminUrl,
              }
            : { targets }),
          processRunner: caddyProcessRunner,
          fetch: options.caddyFetch,
          timer: options.timer,
          intervalMs: config.regenerationIntervalMs,
          // Pages `_redirects`/`_headers` of static roots; warnings go to the daemon log (journal).
          pagesRulesRead:
            options.pagesRulesRead ?? caddyPagesRulesReaderCreate({ log: (message) => console.warn(message) }),
          validationTimeoutMs: config.validationTimeoutMs,
          loadTimeoutMs: config.loadTimeoutMs,
          // Local reconciliation can introduce new versioned TLS paths at startup.
          // Never assume those generated files are already loaded by Caddy.
          initializeFromGeneratedConfig:
            config.localDomains === undefined &&
            instances.public.baseConfigPath === undefined &&
            instances.private?.baseConfigPath === undefined &&
            config.initializeFromGeneratedConfig,
        })
      : createResult(options.caddyApplication)
  if (!caddyR.success) return caddyR

  return projectRegistryDaemonCreate({
    ...options,
    requireRoot: config.mode === "user" ? false : options.requireRoot,
    config,
    repository: repositoryR.data,
    caddyApplication: caddyR.data,
    devTracking,
    posix,
    browserAuth: authR.data,
    ...(socketAccessResolve === undefined ? {} : { socketAccessResolve }),
    ...(privateTlsGate === undefined ? {} : { privateTlsGateState: privateTlsGate }),
  })
}
