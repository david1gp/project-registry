import { describe, expect, test } from "bun:test"
import { projectRegistryCliArgumentsParse } from "./projectRegistryCliArgumentsParse.js"

describe("projectRegistryCliArgumentsParse", () => {
  test("parses schedule options and rejects injection and conflicting clears", () => {
    const base = ["project", "edit", "archive", "--service", "worker"]
    const parsed = projectRegistryCliArgumentsParse([
      ...base,
      "--service-schedule-calendar",
      "*-*-* 00/6:10:00",
      "--service-schedule-random-delay",
      "15min",
    ])
    expect(parsed.success && parsed.data.command).toMatchObject({
      kind: "project-edit",
      managed: { scheduleCalendar: "*-*-* 00/6:10:00", scheduleRandomDelay: "15min" },
    })
    expect(projectRegistryCliArgumentsParse([...base, "--clear-service-schedule"]).success).toBe(true)
    for (const extra of [
      ["--service-schedule-calendar", "daily\nExecStart=x"],
      ["--service-schedule-random-delay", "5s;bad"],
      ["--clear-service-schedule", "--service-schedule-calendar", "daily"],
    ]) {
      expect(projectRegistryCliArgumentsParse([...base, ...extra]).success).toBe(false)
    }
  })
  test.each([
    [["project", "list"], { kind: "project-list" }],
    [["project", "list", "--owner", "shared"], { kind: "project-list", owner: "shared" }],
    [["project", "get", "site", "--owner", "shared"], { kind: "project-get", name: "site", owner: "shared" }],
    [
      ["project", "create", "--owner", "shared"],
      { kind: "project-create", owner: "shared", name: undefined, caddy: {} },
    ],
    [
      ["project", "edit", "site", "--owner", "shared"],
      { kind: "project-edit", owner: "shared", name: "site", caddy: {} },
    ],
    [["project", "delete", "site", "--owner", "shared"], { kind: "project-delete", owner: "shared", name: "site" }],
    [
      ["project", "history", "site", "--owner", "shared"],
      { kind: "project-history", owner: "shared", name: "site", limit: undefined },
    ],
    [
      ["project", "move", "site", "--owner", "alice", "--to-owner", "shared", "--source-path-rewrite", "/old/=/new/"],
      {
        kind: "project-move",
        name: "site",
        owner: "alice",
        toOwner: "shared",
        sourcePathRewrite: { from: "/old/", to: "/new/" },
      },
    ],
    [["project", "list", "--section", "adaptive"], { kind: "project-list", section: "adaptive" }],
    [
      ["project", "list", "--section", "Adaptive", "--metadata", "code=https://github.com/foo,logo"],
      {
        kind: "project-list",
        section: "Adaptive",
        metadata: { code: "https://github.com/foo", logo: undefined },
      },
    ],
    [
      ["project", "list", "--metadata", "tier=gold", "--label", "env=prod"],
      {
        kind: "project-list",
        metadata: { tier: "gold", env: "prod" },
      },
    ],
    [["project", "get", "site"], { kind: "project-get", name: "site" }],
    [
      ["project", "create", "--name", "site", "--domain", "site.example"],
      { kind: "project-create", name: "site", caddy: { domains: ["site.example"] } },
    ],
    [
      ["project", "create", "--name", "site", "--no-dns"],
      { kind: "project-create", name: "site", noDns: true, caddy: {} },
    ],
    [["project", "create", "--name", "site"], { kind: "project-create", name: "site", caddy: {} }],
    [["project", "create"], { kind: "project-create", name: undefined, caddy: {} }],
    [
      ["project", "create", "--service", "api", "--ownership", "external"],
      { kind: "project-create", name: undefined, service: "api", ownership: "external", caddy: {} },
    ],
    [
      ["project", "edit", "site", "--label", "section=Interne"],
      { kind: "project-edit", name: "site", caddy: {}, labels: { section: "Interne" } },
    ],
    [["project", "edit", "site"], { kind: "project-edit", name: "site", caddy: {} }],
    [
      ["project", "edit", "site", "--service=api", "--ownership=registry"],
      { kind: "project-edit", name: "site", service: "api", ownership: "registry", caddy: {} },
    ],
    [["project", "delete", "site"], { kind: "project-delete", name: "site" }],
    [
      ["project", "delete", "site", "--service", "api"],
      { kind: "project-service-delete", name: "site", service: "api" },
    ],
    [["project", "fix-acl", "site"], { kind: "project-fix-acl", name: "site" }],
    [["project", "reload", "site"], { kind: "project-reload", name: "site" }],
    [["project", "reload", "site", "--owner", "shared"], { kind: "project-reload", name: "site", owner: "shared" }],
    [["perms"], { kind: "perms" }],
    [["perms", "--apply"], { kind: "perms", apply: true }],
    [["perms", "--all"], { kind: "perms", all: true }],
    [["perms", "--all", "--apply"], { kind: "perms", all: true, apply: true }],
    [["perms", "site"], { kind: "perms", project: "site" }],
    [["perms", "site", "--apply"], { kind: "perms", project: "site", apply: true }],
    [["delete", "--port", "4321"], { kind: "project-delete-by-port", port: 4321 }],
    [["delete", "--port=4321"], { kind: "project-delete-by-port", port: 4321 }],
    [["project", "history", "site"], { kind: "project-history", name: "site", limit: undefined }],
    [["project", "history", "site", "--limit", "5"], { kind: "project-history", name: "site", limit: 5 }],
    [
      ["project", "access-logs", "site"],
      { kind: "project-access-logs", name: "site", owner: undefined, limit: undefined, before: undefined },
    ],
    [
      ["project", "access-logs", "site", "--owner", "root", "--limit", "25", "--before=cursor"],
      { kind: "project-access-logs", name: "site", owner: "root", limit: 25, before: "cursor" },
    ],
    [["history", "--limit=7"], { kind: "history", limit: 7 }],
    [["project", "route-check", "site"], { kind: "route-check", name: "site" }],
    [["project", "route-check", "site", "--owner", "shared"], { kind: "route-check", name: "site", owner: "shared" }],
    [
      ["project", "edit", "site", "--service", "default", "--remove-service"],
      { kind: "project-edit", name: "site", service: "default", managed: { remove: true }, caddy: {} },
    ],
    [["project", "route-check", "site", "--service", "api"], { kind: "route-check", name: "site", service: "api" }],
    [
      ["project", "route-check", "site", "--service=api-preview"],
      { kind: "route-check", name: "site", service: "api-preview" },
    ],
    [["docs", "guide/intro.md"], { kind: "docs-local", path: "guide/intro.md", http: false }],
    [
      ["docs", "guide/intro.md", "--owner", "leo"],
      { kind: "docs-local", path: "guide/intro.md", http: false, owner: "leo" },
    ],
    [["docs", "guide/intro.md", "--http"], { kind: "docs-local", path: "guide/intro.md", http: true }],
    [["docs", "site", "guide/intro.md"], { kind: "docs", name: "site", path: "guide/intro.md", http: false }],
    [["docs", "site", "guide/intro.md", "--http"], { kind: "docs", name: "site", path: "guide/intro.md", http: true }],
    [["config"], { kind: "config", selector: undefined }],
    [["config", "apps.http.servers"], { kind: "config", selector: "apps.http.servers" }],
    [["status"], { kind: "status" }],
    [["regenerate"], { kind: "regenerate" }],
    [["regenerate", "--force"], { kind: "regenerate", force: true }],
    [["version"], { kind: "backend-version" }],
    [["user", "default-domain", "get"], { kind: "user-default-domain-get" }],
    [["user", "default-domain", "set", "Example.COM."], { kind: "user-default-domain-set", domain: "example.com" }],
    [["user", "default-domain", "unset"], { kind: "user-default-domain-unset" }],
    [["dev", "ls"], { kind: "dev-ls" }],
    [["port", "next"], { kind: "port-next" }],
    [["dev", "up", "site"], { kind: "dev-up", name: "site" }],
    [["dev", "up", "site", "--ttl", "3600000"], { kind: "dev-up", name: "site", ttlMs: 3600000 }],
    [["dev", "up", "site", "--ttl=60000"], { kind: "dev-up", name: "site", ttlMs: 60000 }],
    [
      ["dev", "up", "site", "--root", "/projects", "--service", "web"],
      { kind: "dev-up", name: "site", root: "/projects", service: "web" },
    ],
    [
      ["project", "edit", "site", "--service", "api", "--dev-command", "bun run ./api.ts --port {port}"],
      { kind: "project-edit", name: "site", service: "api", caddy: {}, devCommand: "bun run ./api.ts --port {port}" },
    ],
    [
      ["project", "edit", "site", "--service=api", "--clear-dev-command"],
      { kind: "project-edit", name: "site", service: "api", caddy: {}, clearDevCommand: true },
    ],
    [["dev", "down", "site"], { kind: "dev-down", name: "site" }],
    [["dev", "up", "site", "--dir", "../wt"], { kind: "dev-up", name: "site", directory: "../wt" }],
    [
      ["dev", "down", "site", "--dir=../wt", "--all"],
      { kind: "dev-down", name: "site", directory: "../wt", all: true },
    ],
    [["svc", "status", "archive"], { kind: "svc", verb: "status", name: "archive" }],
    [
      ["svc", "restart", "archive", "--service", "web"],
      { kind: "svc", verb: "restart", name: "archive", service: "web" },
    ],
    [
      ["svc", "logs", "archive", "-n", "50", "-f"],
      { kind: "svc", verb: "logs", name: "archive", lines: 50, follow: true },
    ],
    [
      [
        "project",
        "edit",
        "archive",
        "--service",
        "web",
        "--service-command",
        "bun run start --port {port}",
        "--service-env-file",
        ".env.production",
        "--autostart",
      ],
      {
        kind: "project-edit",
        name: "archive",
        service: "web",
        caddy: {},
        managed: { command: "bun run start --port {port}", envFile: ".env.production", autostart: true },
      },
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--clear-service-command", "--no-autostart"],
      {
        kind: "project-edit",
        name: "archive",
        service: "web",
        caddy: {},
        managed: { clearCommand: true, autostart: false },
      },
    ],
    [
      [
        "project",
        "edit",
        "scraper",
        "--service",
        "default",
        "--service-command",
        "podman run --publish 127.0.0.1:{port}:8080 localhost/scraper@sha256:abc",
        "--service-container",
        "podman",
        "--autostart",
      ],
      {
        kind: "project-edit",
        name: "scraper",
        service: "default",
        caddy: {},
        managed: {
          command: "podman run --publish 127.0.0.1:{port}:8080 localhost/scraper@sha256:abc",
          container: "podman",
          autostart: true,
        },
      },
    ],
    [
      ["project", "edit", "scraper", "--service", "default", "--clear-service-container"],
      { kind: "project-edit", name: "scraper", service: "default", caddy: {}, managed: { clearContainer: true } },
    ],
    [["user", "cloudflare-token", "set", "--token-stdin"], { kind: "user-cloudflare-token-set", tokenStdin: true }],
    [["--help"], { kind: "help" }],
    [["-V"], { kind: "version" }],
    [["--version", "--verbose"], { kind: "version", verbose: true }],
  ] as const)("parses %p", (args, command) => {
    const result = projectRegistryCliArgumentsParse(args)

    expect(result as unknown).toEqual({ success: true, data: { command, json: false, socket: undefined } })
  })

  test("accepts global options without treating a socket as identity", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "get",
      "site",
      "--json",
      "--socket=/run/project-registry/other.sock",
    ])

    expect(result).toEqual({
      success: true,
      data: {
        command: { kind: "project-get", name: "site" },
        json: true,
        socket: "/run/project-registry/other.sock",
      },
    })
  })

  test("parses repeated values, booleans, and all legacy-compatible Caddy flags", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "create",
      "--name=site",
      "--port",
      "4321",
      "--domain",
      "one.example",
      "--domain=two.example",
      "--path=/srv/site",
      "--kind",
      "static",
      "--access=internal",
      "--no-docs",
      "--browse",
      "--disabled",
      "--spa",
      "--header-up",
      "Host=localhost",
      "--header-up=X-Test=one=two",
      "--flush-interval",
      "-1",
    ])

    expect(result).toEqual({
      success: true,
      data: {
        command: {
          kind: "project-create",
          name: "site",
          caddy: {
            port: 4321,
            domains: ["one.example", "two.example"],
            path: "/srv/site",
            kind: "static",
            access: "internal",
            docs: false,
            browse: true,
            disabled: true,
            spa: true,
            headerUp: { Host: "localhost", "X-Test": "one=two" },
            flushInterval: -1,
          },
        },
        json: false,
        socket: undefined,
      },
    })
  })

  test("parses repeated oidc paths with append semantics", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "create",
      "--name=site",
      "--oidc-path",
      "/private/*",
      "--oidc-path=/admin/*",
    ])

    expect(result).toEqual({
      success: true,
      data: {
        command: { kind: "project-create", name: "site", caddy: { oidcPaths: ["/private/*", "/admin/*"] } },
        json: false,
        socket: undefined,
      },
    })
  })

  test("edits a service docs root with --docs-path", () => {
    const edited = projectRegistryCliArgumentsParse([
      "project",
      "edit",
      "sales",
      "--service=sales-web-prod",
      "--docs-path",
      "/projects/sales/docs",
    ])

    expect(edited).toEqual({
      success: true,
      data: {
        command: {
          kind: "project-edit",
          name: "sales",
          service: "sales-web-prod",
          caddy: { docsPath: "/projects/sales/docs" },
        },
        json: false,
        socket: undefined,
      },
    })
  })

  test("rejects --docs-path without a value", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "edit",
      "sales",
      "--service",
      "x",
      "--docs-path",
      "--json",
    ])

    expect(result.success).toBe(false)
  })

  test("clears oidc paths on edit", () => {
    const cleared = projectRegistryCliArgumentsParse(["project", "edit", "site", "--clear-oidc-paths"])

    expect(cleared).toEqual({
      success: true,
      data: {
        command: { kind: "project-edit", name: "site", caddy: { oidcPaths: [] } },
        json: false,
        socket: undefined,
      },
    })
  })

  test("parses repeatable label edits without unsafe key assignment", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "edit",
      "site",
      "--label",
      "team=platform",
      "--label=team=core",
      "--label",
      "__proto__=safe=value",
      "--remove-label",
      "old",
      "--remove-label=other",
      "--clear-labels",
    ])

    expect(result).toEqual({
      success: true,
      data: {
        command: {
          kind: "project-edit",
          name: "site",
          caddy: {},
          labels: { team: "core", ["__proto__"]: "safe=value" },
          removeLabels: ["old", "other"],
          clearLabels: true,
        },
        json: false,
        socket: undefined,
      },
    })
  })

  test("accepts labels on create and preserves empty values", () => {
    const result = projectRegistryCliArgumentsParse([
      "project",
      "create",
      "--name",
      "site",
      "--domain",
      "site.example",
      "--label",
      "team=",
      "--label=note=value=with=equals",
    ])

    expect(result).toMatchObject({
      success: true,
      data: { command: { labels: { team: "", note: "value=with=equals" } } },
    })
  })

  test.each([
    ["--docs", "--no-docs"],
    ["--browse", "--no-browse"],
    ["--disabled", "--enabled"],
    ["--spa", "--no-spa"],
  ])("rejects conflicting boolean pair %s/%s", (on, off) => {
    const result = projectRegistryCliArgumentsParse(["project", "edit", "site", on, off])

    expect(result).toMatchObject({ success: false, errorMessage: `Options ${on} and ${off} cannot be combined.` })
  })

  test.each([
    [[], "A command is required."],
    [["project", "get"], "Unknown command or invalid syntax: project get."],
    [["project", "list", "extra"], "Unknown command or invalid syntax: project list extra."],
    [["project", "list", "--limit", "2"], "Unknown command or invalid syntax: project list."],
    [["project", "edit", "site", "--name", "renamed"], "Option --name cannot edit an immutable project name."],
    [["project", "delete", "site", "--port", "4321"], "Unknown command or invalid syntax: project delete site."],
    [
      ["project", "delete", "site", "--service", "api", "--port", "4321"],
      "Unknown command or invalid syntax: project delete site.",
    ],
    [["delete", "--port", "0"], "Option --port requires an integer from 1 through 65535."],
    [["delete", "--port", "4321", "extra"], "Unknown command or invalid syntax: delete extra."],
    [["docs"], "Unknown command or invalid syntax: docs."],
    [["docs", "site", "guide.md", "extra"], "Unknown command or invalid syntax: docs site guide.md extra."],
    [["docs", "site", "guide.md", "--docs"], "Unknown command or invalid syntax: docs site guide.md."],
    [["project", "edit", "site", "--header-up", "invalid"], "Option --header-up requires K=V, got: invalid."],
    [["project", "edit", "site", "--label", "invalid"], "Option --label requires K=V, got: invalid."],
    [["project", "edit", "site", "--label", "=value"], "Option --label requires a non-blank key."],
    [["project", "edit", "site", "--remove-label", " "], "Option --remove-label requires a non-blank key."],
    [["project", "edit", "site", "--oidc-path"], "Option --oidc-path requires a path pattern."],
    [["project", "edit", "site", "--oidc-path", "--json"], "Option --oidc-path requires a path pattern."],
    [
      ["project", "edit", "site", "--oidc-path", "/private/*", "--clear-oidc-paths"],
      "Options --oidc-path and --clear-oidc-paths cannot be combined.",
    ],
    [
      ["project", "create", "--name", "site", "--domain", "site.example", "--clear-oidc-paths"],
      "Option --clear-oidc-paths is only valid for project edit.",
    ],
    [
      ["project", "create", "--name", "site", "--domain", "site.example", "--clear-labels"],
      "Options --remove-label and --clear-labels are only valid for project edit.",
    ],
    [["project", "edit", "site", "--port", "0"], "Option --port requires an integer from 1 through 65535."],
    [["project", "edit", "site", "--flush-interval=NaN"], "Option --flush-interval requires a finite number."],
    [["history", "--limit", "0"], "Option --limit requires a positive integer."],
    [["history", "--limit=9007199254740992"], "Option --limit requires a positive integer."],
    [["status", "--owner", "leo"], "Unknown command or invalid syntax: status."],
    [["project", "access-logs", "site", "--limit", "1001"], "Option --limit for access logs must not exceed 1000."],
    [["project", "access-logs", "site", "--owner", "../root"], "Option --owner requires a valid Unix username."],
    [["project", "access-logs", "site", "--before"], "Option --before requires a bounded cursor."],
    [["project", "access-logs", "site", "--before", "--json"], "Option --before requires a bounded cursor."],
    [["project", "access-logs", "site", "--before", "--limit", "25"], "Option --before requires a bounded cursor."],
    [["project", "access-logs", "site", "--before="], "Option --before requires a bounded cursor."],
    [
      ["project", "edit", "site", "--remove-service"],
      "Managed service options, including --remove-service, require --service.",
    ],
    [
      ["project", "edit", "site", "--service", "default", "--remove-service", "--autostart"],
      "Option --remove-service cannot be combined with managed service options.",
    ],
    [["project", "route-check"], "Unknown command or invalid syntax: project route-check."],
    [
      ["project", "route-check", "Site"],
      "Project names must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.",
    ],
    [
      ["project", "route-check", "site", "--service", "API"],
      "Option --service requires a service ID starting with a lowercase letter or digit and containing only lowercase letters, digits, and hyphens.",
    ],
    [
      ["project", "route-check", "site", "--service", ""],
      "Option --service requires a service ID starting with a lowercase letter or digit and containing only lowercase letters, digits, and hyphens.",
    ],
    [
      ["project", "route-check", "site", "--limit", "5"],
      "Unknown command or invalid syntax: project route-check site.",
    ],
    [["project", "create", "--ownership", "external"], "Option --ownership requires --service."],
    [["project", "edit", "site", "--ownership", "registry"], "Option --ownership requires --service."],
    [["project", "edit", "site", "--type", "private"], "Unknown option: --type."],
    [["status", "--force"], "Option --force is only valid with regenerate."],
    [["config", "--force"], "Option --force is only valid with regenerate."],
    [
      ["project", "edit", "site", "--service", "api", "--ownership", "local"],
      "Option --ownership must be registry or external.",
    ],
    [
      ["project", "edit", "site", "--service", "api", "--ownership", "internal"],
      "Option --ownership must be registry or external.",
    ],
    [["project", "access-logs", "site", "--follow"], "Unknown option: --follow."],
    [["user", "default-domain", "get", "extra"], "Unknown command or invalid syntax: user default-domain get extra."],
    [["user", "default-domain", "set"], "Unknown command or invalid syntax: user default-domain set."],
    [
      ["user", "default-domain", "set", "example.com", "extra"],
      "Unknown command or invalid syntax: user default-domain set example.com extra.",
    ],
    [["user", "default-domain", "set", "not a domain"], "domain is invalid"],
    [
      ["user", "default-domain", "unset", "example.com"],
      "Unknown command or invalid syntax: user default-domain unset example.com.",
    ],
    [["dev", "up"], "Unknown command or invalid syntax: dev up."],
    [["dev", "up", "site", "--root", "projects"], "Option --root requires an absolute directory path."],
    [["dev", "up", "site", "--dev-command", "vite"], "Unknown command or invalid syntax: dev up site."],
    [["dev", "down", "site", "--root", "/projects"], "Unknown command or invalid syntax: dev down site."],
    [
      ["project", "edit", "site", "--dev-command", "vite --port {port}"],
      "Options --dev-command and --clear-dev-command require --service.",
    ],
    [
      ["project", "edit", "site", "--service", "web", "--dev-command", "vite; rm -rf /"],
      "Option --dev-command requires an argv string without shell metacharacters, e.g. 'bun run dev -- --port {port}'.",
    ],
    [
      ["project", "edit", "site", "--service", "web", "--dev-command", "vite", "--clear-dev-command"],
      "Options --dev-command and --clear-dev-command cannot be combined.",
    ],
    [["dev", "ls", "extra"], "Unknown command or invalid syntax: dev ls extra."],
    [["port", "next", "3000"], "Usage: project-registry port next"],
    [["port", "list"], "Usage: project-registry port next"],
    [
      ["svc", "reload", "archive"],
      "Usage: project-registry svc status|logs|start|stop|restart|enable|disable <project> [--service <id>].",
    ],
    [["svc", "start", "archive", "-f"], "Options -n and -f are only valid for svc logs."],
    [["svc", "logs", "archive", "-n", "20000"], "Option -n must be at most 10000."],
    [["svc", "stop", "archive", "--port", "3000"], "svc only accepts --service, and -n/-f for logs."],
    [["project", "list", "-f"], "Unknown option: -f."],
    [
      ["project", "edit", "archive", "--autostart"],
      "Managed service options, including --remove-service, require --service.",
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--service-env-file", "../secrets/.env"],
      "Option --service-env-file requires a relative path inside the project directory, e.g. '.env.production'.",
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--service-command", "start.sh | tee"],
      "Option --service-command requires an argv string without shell metacharacters, e.g. 'bun run start --port {port}'.",
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--autostart", "--no-autostart"],
      "Options --autostart and --no-autostart cannot be combined.",
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--service-container", "docker"],
      "Option --service-container requires one of: podman.",
    ],
    [
      ["project", "edit", "archive", "--service", "web", "--service-container", "podman", "--clear-service-container"],
      "Options --service-container and --clear-service-container cannot be combined.",
    ],
    [["dev", "up", "site", "--port", "3000"], "Unknown command or invalid syntax: dev up site."],
    [
      ["dev", "up", "Site"],
      "Project names must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.",
    ],
    [["dev", "up", "site", "--ttl", "0"], "Option --ttl requires a positive integer of milliseconds up to 86400000."],
    [
      ["dev", "up", "site", "--ttl", "soon"],
      "Option --ttl requires a positive integer of milliseconds up to 86400000.",
    ],
    [
      ["dev", "up", "site", "--ttl", "86400001"],
      "Option --ttl requires a positive integer of milliseconds up to 86400000.",
    ],
    [["dev", "down", "site", "--ttl", "1000"], "Option --ttl is only valid for dev up."],
    [["dev", "ls", "--ttl", "1000"], "Option --ttl is only valid for dev up."],
    [["dev", "up", "site", "--all"], "Option --all is only valid for perms or dev down."],
    [["dev", "ls", "--all"], "Option --all is only valid for perms or dev down."],
    [["dev", "ls", "--dir", "."], "Option --dir is only valid for dev up or dev down."],
    [["dev", "up", "site", "--dir"], "Option --dir requires a directory path."],
    [["user", "cloudflare-token", "set"], "Cloudflare token command arguments are invalid."],
    [["user", "cloudflare-token", "set", "secret"], "Cloudflare token command arguments are invalid."],
    [["user", "cloudflare-token", "set", "--token", "secret"], "Cloudflare token command arguments are invalid."],
    [["user", "cloudflare-token", "set", "--token-stdin", "extra"], "Cloudflare token command arguments are invalid."],
    [
      ["user", "cloudflare-token", "set", "--token-stdin", "--token-stdin"],
      "Option --token-stdin may only be provided once.",
    ],
    [["status", "--socket"], "Option --socket requires a path."],
    [["status", "--json", "--json"], "Option --json may only be provided once."],
    [["--help", "--version"], "Options --help and --version cannot be combined."],
    [["version", "--verbose"], "Option --verbose requires --version or -V."],
    [["project", "create", "--no-dns", "--no-dns"], "Option --no-dns may only be provided once."],
    [["project", "access-logs", "site", "--no-dns"], "Unknown command or invalid syntax: project access-logs site."],
    [["project", "edit", "site", "--no-dns"], "Unknown command or invalid syntax: project edit site."],
    [["project", "list", "--apply"], "Option --apply is only valid for perms."],
    [["perms", "--apply", "--apply"], "Option --apply may only be provided once."],
    [["perms", "site", "extra"], "Unknown command or invalid syntax: perms site extra."],
    [["perms", "site", "--port", "3000"], "Unknown command or invalid syntax: perms site."],
    [
      ["perms", "Site"],
      "Project names must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.",
    ],
    [
      ["perms", "site", "--all"],
      "Usage: project-registry perms [project] [--apply] or project-registry perms --all [--apply].",
    ],
  ] as const)("rejects invalid arguments %p", (args, message) => {
    const result = projectRegistryCliArgumentsParse(args)

    expect(result).toMatchObject({ success: false, op: "projectRegistryCliArgumentsParse", errorMessage: message })
  })

  test("does not echo credential command arguments", () => {
    const suppliedCases: readonly (readonly string[])[] = [
      ["CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--token", "CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--token=CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--header-up", "CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--label=CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
    ]
    for (const supplied of suppliedCases) {
      const result = projectRegistryCliArgumentsParse(["user", "cloudflare-token", "set", ...supplied])

      expect(result).toMatchObject({
        success: false,
        op: "projectRegistryCliArgumentsParse",
        errorMessage: "Cloudflare token command arguments are invalid.",
      })
      expect(JSON.stringify(result)).not.toContain("CLOUDFLARE_TOKEN_PLACEHOLDER_20260911")
    }
  })

  test.each([
    ["project", "get", "Invalid_Name"],
    ["project", "history", "site/name"],
  ] as const)("rejects invalid project names for %s %s", (subject, action, name) => {
    const args = [subject, action, name]
    const result = projectRegistryCliArgumentsParse(args)

    expect(result).toMatchObject({
      success: false,
      errorMessage:
        "Project names must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.",
      hint: "Use a name such as 'my-project'.",
    })
  })

  test("documents the dev group in help", async () => {
    const { projectRegistryCliHelp } = await import("./projectRegistryCliHelp.js")

    expect(projectRegistryCliHelp).toContain(
      "dev up <project> [--dir <path>] [--root <path>] [--service <id>] [--ttl <ms>]",
    )
    expect(projectRegistryCliHelp).toContain("dev down <project>")
    expect(projectRegistryCliHelp).toContain("dev ls")
    expect(projectRegistryCliHelp).toContain("PROJECT_REGISTRY_DEV_ENABLED")
  })

  test("documents single-service deletion in help", async () => {
    const { projectRegistryCliHelp } = await import("./projectRegistryCliHelp.js")

    expect(projectRegistryCliHelp).toContain("project delete <name> [--service <id>]")
  })

  test("parses a project-owner claim and rejects invalid identifiers and options", () => {
    const parsed = projectRegistryCliArgumentsParse(["zitadel", "project-owner", "claim", "123"])
    expect(parsed.success && parsed.data.command).toEqual({ kind: "zitadel-project-owner-claim", projectId: "123" })
    for (const args of [
      ["claim"],
      ["claim", "not-a-project"],
      ["claim", "123", "extra"],
      ["claim", "123", "--owner", "other"],
    ]) {
      expect(projectRegistryCliArgumentsParse(["zitadel", "project-owner", ...args]).success).toBe(false)
    }
  })

  test("parses managed Pages domain commands with defaults and an explicit owner", () => {
    const parse = (...args: string[]) => {
      const parsed = projectRegistryCliArgumentsParse(["project", "pages-domain", ...args])
      return parsed.success ? parsed.data.command : parsed.errorMessage
    }
    expect(parse("list", "freewebkatalog", "--owner", "shared")).toEqual({
      kind: "project-pages-domain-list",
      name: "freewebkatalog",
      owner: "shared",
    })
    expect(
      parse("add", "freewebkatalog", "FreeWebKatalog.Contentoren.de.", "--pages-project", "freewebkatalog"),
    ).toEqual({
      kind: "project-pages-domain-add",
      name: "freewebkatalog",
      hostname: "freewebkatalog.contentoren.de",
      pagesProject: "freewebkatalog",
      purpose: "primary",
    })
    expect(
      parse("add", "site", "www.example.test", "--pages-project=site-www-redirect", "--purpose", "www-redirect"),
    ).toMatchObject({ purpose: "www-redirect", pagesProject: "site-www-redirect" })
    expect(parse("remove", "site", "example.test", "--owner", "shared")).toEqual({
      kind: "project-pages-domain-remove",
      name: "site",
      hostname: "example.test",
      owner: "shared",
    })
    expect(parse("adopt", "site", "example.test")).toEqual({
      kind: "project-pages-domain-adopt",
      name: "site",
      hostname: "example.test",
    })
  })

  test("rejects malformed Pages domain commands and Pages options on other commands", () => {
    const invalid = [
      ["project", "pages-domain"],
      ["project", "pages-domain", "list"],
      ["project", "pages-domain", "list", "site", "example.test"],
      ["project", "pages-domain", "add", "site", "example.test"],
      ["project", "pages-domain", "add", "site", "example.test", "--pages-project", "x.pages.dev"],
      ["project", "pages-domain", "add", "site", "app.pages.dev", "--pages-project", "x"],
      ["project", "pages-domain", "add", "site", "localhost", "--pages-project", "x"],
      ["project", "pages-domain", "add", "site", "example.test", "--pages-project", "x", "--purpose", "other"],
      ["project", "pages-domain", "remove", "site"],
      ["project", "pages-domain", "remove", "site", "example.test", "--pages-project", "x"],
      ["project", "pages-domain", "adopt", "site", "example.test", "--service", "web"],
      ["project", "pages-domain", "bogus", "site", "example.test"],
      ["project", "edit", "site", "--pages-project", "x"],
      ["project", "list", "--purpose", "primary"],
    ]
    for (const args of invalid) expect(projectRegistryCliArgumentsParse(args).success).toBe(false)
  })
})
