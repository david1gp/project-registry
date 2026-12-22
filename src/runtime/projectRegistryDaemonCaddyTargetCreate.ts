import { createResult, type PromiseResult } from "#result"
import type { CaddyApplicationTarget } from "../caddy/CaddyApplicationTarget.js"
import type { CaddyConfig } from "../caddy/CaddyConfig.js"
import { caddyConfigBaseMerge } from "../caddy/caddyConfigBaseMerge.js"
import { caddyConfigBaseRead } from "../caddy/caddyConfigBaseRead.js"
import { caddyConfigPrivateTlsReconcileCreate } from "../caddy/caddyConfigPrivateTlsReconcile.js"
import { caddyConfigTlsMinimumApply } from "../caddy/caddyConfigTlsMinimumApply.js"
import type { CaddyInstanceTarget } from "../caddy/caddyInstanceTargetsResolve.js"
import { localDomainsCaddyConfigReconcileCreate } from "../local-domains/localDomainsCaddyConfigReconcileCreate.js"
import type { ProjectPrivateTlsGateSnapshot } from "../project/projectPrivateTlsGate.js"
import type { ProjectRegistryDaemonConfig } from "./ProjectRegistryDaemonConfig.js"

/**
 * Baselines are validated at open and re-read on every reconcile: a full `/load` replaces the whole live
 * config, so a baseline changed after open (e.g. apps.pki install_trust) must not be dropped. Running configs
 * are never inferred as baselines.
 */
export async function projectRegistryDaemonCaddyTargetCreate(
  target: CaddyInstanceTarget,
  config: ProjectRegistryDaemonConfig,
  options?: {
    privateTls?: {
      enabled: boolean
      snapshotCurrent: () => ProjectPrivateTlsGateSnapshot
      privateListenerAddresses?: readonly unknown[]
    }
  },
): PromiseResult<CaddyApplicationTarget> {
  const baseR =
    target.baseConfigPath === undefined ? createResult(undefined) : await caddyConfigBaseRead(target.baseConfigPath)
  if (!baseR.success) return baseR
  const localReconcile =
    config.localDomains === undefined ? undefined : localDomainsCaddyConfigReconcileCreate(config.localDomains)
  const privateTlsR =
    options?.privateTls === undefined
      ? createResult(undefined)
      : caddyConfigPrivateTlsReconcileCreate({
          enabled: options.privateTls.enabled,
          snapshotCurrent: options.privateTls.snapshotCurrent,
          ...(options.privateTls.privateListenerAddresses === undefined
            ? {}
            : { privateListenerAddresses: options.privateTls.privateListenerAddresses }),
        })
  if (!privateTlsR.success) return privateTlsR
  const privateTlsReconcile = privateTlsR.data

  return createResult({
    adminUrl: target.adminUrl,
    caddyBin: config.caddyBinary,
    configOptions: {
      httpsListeners: target.httpsListeners,
      oidc: config.oidc,
      ...(target.accessLogRoot === undefined ? {} : { caddyAccessLogRoot: target.accessLogRoot }),
    },
    ...{
      configReconcile: async (generated, projects) => {
        // No imported route ownership/replacement authority is inferred.
        const currentBaseR =
          target.baseConfigPath === undefined ? baseR : await caddyConfigBaseRead(target.baseConfigPath)
        if (!currentBaseR.success) return currentBaseR
        const mergedR = caddyConfigBaseMerge(generated, { baseConfig: currentBaseR.data })
        if (!mergedR.success) return mergedR
        let merged = mergedR.data as unknown as CaddyConfig
        if (privateTlsReconcile !== undefined) {
          const tlsR = await privateTlsReconcile(merged, projects)
          if (!tlsR.success) return tlsR
          merged = tlsR.data
        }
        // Localhost-only dev leases inject nothing: private-TLS
        // withholding and local reconciliation see exactly the project
        // routes, with no synthetic lease routes after them.
        const localR = localReconcile === undefined ? createResult(merged) : await localReconcile(merged, projects)
        if (!localR.success) return localR
        return createResult(caddyConfigTlsMinimumApply(localR.data, config.caddyTlsProtocolMin))
      },
    },
  })
}
