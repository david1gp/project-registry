import type { PromiseResult } from "#result"
import type { ProjectAccessLogRetentionReconcileOptions } from "../access-log/projectAccessLogRetentionReconcile.js"
import type { Project } from "../project/Project.js"
import type { ProjectRepository } from "../project-store/ProjectRepository.js"
import type { CaddyAdminLoadOptions } from "./CaddyAdminLoadOptions.js"
import type { CaddyApplicationTarget } from "./CaddyApplicationTarget.js"
import type { CaddyClock } from "./CaddyClock.js"
import type { CaddyConfig } from "./CaddyConfig.js"
import type { CaddyConfigValidateOptions } from "./CaddyConfigValidateOptions.js"
import type { CaddyFetch } from "./CaddyFetch.js"
import type { CaddyPagesRules } from "./CaddyPagesRules.js"
import type { CaddyTimer } from "./CaddyTimer.js"
import type { CaddyConfigOptions } from "./caddyConfigOptionsSchema.js"

export type CaddyApplicationOptions = {
  repository: Pick<ProjectRepository, "read">
  /** Cannot be combined with legacy configOptions/configReconcile/caddyBin/adminUrl. */
  targets?: { public: CaddyApplicationTarget; private?: CaddyApplicationTarget }
  configOptions?: CaddyConfigOptions
  configReconcile?: (config: CaddyConfig, projects: readonly Project[]) => PromiseResult<CaddyConfig>
  caddyBin?: CaddyConfigValidateOptions["caddyBin"]
  adminUrl?: CaddyAdminLoadOptions["adminUrl"]
  processRunner?: CaddyConfigValidateOptions["processRunner"]
  fetch?: CaddyFetch
  clock?: CaddyClock
  timer?: CaddyTimer
  intervalMs?: number
  maxRetries?: number
  retryDelayMs?: number
  validationTimeoutMs?: CaddyConfigValidateOptions["timeoutMs"]
  loadTimeoutMs?: CaddyAdminLoadOptions["timeoutMs"]
  initializeFromGeneratedConfig?: boolean
  /** Access-log retention reconciliation; defaults to projectAccessLogRetentionReconcile. Tests inject hooks here. */
  retentionReconcile?: (options: ProjectAccessLogRetentionReconcileOptions) => PromiseResult<true>
  /** Reads parsed `_redirects`/`_headers` per static root; omitted: no Pages rules are emitted. */
  pagesRulesRead?: (roots: readonly string[]) => Promise<ReadonlyMap<string, CaddyPagesRules>>
}
