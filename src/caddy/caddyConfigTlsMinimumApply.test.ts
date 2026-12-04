import { expect, test } from "bun:test"
import type { CaddyConfig } from "./CaddyConfig.js"
import { caddyConfigTlsMinimumApply } from "./caddyConfigTlsMinimumApply.js"

test("TLS minimum covers every HTTPS policy and preserves HTTP-only servers", () => {
  const servers = {
    policies: {
      listen: [":443"],
      tls_connection_policies: [{ match: { sni: ["example.com"] }, protocol_min: "tls1.2" }, {}],
    },
    implicit: { listen: [":443"] },
    http: { listen: [":80"], automatic_https: { disable: true } },
  }
  const input = { apps: { http: { servers } } } as unknown as CaddyConfig
  const output = caddyConfigTlsMinimumApply(input, "tls1.3").apps.http.servers as unknown as typeof servers
  expect<unknown>(output.policies.tls_connection_policies).toEqual([
    { match: { sni: ["example.com"] }, protocol_min: "tls1.3" },
    { protocol_min: "tls1.3" },
  ])
  expect<unknown>(output.implicit).toEqual({ listen: [":443"], tls_connection_policies: [{ protocol_min: "tls1.3" }] })
  expect(output.http).toEqual(servers.http)
  expect<unknown>(input.apps.http.servers).toEqual(servers)
})

test("configured TLS 1.2 minimum never lowers an existing TLS 1.3 policy", () => {
  const input = {
    apps: {
      http: {
        servers: { srv0: { listen: [":443"], routes: [], tls_connection_policies: [{ protocol_min: "tls1.3" }] } },
      },
    },
  } as CaddyConfig
  const output = caddyConfigTlsMinimumApply(input, "tls1.2").apps.http.servers.srv0 as unknown as {
    tls_connection_policies: unknown[]
  }
  expect(output.tls_connection_policies).toEqual([{ protocol_min: "tls1.3" }])
})
