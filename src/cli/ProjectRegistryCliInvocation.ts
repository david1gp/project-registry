import type { ProjectPagesDomain } from "../project/projectPagesDomainSchema.js"
import type { ProjectServiceOwnership } from "../project/projectServiceOwnershipSchema.js"
import type { ProjectRegistryCliCaddyOptions } from "./ProjectRegistryCliCaddyOptions.js"
import type { ProjectServicesManagedPatch } from "./projectServicesManagedApply.js"

export type ProjectRegistryCliInvocation = {
  command:
    | { kind: "help" }
    | { kind: "version"; verbose?: true }
    | { kind: "backend-version" }
    | { kind: "user-default-domain-get" }
    | { kind: "user-default-domain-set"; domain: string }
    | { kind: "user-default-domain-unset" }
    | { kind: "user-cloudflare-token-set"; tokenStdin: true }
    | {
        kind: "project-list"
        owner?: string
        section?: string
        metadata?: Record<string, string | undefined>
      }
    | { kind: "project-get"; name: string; owner?: string }
    | {
        kind: "project-create"
        owner?: string
        name?: string
        service?: string
        ownership?: ProjectServiceOwnership
        noDns?: boolean
        caddy: ProjectRegistryCliCaddyOptions
        labels?: Record<string, string>
      }
    | {
        kind: "project-edit"
        owner?: string
        name: string
        service?: string
        ownership?: ProjectServiceOwnership
        caddy: ProjectRegistryCliCaddyOptions
        labels?: Record<string, string>
        removeLabels?: string[]
        clearLabels?: boolean
        devCommand?: string
        clearDevCommand?: boolean
        managed?: ProjectServicesManagedPatch
      }
    | {
        kind: "project-move"
        name: string
        owner: string
        toOwner: string
        sourcePathRewrite?: { from: string; to: string }
      }
    | { kind: "project-delete"; name: string; owner?: string }
    | { kind: "project-service-delete"; name: string; service: string; owner?: string }
    | { kind: "project-fix-acl"; name: string }
    | { kind: "project-reload"; name: string; owner?: string }
    | { kind: "zitadel-project-owner-claim"; projectId: string }
    | { kind: "project-pages-domain-list"; name: string; owner?: string }
    | ({ kind: "project-pages-domain-add"; name: string; owner?: string } & ProjectPagesDomain)
    | { kind: "project-pages-domain-remove"; name: string; hostname: string; owner?: string }
    | { kind: "project-pages-domain-adopt"; name: string; hostname: string; owner?: string }
    | { kind: "perms"; project?: string; all?: true; apply?: true }
    | { kind: "project-delete-by-port"; port: number }
    | { kind: "project-history"; name: string; limit?: number; owner?: string }
    | { kind: "dev-up"; name: string; ttlMs?: number; service?: string; root?: string; directory?: string }
    | { kind: "dev-down"; name: string; directory?: string; all?: boolean }
    | { kind: "dev-ls" }
    | { kind: "port-next" }
    | {
        kind: "svc"
        verb: "status" | "logs" | "start" | "stop" | "restart" | "enable" | "disable"
        name: string
        service?: string
        lines?: number
        follow?: boolean
      }
    | { kind: "project-access-logs"; name: string; owner?: string; limit?: number; before?: string }
    | { kind: "route-check"; name: string; service?: string; owner?: string }
    | { kind: "history"; limit?: number }
    | { kind: "docs"; name: string; path: string; http: boolean }
    | { kind: "docs-local"; path: string; http: boolean; owner?: string }
    | { kind: "config"; selector?: string }
    | { kind: "regenerate"; force?: boolean }
    | { kind: "aot-rebuild"; name?: string; all?: true; force?: true }
    | { kind: "status" }
    | { kind: "zone-audit"; zone: string; fix: boolean }
    | { kind: "tailscale-split-dns-rollback"; owner?: string; stateFile?: string; stateDir?: string }
  json: boolean
  socket?: string
}
