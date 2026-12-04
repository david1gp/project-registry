import type { CaddyConfig } from "./CaddyConfig.js"

/** Apply the minimum after all config reconciliation, preserving stricter policies. */
export function caddyConfigTlsMinimumApply(config: CaddyConfig, minimum: "tls1.2" | "tls1.3"): CaddyConfig {
  const result = structuredClone(config)
  const servers = result.apps.http.servers as unknown as Record<string, Record<string, unknown>>
  for (const server of Object.values(servers)) {
    const policies = server.tls_connection_policies
    const listen = Array.isArray(server.listen) ? server.listen : []
    const automatic = server.automatic_https as { disable?: boolean } | undefined
    const servesTls =
      Array.isArray(policies) ||
      listen.some((address) => typeof address === "string" && /:443$/.test(address)) ||
      (automatic?.disable !== true && listen.some((address) => typeof address === "string" && !/:80$/.test(address)))
    if (!servesTls) continue
    const entries = Array.isArray(policies) && policies.length > 0 ? policies : [{}]
    server.tls_connection_policies = entries.map((policy) => ({
      ...policy,
      protocol_min: policy.protocol_min === "tls1.3" ? "tls1.3" : minimum,
    }))
  }
  return result
}
