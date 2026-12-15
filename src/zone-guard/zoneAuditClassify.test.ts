import { describe, expect, test } from "bun:test"
import type { CloudflareDnsRecord } from "../cloudflare/CloudflareDnsRecord.js"
import type { Project } from "../project/Project.js"
import type { ZoneAuditClassifyInput } from "./ZoneAuditClassifyInput.js"
import { zoneAuditClassify } from "./zoneAuditClassify.js"

const zone = "fixture.example"

function record(id: string, name: string, type: string, content: string, proxied = false): CloudflareDnsRecord {
  return { id, name, type, content, ttl: 1, proxied }
}

function row(name: string, domain: string, networkVisibility?: "public" | "private", disabled = false): Project {
  return {
    schemaVersion: 2,
    owner: "fixture-owner",
    name,
    services: [
      {
        id: "web",
        caddy: { port: 3000, domains: [domain], disabled, ...(networkVisibility ? { networkVisibility } : {}) },
      },
    ],
  } as unknown as Project
}

function classify(overrides: Partial<ZoneAuditClassifyInput>) {
  return zoneAuditClassify({
    zone,
    records: [],
    trackedRecordIds: [],
    projects: [],
    caddyPublicHostnames: [],
    allowedHostnames: [],
    reportOnlyHostnames: [],
    ...overrides,
  })
}

function verdicts(overrides: Partial<ZoneAuditClassifyInput>) {
  return classify(overrides).map((finding) => [finding.source, finding.hostname, finding.classification])
}

describe("zoneAuditClassify", () => {
  test("accepts the public exceptions: R2 custom domains, apex non-address and service-label TXT records", () => {
    expect(
      verdicts({
        records: [
          record("r2", "assets.fixture.example", "CNAME", "public.r2.dev", true),
          record("apex-txt", zone, "TXT", '"site-verification=fixture"'),
          record("apex-mx", zone, "MX", "mail.other.example"),
          record("acme", "_acme-challenge.app.fixture.example", "TXT", '"token"'),
        ],
      }),
    ).toEqual([
      ["cloudflare", "assets.fixture.example", "allowed"],
      ["cloudflare", zone, "allowed"],
      ["cloudflare", zone, "allowed"],
      ["cloudflare", "_acme-challenge.app.fixture.example", "allowed"],
    ])
  })

  test("allows only tracked Pages CNAMEs matching the owning project's desired hostname and target", () => {
    const project = {
      ...row("site", "other.fixture.example", "private"),
      pagesDomains: [{ hostname: "site.fixture.example", pagesProject: "fixture-pages", purpose: "primary" as const }],
    }
    const trackedRecord = {
      ...record("pages", "site.fixture.example", "CNAME", "fixture-pages.pages.dev", true),
      zoneId: "zone",
      zoneName: zone,
      projectKeys: [{ owner: project.owner, name: project.name }],
    }
    const run = (dnsRecord: CloudflareDnsRecord, tracking = [trackedRecord], projects = [project]) =>
      classify({ records: [dnsRecord], trackedRecords: tracking, projects })[0]!
    expect(
      run(record("pages", "SITE.fixture.example.", "CNAME", "FIXTURE-PAGES.pages.dev.", true)).classification,
    ).toBe("allowed")
    expect(
      run(record("untracked", "site.fixture.example", "CNAME", "fixture-pages.pages.dev", true)).classification,
    ).toBe("violation")
    expect(run(record("pages", "site.fixture.example", "CNAME", "other.pages.dev", true)).classification).toBe(
      "violation",
    )
    expect(
      run(record("pages", "site.fixture.example", "CNAME", "fixture-pages.pages.dev", true), [
        { ...trackedRecord, projectKeys: [{ owner: "other", name: "site" }] },
      ]).classification,
    ).toBe("violation")
    expect(
      run(record("pages", "site.fixture.example", "CNAME", "fixture-pages.pages.dev", true), [trackedRecord], [])
        .classification,
    ).toBe("violation")
  })

  test("report-only and allow-list entries win over every violation rule", () => {
    expect(
      verdicts({
        records: [
          record("voices", "voices.fixture.example", "A", "100.100.1.1"),
          record("listed", "listed.fixture.example", "A", "203.0.113.7", true),
        ],
        reportOnlyHostnames: ["voices.fixture.example"],
        allowedHostnames: ["listed.fixture.example"],
      }),
    ).toEqual([
      ["cloudflare", "voices.fixture.example", "report-only"],
      ["cloudflare", "listed.fixture.example", "allowed"],
    ])
  })

  test("flags untracked addresses, proxied records, tunnel CNAMEs and subdomain non-address records", () => {
    const findings = classify({
      records: [
        record("a", "stray.fixture.example", "A", "203.0.113.7"),
        record("tailnet", "tailnet.fixture.example", "A", "100.100.1.1"),
        record("proxied", "cdn.fixture.example", "AAAA", "2001:db8::1", true),
        record("tunnel", "tunnel.fixture.example", "CNAME", "abc.cfargotunnel.com"),
        record("mx", "mail.fixture.example", "MX", "mx.other.example"),
      ],
    })
    expect(findings.every((finding) => finding.classification === "violation")).toBe(true)
    expect(findings.map((finding) => finding.reason)).toEqual([
      "untracked record pointing to a public address",
      "untracked A record",
      "proxied record",
      "Cloudflare tunnel CNAME",
      "non-address record outside the zone apex",
    ])
  })

  test("a tracked tailnet record of a private row is registry-private; untracked or public-address ones are violations", () => {
    const projects = [row("app", "app.fixture.example", "private"), row("api", "api.fixture.example", "private")]
    const findings = classify({
      projects,
      trackedRecordIds: ["tracked", "tracked-public"],
      records: [
        record("tracked", "app.fixture.example", "A", "100.100.1.1"),
        record("tracked-public", "api.fixture.example", "A", "203.0.113.7"),
        record("untracked", "app.fixture.example", "AAAA", "fd7a:115c:a1e0::1"),
      ],
    })
    expect(findings.map((finding) => [finding.record?.id, finding.classification, finding.project?.name])).toEqual([
      ["tracked", "registry-private", "app"],
      ["tracked-public", "violation", "api"],
      ["untracked", "violation", "app"],
    ])
  })

  test("reports enabled public or unset-visibility registry rows and public Caddy hosts in the zone only", () => {
    const findings = classify({
      projects: [
        row("explicit", "explicit.fixture.example", "public"),
        row("unset", "unset.fixture.example"),
        row("disabled", "disabled.fixture.example", "public", true),
        row("elsewhere", "app.other.example", "public"),
      ],
      records: [record("elsewhere", "app.other.example", "A", "203.0.113.7")],
      caddyPublicHostnames: ["explicit.fixture.example", "app.other.example"],
    })
    expect(findings.map((finding) => [finding.source, finding.hostname, finding.classification])).toEqual([
      ["registry", "explicit.fixture.example", "violation"],
      ["registry", "unset.fixture.example", "violation"],
      ["caddy", "explicit.fixture.example", "violation"],
    ])
  })
})
