import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import pkg from "../../package.json" with { type: "json" }
import { projectRegistryCliRun } from "./projectRegistryCliRun.js"

const project = {
  name: "site",
  user: "david",
  ownership: "registry",
  port: 4321,
  domains: ["site.example"],
  kind: "proxy",
  labels: {},
  access: "external",
}
const history = [{ sha: "1234567890abcdef", date: "2026-08-20T12:00:00Z", author: "Registry", message: "created" }]
const status = { desiredRevision: "new", appliedRevision: "old", pendingRevision: "new", pending: true }
const version = { version: pkg.version }
const defaultDomain = { owner: "david", domain: "example.com", source: "explicit", revision: "current" }
const accessLogPage = {
  records: [
    {
      level: "info",
      ts: 1_755_757_341.418,
      logger: "http.log.access.example",
      msg: "handled request",
      request: {
        method: "GET",
        host: "site.example",
        uri: "/?download=full",
        client_ip: "192.0.2.23",
        headers: {
          authorization: ["Bearer secret"],
          cookie: ["session=secret"],
        },
      },
      duration: 0.125,
      size: 42,
      status: 200,
      resp_headers: { "content-type": ["application/json"] },
    },
  ],
  next: "next-cursor",
  partial: false,
  malformedLines: 0,
}

function mutation(action: "create" | "edit" | "delete", changed = true) {
  return {
    action,
    key: { owner: "david", name: "site" },
    changed,
    revision: "next-revision",
    localCommit: { status: changed ? "committed" : "unchanged", revision: "next-revision" },
    push: { requested: false, status: "not-requested" },
  }
}

function defaultDomainMutation(action: "set" | "unset", domain: string | null, changed = true) {
  return {
    action,
    owner: "david",
    domain,
    changed,
    revision: "next-revision",
    localCommit: { status: changed ? "committed" : "unchanged", revision: "next-revision" },
    push: { requested: false, status: "not-requested" },
  }
}

function runOptions(data: unknown, paths: string[], stdout: string[], stderr: string[]) {
  return {
    environment: { USER: "david" },
    requestFetch: async (input: string | URL | Request) => {
      paths.push(new URL(String(input)).pathname + new URL(String(input)).search)
      return Response.json({ success: true, data })
    },
    stdout: (text: string) => stdout.push(text),
    stderr: (text: string) => stderr.push(text),
  }
}

function tokenStdin(value: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(value))
      controller.close()
    },
  })
}

describe("projectRegistryCliRun", () => {
  test.each([
    [["project", "list"], [project], "/api/v1/projects"],
    [["project", "list", "--owner", "david"], [project], "/api/v1/users/david/projects"],
    [["project", "get", "site-name"], project, "/projects/site-name"],
    [["project", "history", "site-name", "--limit", "2"], history, "/history?name=site-name&limit=2"],
    [["history"], history, "/history"],
    [["history", "--limit=3"], history, "/history?limit=3"],
    [["config"], { apps: {} }, "/config"],
    [["config", "apps.http servers"], [], "/config?select=apps.http+servers"],
    [["status"], status, "/api/v1/caddy/status"],
    [["port", "next"], { port: 3042 }, "/api/v1/ports/next"],
    [["version"], version, "/api/v1/version"],
  ] as const)("uses the read API path for %p", async (args, data, expectedPath) => {
    const paths: string[] = []
    const stdout: string[] = []
    const stderr: string[] = []

    const exitCode = await projectRegistryCliRun(args, runOptions(data, paths, stdout, stderr))

    expect(exitCode).toBe(0)
    expect(paths).toEqual([expectedPath])
    expect(stdout).toHaveLength(1)
    expect(stderr).toEqual([])
  })

  test("moves a project with the source revision and explicit destination", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const output: string[] = []
    const exit = await projectRegistryCliRun(
      ["project", "move", "site", "--owner", "alice", "--to-owner", "shared", "--source-path-rewrite", "/old/=/new/"],
      {
        environment: { USER: "alice" },
        requestFetch: async (input, init) => {
          requests.push({
            path: new URL(String(input)).pathname,
            method: init?.method ?? "GET",
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
          })
          return Response.json({
            success: true,
            data: init?.method === "POST" ? { changed: true } : { revision: "current" },
          })
        },
        stdout: (text) => output.push(text),
        stderr: (text) => output.push(text),
      },
    )
    expect(exit).toBe(0)
    expect(requests).toEqual([
      { path: "/api/v1/users/alice/projects/site", method: "GET", body: undefined },
      {
        path: "/api/v1/users/alice/projects/site/move",
        method: "POST",
        body: { expectedRevision: "current", toOwner: "shared", sourcePathRewrite: { from: "/old/", to: "/new/" } },
      },
    ])
    expect(output.join("")).toContain("moved alice/site to shared/site")
  })

  test("dispatches dev commands through the owner dev route and prints DEV_URL", async () => {
    const lease = {
      projectKey: { owner: "david", name: "site" },
      user: "david",
      port: 4300,
      unit: "dev-david-site.service",
      state: "active",
      ttlMs: 3600000,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    }
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const requestFetch = async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      const url = String(input)
      requests.push({
        path: new URL(url).pathname + new URL(url).search,
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      })
      if (init?.method === "POST") return Response.json({ success: true, data: lease })
      if (init?.method === "DELETE")
        return Response.json({
          success: true,
          data: { project: "site", owner: "david", stopped: true, directory: "/site", instance: "main" },
        })
      return Response.json({ success: true, data: { leases: [lease] } })
    }

    const outputs: string[] = []
    const options = {
      environment: { USER: "david" },
      requestFetch,
      stdout: (text: string) => outputs.push(text),
    }
    expect(
      await projectRegistryCliRun(
        ["dev", "up", "site", "--ttl", "3600000", "--root", "/projects", "--service", "web"],
        options,
      ),
    ).toBe(0)
    expect(await projectRegistryCliRun(["dev", "ls"], options)).toBe(0)
    expect(await projectRegistryCliRun(["dev", "down", "site", "--dir", ".", "--all"], options)).toBe(0)
    const cwd = await import("node:fs/promises").then(({ realpath }) => realpath(process.cwd()))

    expect(requests).toEqual([
      {
        path: "/api/v1/users/david/dev",
        method: "POST",
        body: { project: "site", directory: cwd, ttlMs: 3600000, root: "/projects", service: "web" },
      },
      { path: "/api/v1/users/david/dev", method: "GET", body: undefined },
      {
        path: `/api/v1/users/david/dev/site?${new URLSearchParams({ directory: cwd, directoryExplicit: "true", all: "true" })}`,
        method: "DELETE",
        body: undefined,
      },
    ])
    expect(outputs).toEqual([
      "DEV_URL=http://127.0.0.1:4300\nEXPIRES_AT=2023-11-14T23:13:20.000Z\nDEV_DIR=-\n",
      "PROJECT\tUSER\tSTATE\tPORT\tURL\tEXPIRES_AT\tINSTANCE\tDIR\nsite\tdavid\tactive\t4300\thttp://127.0.0.1:4300\texpires 2023-11-14T23:13:20.000Z\tmain\t-\n",
      "stopped david/site\n",
    ])
  })

  test("rejects old daemon responses for explicit checkout selections", async () => {
    const errors: string[] = []
    const options = {
      environment: { USER: "david" },
      stderr: (text: string) => errors.push(text),
      requestFetch: async () =>
        Response.json({ success: true, data: { project: "site", owner: "david", stopped: true } }),
    }
    expect(await projectRegistryCliRun(["dev", "up", "site", "--dir", "."], options)).toBe(1)
    expect(await projectRegistryCliRun(["dev", "down", "site", "--all"], options)).toBe(1)
    expect(errors.join("")).toContain("daemon is outdated")
  })

  test("shows checkout metadata and sends resolved override and default directories", async () => {
    const cwd = await import("node:fs/promises").then(({ realpath }) => realpath(process.cwd()))
    const parent = await import("node:fs/promises").then(({ realpath }) => realpath(".."))
    const lease = {
      projectKey: { owner: "david", name: "site" },
      user: "david",
      port: 4300,
      unit: "dev-david-site.service",
      state: "active",
      ttlMs: 3600000,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      directory: parent,
      instance: "wt12345678",
    }
    const requests: Array<{ url: URL; body?: unknown }> = []
    const outputs: string[] = []
    const options = {
      environment: { USER: "david" },
      stdout: (text: string) => outputs.push(text),
      requestFetch: async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
        requests.push({ url: new URL(String(input)), body: init?.body ? JSON.parse(String(init.body)) : undefined })
        return Response.json({
          success: true,
          data:
            init?.method === "POST"
              ? lease
              : init?.method === "DELETE"
                ? { project: "site", owner: "david", stopped: true }
                : { leases: [lease] },
        })
      },
    }
    expect(await projectRegistryCliRun(["dev", "up", "site", "--dir", ".."], options)).toBe(0)
    expect(await projectRegistryCliRun(["dev", "ls"], options)).toBe(0)
    expect(await projectRegistryCliRun(["dev", "down", "site"], options)).toBe(0)
    expect(requests[0]?.body).toEqual({ project: "site", directory: parent, directoryExplicit: true })
    expect(requests[2]?.url.searchParams.get("directory")).toBe(cwd)
    expect(outputs[0]).toContain(`DEV_DIR=${parent}\n`)
    expect(outputs[1]).toContain(`wt12345678\t${parent}\n`)
  })

  test("dispatches user default-domain commands through the owner route and selected socket", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown; unix: string | undefined }> = []
    const requestFetch = async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      requests.push({
        path: new URL(String(input)).pathname,
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        unix: init?.unix,
      })
      if (init?.method === "PUT")
        return Response.json({ success: true, data: defaultDomainMutation("set", "example.com") })
      if (init?.method === "DELETE") return Response.json({ success: true, data: defaultDomainMutation("unset", null) })
      return Response.json({ success: true, data: defaultDomain })
    }

    const outputs: string[] = []
    for (const args of [
      ["user", "default-domain", "get"],
      ["user", "default-domain", "set", "Example.COM."],
      ["user", "default-domain", "unset"],
    ]) {
      expect(
        await projectRegistryCliRun([...args, "--socket", "/run/project-registry/custom.sock"], {
          environment: { USER: "david" },
          requestFetch,
          stdout: (text) => outputs.push(text),
        }),
      ).toBe(0)
    }

    expect(requests).toEqual([
      {
        path: "/api/v1/users/david/default-domain",
        method: "GET",
        body: undefined,
        unix: "/run/project-registry/custom.sock",
      },
      {
        path: "/api/v1/users/david/default-domain",
        method: "GET",
        body: undefined,
        unix: "/run/project-registry/custom.sock",
      },
      {
        path: "/api/v1/users/david/default-domain",
        method: "PUT",
        body: { expectedRevision: "current", domain: "example.com" },
        unix: "/run/project-registry/custom.sock",
      },
      {
        path: "/api/v1/users/david/default-domain",
        method: "GET",
        body: undefined,
        unix: "/run/project-registry/custom.sock",
      },
      {
        path: "/api/v1/users/david/default-domain",
        method: "DELETE",
        body: { expectedRevision: "current" },
        unix: "/run/project-registry/custom.sock",
      },
    ])
    expect(outputs).toEqual([
      "david\texample.com\texplicit\n",
      "set david/default-domain\n",
      "unset david/default-domain\n",
    ])
  })

  test("reads one final token line ending and updates the current owner's Cloudflare credential", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown; unix: string | undefined }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["user", "cloudflare-token", "set", "--token-stdin", "--socket", "/run/project-registry/custom.sock"],
      {
        environment: { USER: "david" },
        stdin: tokenStdin("token-from-stdin\r\n"),
        requestFetch: async (input, init) => {
          requests.push({
            path: new URL(String(input)).pathname,
            method: init?.method ?? "GET",
            body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
            unix: (init as (RequestInit & { unix?: string }) | undefined)?.unix,
          })
          return Response.json({ success: true, data: { updated: true } })
        },
        stdout: (text) => stdout.push(text),
      },
    )

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      {
        path: "/api/v1/users/david/cloudflare-token",
        method: "PUT",
        body: { token: "token-from-stdin" },
        unix: "/run/project-registry/custom.sock",
      },
    ])
    expect(stdout).toEqual(["updated cloudflare-token\n"])
  })

  test("emits only the safe Cloudflare credential update envelope as JSON", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["user", "cloudflare-token", "set", "--token-stdin", "--json"], {
      environment: { USER: "david" },
      stdin: tokenStdin("token-for-json\n"),
      requestFetch: async () =>
        Response.json({ success: true, data: { updated: true, token: "server-must-not-be-printed" } }),
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(`${JSON.stringify({ success: true, data: { updated: true } })}\n`)
    expect(stdout.join("")).not.toContain("server-must-not-be-printed")
  })

  test("does not read stdin when the token flag is absent", async () => {
    const stderr: string[] = []
    const stdin = {
      getReader() {
        throw new Error("stdin must not be read")
      },
    } as unknown as ReadableStream<Uint8Array>

    const exitCode = await projectRegistryCliRun(["user", "cloudflare-token", "set"], {
      environment: { USER: "david" },
      stdin,
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(2)
    expect(stderr.join("")).toContain("Cloudflare token command arguments are invalid.")
  })

  test("does not echo invalid credential command arguments", async () => {
    const suppliedCases: readonly (readonly string[])[] = [
      ["CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--token", "CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--token=CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--header-up", "CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
      ["--label=CLOUDFLARE_TOKEN_PLACEHOLDER_20260911"],
    ]
    for (const supplied of suppliedCases) {
      const stdout: string[] = []
      const stderr: string[] = []
      const exitCode = await projectRegistryCliRun(["user", "cloudflare-token", "set", ...supplied, "--json"], {
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      })

      expect(exitCode).toBe(2)
      expect(stdout).toEqual([])
      expect(stderr.join("")).not.toContain("CLOUDFLARE_TOKEN_PLACEHOLDER_20260911")
      const errorObject = JSON.parse(stderr.join(""))
      expect(errorObject.error.message).toBe("Cloudflare token command arguments are invalid.")
      expect(JSON.stringify(errorObject.error)).not.toContain("CLOUDFLARE_TOKEN_PLACEHOLDER_20260911")
    }
  })

  test.each(["\n", "\r\n", "first\nsecond\n", "x".repeat(16_385)])(
    "rejects unsafe Cloudflare token stdin input without a request",
    async (input) => {
      const stderr: string[] = []
      let requests = 0
      const exitCode = await projectRegistryCliRun(["user", "cloudflare-token", "set", "--token-stdin"], {
        environment: { USER: "david" },
        stdin: tokenStdin(input),
        requestFetch: async () => {
          requests += 1
          return Response.json({ success: true, data: { updated: true } })
        },
        stderr: (text) => stderr.push(text),
      })

      expect(exitCode).toBe(1)
      expect(requests).toBe(0)
      expect(stderr.join("")).toBe("error: Cloudflare token input must be one non-empty line.\n")
    },
  )

  test("emits complete JSON data for user default-domain commands", async () => {
    const responses = [defaultDomain, defaultDomainMutation("set", "example.com"), defaultDomainMutation("unset", null)]
    const outputs: string[] = []
    const commands = [["get"], ["set", "example.com"], ["unset"]]

    for (const args of commands) {
      const exitCode = await projectRegistryCliRun(["user", "default-domain", ...args, "--json"], {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          const data = init?.method === "PUT" ? responses[1] : init?.method === "DELETE" ? responses[2] : responses[0]
          return Response.json({ success: true, data })
        },
        stdout: (text) => outputs.push(text),
      })
      expect(exitCode).toBe(0)
    }

    expect(outputs.map((output) => JSON.parse(output))).toEqual(responses.map((data) => ({ success: true, data })))
  })

  test("uses the selected socket for owner inference and keeps explicit owner authorization on the socket", async () => {
    const requests: Array<{ path: string; unix: string | undefined }> = []
    const requestFetch = async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      requests.push({ path: new URL(String(input)).pathname + new URL(String(input)).search, unix: init?.unix })
      return Response.json({ success: true, data: accessLogPage })
    }

    const inferredExit = await projectRegistryCliRun(
      [
        "project",
        "access-logs",
        "site",
        "--limit",
        "2",
        "--before",
        "cursor",
        "--socket",
        "/run/project-registry/leo.sock",
      ],
      { environment: { USER: "david" }, requestFetch, stdout: () => {} },
    )
    const explicitExit = await projectRegistryCliRun(
      ["project", "access-logs", "site", "--owner", "root", "--socket", "/run/project-registry/leo.sock"],
      {
        environment: { USER: "david" },
        requestFetch,
        stdout: () => {},
      },
    )

    expect(inferredExit).toBe(0)
    expect(explicitExit).toBe(0)
    expect(requests).toEqual([
      {
        path: "/api/v1/projects/site/access-logs?limit=2&before=cursor",
        unix: "/run/project-registry/leo.sock",
      },
      { path: "/api/v1/users/root/projects/site/access-logs", unix: "/run/project-registry/leo.sock" },
    ])
  })

  test("checks served routes through the self-scoped route-check path and renders row lines", async () => {
    const requests: Array<{ path: string; unix: string | undefined }> = []
    const stdout: string[] = []
    const data = {
      project: "site",
      rows: [
        {
          service: "default",
          hostname: "site.example",
          addresses: ["203.0.113.7"],
          tls: { authorized: true, validTo: null, issuer: "Test CA" },
          httpStatus: 200,
          httpMs: 12,
          ok: true,
          error: null,
        },
        {
          service: "api",
          hostname: "api.site.example",
          addresses: [],
          tls: null,
          httpStatus: null,
          httpMs: null,
          ok: false,
          error: "DNS resolution failed: getaddrinfo ENOTFOUND api.site.example",
        },
      ],
    }
    const requestFetch = async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      requests.push({ path: new URL(String(input)).pathname + new URL(String(input)).search, unix: init?.unix })
      return Response.json({ success: true, data })
    }
    const exitCode = await projectRegistryCliRun(["project", "route-check", "site", "--service", "default"], {
      environment: { USER: "david" },
      requestFetch,
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      { path: "/api/v1/projects/site/route-check?service=default", unix: "/run/project-registry/david.sock" },
    ])
    expect(stdout.join("")).toBe(
      "ok\tdefault\tsite.example\t203.0.113.7\thttp 200\ttls Test CA\t12ms\nFAIL\tapi\tapi.site.example\tDNS resolution failed: getaddrinfo ENOTFOUND api.site.example\n",
    )
  })

  test("checks shared project routes through the owner-scoped API", async () => {
    const paths: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "route-check", "studicommunity", "--owner", "shared"], {
      environment: { USER: "david" },
      requestFetch: async (input) => {
        paths.push(new URL(String(input)).pathname)
        return Response.json({ success: true, data: { project: "studicommunity", rows: [] } })
      },
      stdout: () => {},
      stderr: () => {},
    })
    expect(exitCode).toBe(0)
    expect(paths).toEqual(["/api/v1/users/shared/projects/studicommunity/route-check"])
  })

  test("repairs static service roots through the authenticated owner POST route", async () => {
    const requests: Array<{ path: string; method: string; unix: string | undefined }> = []
    const stdout: string[] = []
    const roots = [
      { root: "/home/david/projects/site/public", entries: 5 },
      { root: "/home/david/wiki/site", entries: 2 },
    ]
    const exitCode = await projectRegistryCliRun(
      ["project", "fix-acl", "site", "--socket", "/run/project-registry/custom.sock"],
      {
        environment: { USER: "david" },
        requestFetch: async (input, init) => {
          requests.push({
            path: new URL(String(input)).pathname,
            method: init?.method ?? "GET",
            unix: (init as (RequestInit & { unix?: string }) | undefined)?.unix,
          })
          return Response.json({ success: true, data: { roots } })
        },
        stdout: (text) => stdout.push(text),
      },
    )

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      {
        path: "/api/v1/users/david/projects/site/fix-acl",
        method: "POST",
        unix: "/run/project-registry/custom.sock",
      },
    ])
    expect(stdout.join("")).toBe(
      "repaired /home/david/projects/site/public (5 entries)\nrepaired /home/david/wiki/site (2 entries)\n",
    )
  })

  test("reloads a project's static roots for the selected owner", async () => {
    const requests: Array<{ path: string; method: string }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "reload", "site", "--owner", "shared"], {
      environment: { USER: "david" },
      requestFetch: async (input, init) => {
        requests.push({ path: new URL(String(input)).pathname, method: init?.method ?? "GET" })
        return Response.json({
          success: true,
          data: { revision: "r1", changed: true, applied: true, attempts: 1, roots: ["/projects/site/.preview/dist"] },
        })
      },
      stdout: (text) => stdout.push(text),
    })
    expect(exitCode).toBe(0)
    expect(requests).toEqual([{ path: "/api/v1/users/shared/projects/site/reload", method: "POST" }])
    expect(stdout.join("")).toBe("reloaded /projects/site/.preview/dist: Caddy reloaded\n")

    const unchanged: string[] = []
    await projectRegistryCliRun(["project", "reload", "site"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json({ success: true, data: { revision: "r1", changed: false, applied: true, roots: ["/a"] } }),
      stdout: (text) => unchanged.push(text),
    })
    expect(unchanged.join("")).toBe("reloaded /a: Caddy config unchanged\n")
  })

  test("preserves actionable ACL API errors", async () => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "fix-acl", "site"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: {
              code: "projects.no-static-services",
              message: "This project has no static Caddy services to repair.",
              op: "projectRegistryApiFixAcl",
              status: 409,
              hint: "Add a static service, then retry.",
            },
          },
          { status: 409 },
        ),
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(1)
    expect(stderr.join("")).toBe(
      "error: This project has no static Caddy services to repair.\nhint: Add a static service, then retry.\n",
    )
  })

  test("reports that ACL repair is unnecessary when Caddy runs as root", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "fix-acl", "site"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json({
          success: true,
          data: { roots: [{ root: "/home/david/projects/site/public", entries: 0, skipped: "caddy-root" }] },
        }),
      stdout: (text) => stdout.push(text),
      stderr: () => {},
    })
    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe("ACL repair unnecessary: Caddy runs as root (/home/david/projects/site/public)\n")
  })

  test("emits structured per-root ACL results as JSON", async () => {
    const stdout: string[] = []
    const roots = [{ root: "/home/david/projects/site/public", entries: 3 }]
    const exitCode = await projectRegistryCliRun(["project", "fix-acl", "site", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () => Response.json({ success: true, data: { roots } }),
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({ success: true, data: { roots } })
  })

  test("formats complete access-log records for humans and JSON", async () => {
    const human: string[] = []
    const humanExit = await projectRegistryCliRun(["project", "access-logs", "site"], {
      environment: { USER: "david" },
      requestFetch: async () => Response.json({ success: true, data: accessLogPage }),
      stdout: (text) => human.push(text),
    })
    const json: string[] = []
    const jsonExit = await projectRegistryCliRun(["project", "access-logs", "site", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () => Response.json({ success: true, data: accessLogPage }),
      stdout: (text) => json.push(text),
    })

    expect(humanExit).toBe(0)
    expect(human.join("")).toBe(`${JSON.stringify(accessLogPage.records[0], null, 2)}\nNext: next-cursor\n`)
    expect(jsonExit).toBe(0)
    expect(JSON.parse(json.join("")).data.records).toEqual(accessLogPage.records)
    expect(json.join("")).toBe(`${JSON.stringify({ success: true, data: accessLogPage })}\n`)
  })

  test.each([400, 404, 410, 503] as const)("preserves typed access-log HTTP status %d", async (statusCode) => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "access-logs", "site", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: {
              code: statusCode === 503 ? "access-log.storage-unavailable" : "access-log.error",
              message: "access-log request failed",
              op: "projectAccessLogListUseCase",
              status: statusCode,
            },
          },
          { status: statusCode },
        ),
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(1)
    expect(JSON.parse(stderr.join(""))).toMatchObject({
      success: false,
      error: { status: statusCode },
    })
  })

  test("emits concise human project, history, status, and empty output", async () => {
    const cases = [
      { args: ["project", "list"], data: [project], output: "site\tproxy\t4321\tsite.example\n" },
      { args: ["project", "get", "site"], data: project, output: "site\tdavid\tproxy\t4321\tsite.example\n" },
      { args: ["history"], data: history, output: "12345678\t2026-08-20T12:00:00Z\tRegistry\tcreated\n" },
      {
        args: ["status"],
        data: status,
        output:
          "Caddy: pending\nDesired: new\nApplied: old\nPending: new\nCloudflare DNS: unavailable (older/degraded daemon; not healthy)\nPrivate DNS: unavailable (older/degraded daemon; not healthy)\nPrivate TLS: unavailable (older/degraded daemon; not healthy)\nHistory push: unavailable (older/degraded daemon; not healthy)\n",
      },
      {
        args: ["version"],
        data: version,
        output: `Backend: ${pkg.version}\nCLI: ${pkg.version}\nLibrary: ${pkg.version}\n`,
      },
      { args: ["project", "list"], data: [], output: "No projects.\n" },
      { args: ["history"], data: [], output: "No history.\n" },
    ]

    for (const entry of cases) {
      const stdout: string[] = []
      const exitCode = await projectRegistryCliRun(entry.args, runOptions(entry.data, [], stdout, []))
      expect(exitCode).toBe(0)
      expect(stdout.join("")).toBe(entry.output)
    }
  })

  test("emits a stable JSON success envelope", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "list", "--json"], runOptions([project], [], stdout, []))

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({ success: true, data: [project] })
    expect(stdout.join("")).toBe(`${JSON.stringify({ success: true, data: [project] })}\n`)
  })

  test("shows history push failures as a warning and preserves every worker field in JSON status", async () => {
    const historyPush = {
      enabled: true,
      pending: true,
      inFlight: false,
      lastAttemptAt: 1000,
      lastSuccessAt: 500,
      lastPushedRevision: "previous",
      lastError: { message: "upstream denied", at: 1000 },
      consecutiveFailures: 2,
      aheadCount: 3,
    }
    const stdout: string[] = []
    expect(await projectRegistryCliRun(["status"], runOptions({ ...status, historyPush }, [], stdout, []))).toBe(0)
    expect(stdout.join("")).toContain("History push: error (pending: true, in flight: false, ahead: 3, failures: 2)")
    expect(stdout.join("")).toContain(
      "WARNING: History push failed at 1970-01-01T00:00:01.000Z: upstream denied (retry queued)",
    )
    stdout.length = 0
    expect(
      await projectRegistryCliRun(["status", "--json"], runOptions({ ...status, historyPush }, [], stdout, [])),
    ).toBe(0)
    expect(JSON.parse(stdout.join("")).data.historyPush).toEqual(historyPush)
  })

  test("accepts queued push results for project and default-domain mutations", async () => {
    for (const [args, data] of [
      [["project", "create", "--name", "site", "--port", "4321"], mutation("create")],
      [["user", "default-domain", "set", "example.com"], defaultDomainMutation("set", "example.com")],
    ] as const) {
      const stdout: string[] = []
      const stderr: string[] = []
      const queued = { ...data, push: { requested: true, status: "queued" } }
      const code = await projectRegistryCliRun([...args, "--json"], {
        environment: { USER: "david" },
        requestFetch: async (input, init) => {
          if (init?.method === "POST" || init?.method === "PUT") return Response.json({ success: true, data: queued })
          const data = String(input).endsWith("default-domain") ? defaultDomain : { projects: [], revision: "current" }
          return Response.json({ success: true, data })
        },
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      })
      expect(stderr).toEqual([])
      expect(code).toBe(0)
      expect(JSON.parse(stdout.join("")).data.push).toEqual(queued.push)
    }
  })

  test("emits backend, CLI, and library versions in JSON", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["version", "--json"], runOptions(version, [], stdout, []))

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({
      success: true,
      data: { backend: pkg.version, cli: pkg.version, library: pkg.version },
    })
  })

  test("emits verbose local metadata without requesting the daemon", async () => {
    let requests = 0
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["--version", "--verbose"], {
      requestFetch: async () => {
        requests += 1
        return Response.json({ success: true, data: {} })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toBe(0)
    expect(stdout.join("")).toContain(`project-registry ${pkg.version}\nuser agent: ${pkg.name}/${pkg.version}`)
    expect(stdout.join("")).toContain("installation type: development checkout")
    expect(stdout.join("")).toContain("runtime: bun ")
    expect(stdout.join("")).toContain(`platform: ${process.platform} ${process.arch} (OS release `)
  })

  test("includes labels in versioned JSON list and get reads", async () => {
    const versionedProject = {
      schemaVersion: 1,
      owner: "david",
      name: "site",
      labels: { team: "platform", ["__proto__"]: "safe" },
      caddy: { port: 4321, domains: ["site.example"] },
    }
    const paths: string[] = []
    const requestFetch = async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      paths.push(path)
      const data = path.endsWith("/projects")
        ? { projects: [versionedProject], revision: "current" }
        : { project: versionedProject, revision: "current" }
      return Response.json({ success: true, data })
    }
    const listOutput: string[] = []
    const getOutput: string[] = []

    expect(
      await projectRegistryCliRun(["project", "list", "--json"], {
        environment: { USER: "david" },
        requestFetch,
        stdout: (text) => listOutput.push(text),
      }),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(["project", "get", "site", "--json"], {
        environment: { USER: "david" },
        requestFetch,
        stdout: (text) => getOutput.push(text),
      }),
    ).toBe(0)

    expect(paths).toEqual(["/api/v1/projects", "/api/v1/users/david/projects/site"])
    expect(JSON.parse(listOutput.join("")).data[0].labels).toEqual({
      team: "platform",
      ["__proto__"]: "safe",
    })
    expect(JSON.parse(getOutput.join("")).data.labels).toEqual({
      team: "platform",
      ["__proto__"]: "safe",
    })
  })

  test("propagates networkVisibility in versioned JSON list and get reads", async () => {
    const legacyProject = {
      schemaVersion: 1,
      owner: "david",
      name: "site",
      labels: {},
      caddy: { port: 4321, domains: ["site.example"], access: "internal" },
    }
    const privateProject = {
      schemaVersion: 2,
      owner: "david",
      name: "vault",
      labels: {},
      services: [
        {
          id: "default",
          units: [],
          ownership: "registry",
          caddy: { port: 4322, domains: ["vault.example"], access: "internal", networkVisibility: "private" },
        },
      ],
    }
    const requestFetch = async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith("/projects"))
        return Response.json({ success: true, data: { projects: [legacyProject, privateProject], revision: "r" } })
      const project = path.endsWith("/vault") ? privateProject : legacyProject
      return Response.json({ success: true, data: { project, revision: "r" } })
    }
    const listOutput: string[] = []
    const privateGetOutput: string[] = []
    const legacyGetOutput: string[] = []

    expect(
      await projectRegistryCliRun(["project", "list", "--json"], {
        environment: { USER: "david" },
        requestFetch,
        stdout: (text) => listOutput.push(text),
      }),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(["project", "get", "vault", "--json"], {
        environment: { USER: "david" },
        requestFetch,
        stdout: (text) => privateGetOutput.push(text),
      }),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(["project", "get", "site", "--json"], {
        environment: { USER: "david" },
        requestFetch,
        stdout: (text) => legacyGetOutput.push(text),
      }),
    ).toBe(0)

    const listRows = JSON.parse(listOutput.join("")).data as Array<Record<string, unknown>>
    expect(listRows.map((row) => [row.name, row.networkVisibility])).toEqual([
      ["site", "public"],
      ["vault", "private"],
    ])
    expect(JSON.parse(privateGetOutput.join("")).data.networkVisibility).toBe("private")
    expect(JSON.parse(legacyGetOutput.join("")).data.networkVisibility).toBe("public")
  })

  test("creates with the current revision and exact nested Caddy payload", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      [
        "project",
        "create",
        "--name",
        "site",
        "--domain",
        "one.example",
        "--domain",
        "two.example",
        "--port",
        "4321",
        "--no-docs",
        "--header-up",
        "Host=localhost",
        "--label",
        "team=platform",
      ],
      {
        environment: { USER: "david" },
        requestFetch: async (input, init) => {
          requests.push({
            path: new URL(String(input)).pathname,
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
          })
          if (init?.method === "POST")
            return Response.json({ success: true, data: mutation("create") }, { status: 201 })
          return Response.json({ success: true, data: { projects: [], revision: "current-revision" } })
        },
        stdout: (text) => stdout.push(text),
      },
    )

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      { path: "/api/v1/users/david/projects", method: "GET", body: undefined },
      {
        path: "/api/v1/users/david/projects",
        method: "POST",
        body: {
          expectedRevision: "current-revision",
          name: "site",
          caddy: {
            port: 4321,
            domains: ["one.example", "two.example"],
            path: process.cwd(),
            docs: false,
            headerUp: { Host: "localhost" },
            networkVisibility: "private",
          },
          labels: { team: "platform" },
        },
      },
    ])
    expect(stdout.join("")).toBe(
      "created david/site\nRegistry saved; DNS changes, when enabled, run asynchronously. Use project-registry status to check DNS.\n",
    )
  })

  test("creates a selected service with persistent external ownership", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "create", "--name", "site", "--service", "api", "--ownership", "external", "--domain", "api.example"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "POST") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("create") }, { status: 201 })
          }
          return Response.json({ success: true, data: { projects: [], revision: "current" } })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toEqual([
      {
        expectedRevision: "current",
        name: "site",
        schemaVersion: 2,
        services: [
          {
            id: "api",
            units: [],
            ownership: "external",
            caddy: {
              domains: ["api.example"],
              docs: false,
              path: process.cwd(),
              networkVisibility: "private",
            },
          },
        ],
      },
    ])
  })

  test("edits a selected service without an ownership flag while preserving ownership and siblings", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--service", "api", "--domain", "new-api.example"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({
            success: true,
            data: {
              project: {
                schemaVersion: 2,
                owner: "david",
                name: "site",
                services: [
                  {
                    id: "api",
                    units: ["api.service"],
                    ownership: "external",
                    caddy: { port: 4300, domains: ["api.example"] },
                  },
                  { id: "worker", units: ["worker.service"], ownership: "registry", caddy: null },
                ],
              },
              revision: "current",
            },
          })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      expectedRevision: "current",
      schemaVersion: 2,
      services: [
        {
          id: "api",
          ownership: "external",
          units: ["api.service"],
          caddy: { port: 4300, domains: ["new-api.example"] },
        },
        { id: "worker", ownership: "registry", units: ["worker.service"], caddy: null },
      ],
    })
  })

  test("sets a service dev command without touching its Caddy config or siblings", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--service", "worker", "--dev-command", "bun run ./worker.ts --port {port}"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({
            success: true,
            data: {
              project: {
                schemaVersion: 2,
                owner: "david",
                name: "site",
                services: [
                  { id: "api", units: [], ownership: "external", caddy: { port: 4300, domains: ["api.example"] } },
                  { id: "worker", units: ["worker.service"], ownership: "registry", caddy: null },
                ],
              },
              revision: "current",
            },
          })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies[0]).toMatchObject({
      services: [
        { id: "api", caddy: { port: 4300, domains: ["api.example"] } },
        { id: "worker", caddy: null, dev: { command: "bun run ./worker.ts --port {port}" } },
      ],
    })
  })

  test("defines a managed service on one service and refuses a first definition without autostart", async () => {
    const bodies: unknown[] = []
    const requestFetch = async (_input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      if (init?.method === "PATCH") {
        bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
        return Response.json({ success: true, data: mutation("edit") })
      }
      return Response.json({
        success: true,
        data: {
          project: {
            schemaVersion: 2,
            owner: "leo",
            name: "archive",
            services: [
              { id: "web", units: [], ownership: "registry", caddy: { port: 4310, domains: ["archive.example"] } },
              { id: "api", units: [], ownership: "registry", caddy: { port: 4311, domains: ["api.example"] } },
            ],
          },
          revision: "current",
        },
      })
    }
    const errors: string[] = []
    const options = {
      environment: { USER: "leo" },
      requestFetch,
      stdout: () => {},
      stderr: (text: string) => errors.push(text),
    }

    expect(
      await projectRegistryCliRun(
        ["project", "edit", "archive", "--service", "web", "--service-env-file", ".env"],
        options,
      ),
    ).toBe(1)
    expect(errors.join("")).toContain("pass --autostart or --no-autostart")

    expect(
      await projectRegistryCliRun(
        ["project", "edit", "archive", "--service", "web", "--service-env-file", ".env", "--autostart"],
        options,
      ),
    ).toBe(0)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      services: [
        { id: "web", caddy: { port: 4310 }, service: { envFile: ".env", autostart: true } },
        { id: "api", caddy: { port: 4311 } },
      ],
    })
    expect((bodies[0] as { services: Record<string, unknown>[] }).services[1]).not.toHaveProperty("service")
  })

  test("sends a podman container definition and clears it with null", async () => {
    const bodies: unknown[] = []
    const requestFetch = async (_input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      if (init?.method === "PATCH") {
        bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
        return Response.json({ success: true, data: mutation("edit") })
      }
      return Response.json({
        success: true,
        data: {
          project: {
            schemaVersion: 2,
            owner: "shared",
            name: "scraper",
            services: [
              {
                id: "default",
                units: [],
                ownership: "registry",
                caddy: { port: 11111, domains: ["scraper.example"] },
                service: { autostart: true, container: "podman", command: "podman run localhost/scraper@sha256:abc" },
              },
            ],
          },
          revision: "current",
        },
      })
    }
    const options = { environment: { USER: "leo" }, requestFetch, stdout: () => {}, stderr: () => {} }
    expect(
      await projectRegistryCliRun(
        [
          "project",
          "edit",
          "scraper",
          "--owner",
          "shared",
          "--service",
          "default",
          "--service-command",
          "podman run --publish 127.0.0.1:{port}:8080 localhost/scraper@sha256:def",
          "--service-container",
          "podman",
        ],
        options,
      ),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(
        ["project", "edit", "scraper", "--owner", "shared", "--service", "default", "--clear-service-container"],
        options,
      ),
    ).toBe(0)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toMatchObject({
      services: [
        {
          id: "default",
          service: {
            autostart: true,
            container: "podman",
            command: "podman run --publish 127.0.0.1:{port}:8080 localhost/scraper@sha256:def",
          },
        },
      ],
    })
    expect(bodies[1]).toMatchObject({ services: [{ id: "default", service: { autostart: true, container: null } }] })
    expect(
      await projectRegistryCliRun(
        ["project", "edit", "scraper", "--owner", "shared", "--service", "default", "--remove-service"],
        options,
      ),
    ).toBe(0)
    expect(bodies[2]).toMatchObject({ services: [{ id: "default", service: null, caddy: { port: 11111 } }] })
  })

  test("adds a background worker service without a port or domain via --service-command", async () => {
    const bodies: unknown[] = []
    const requestFetch = async (_input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      if (init?.method === "PATCH") {
        bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
        return Response.json({ success: true, data: mutation("edit") })
      }
      return Response.json({
        success: true,
        data: {
          project: {
            schemaVersion: 2,
            owner: "leo",
            name: "crawler",
            services: [
              { id: "web", units: [], ownership: "registry", caddy: { port: 4310, domains: ["crawler.example"] } },
            ],
          },
          revision: "current",
        },
      })
    }
    const errors: string[] = []
    const options = {
      environment: { USER: "leo" },
      requestFetch,
      stdout: () => {},
      stderr: (text: string) => errors.push(text),
    }

    expect(
      await projectRegistryCliRun(["project", "edit", "crawler", "--service", "worker", "--autostart"], options),
    ).toBe(1)
    expect(errors.join("")).toContain("pass --service-command to add a background worker")

    expect(
      await projectRegistryCliRun(
        ["project", "edit", "crawler", "--service", "worker", "--service-command", "bun run ./worker.ts"],
        options,
      ),
    ).toBe(1)
    expect(errors.join("")).toContain("pass --autostart or --no-autostart")

    expect(
      await projectRegistryCliRun(
        [
          "project",
          "edit",
          "crawler",
          "--service",
          "worker",
          "--service-command",
          "bun run ./worker.ts",
          "--service-env-file",
          ".env.worker",
          "--autostart",
        ],
        options,
      ),
    ).toBe(0)
    expect(bodies).toEqual([
      expect.objectContaining({
        services: [
          expect.objectContaining({ id: "web", caddy: expect.objectContaining({ port: 4310 }) }),
          {
            id: "worker",
            units: [],
            caddy: null,
            ownership: "registry",
            service: { autostart: true, command: "bun run ./worker.ts", envFile: ".env.worker" },
          },
        ],
      }),
    ])
  })

  test("svc status shows a background worker without a port", async () => {
    const status = {
      owner: "leo",
      project: "crawler",
      service: "worker",
      unit: "crawler-worker.service",
      autostart: true,
      activeState: "active",
      subState: "running",
      unitFileState: "enabled",
    }
    const requestFetch = async () => Response.json({ success: true, data: { services: [status] } })
    const output: string[] = []
    const options = { environment: { USER: "leo" }, requestFetch, stdout: (text: string) => output.push(text) }
    expect(await projectRegistryCliRun(["svc", "status", "crawler"], options)).toBe(0)
    expect(output.join("")).toContain("leo/crawler\tworker\tactive/running\tenabled\tworker\tcrawler-worker.service")
  })

  test("svc verbs call the services API; logs stream plain text and errors keep the JSON envelope", async () => {
    const status = {
      owner: "leo",
      project: "archive",
      service: "web",
      unit: "archive-web.service",
      port: 4310,
      autostart: true,
      activeState: "active",
      subState: "running",
      unitFileState: "enabled",
    }
    const requests: string[] = []
    const requestFetch = async (input: string | URL | Request, init?: RequestInit & { unix?: string }) => {
      const url = new URL(String(input))
      requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search} ${init?.body ?? ""}`.trim())
      if (url.pathname.endsWith("/logs")) {
        if (url.searchParams.get("service") === "missing") {
          return Response.json(
            {
              success: false,
              error: { code: "services.not-found", message: "No managed service.", op: "x", status: 404 },
            },
            { status: 404 },
          )
        }
        return new Response("2026-11-12 started\n", { headers: { "content-type": "text/plain; charset=utf-8" } })
      }
      if (url.pathname.endsWith("/status")) return Response.json({ success: true, data: { services: [status] } })
      return Response.json({ success: true, data: { service: status } })
    }
    const output: string[] = []
    const errors: string[] = []
    const options = {
      environment: { USER: "tim" },
      requestFetch,
      stdout: (text: string) => output.push(text),
      stderr: (text: string) => errors.push(text),
    }

    expect(await projectRegistryCliRun(["svc", "status", "archive"], options)).toBe(0)
    expect(await projectRegistryCliRun(["svc", "restart", "archive", "--service", "web"], options)).toBe(0)
    expect(await projectRegistryCliRun(["svc", "logs", "archive", "-n", "5", "-f"], options)).toBe(0)
    expect(await projectRegistryCliRun(["svc", "logs", "archive", "--service", "missing"], options)).toBe(1)

    expect(requests).toEqual([
      "GET /api/v1/services/archive/status",
      'POST /api/v1/services/archive/restart {"service":"web"}',
      "GET /api/v1/services/archive/logs?lines=5&follow=1",
      "GET /api/v1/services/archive/logs?service=missing",
    ])
    expect(output.join("")).toContain("leo/archive\tweb\tactive/running\tenabled\tport 4310\tarchive-web.service")
    expect(output.join("")).toContain("restart: leo/archive")
    expect(output.join("")).toContain("2026-11-12 started\n")
    expect(errors.join("")).toContain("error: No managed service.")
  })

  test("adds a selected service without a port and preserves existing siblings", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--service", "docs", "--domain", "docs.example"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({
            success: true,
            data: {
              project: {
                schemaVersion: 2,
                owner: "david",
                name: "site",
                services: [
                  {
                    id: "api",
                    units: ["api.service"],
                    ownership: "external",
                    caddy: { port: 4300, domains: ["api.example"] },
                  },
                  { id: "worker", units: ["worker.service"], ownership: "registry", caddy: null },
                ],
              },
              revision: "current",
            },
          })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      expectedRevision: "current",
      schemaVersion: 2,
      services: [
        {
          id: "api",
          units: ["api.service"],
          ownership: "external",
          caddy: { port: 4300, domains: ["api.example"] },
        },
        { id: "worker", units: ["worker.service"], ownership: "registry", caddy: null },
        {
          id: "docs",
          units: [],
          ownership: "registry",
          caddy: { domains: ["docs.example"] },
        },
      ],
    })
    expect(bodies[0]).not.toHaveProperty("services.2.caddy.port")
  })

  test("propagates --no-dns only on project create", async () => {
    const requests: Array<{ method: string; body?: unknown }> = []
    const exitCode = await projectRegistryCliRun(["project", "create", "--name", "site", "--no-dns"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        requests.push({
          method: init?.method ?? "GET",
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        })
        if (init?.method === "POST") return Response.json({ success: true, data: mutation("create") }, { status: 201 })
        return Response.json({ success: true, data: { projects: [], revision: "current-revision" } })
      },
      stdout: () => {},
    })

    expect(exitCode).toBe(0)
    expect(requests[1]).toEqual({
      method: "POST",
      body: {
        expectedRevision: "current-revision",
        name: "site",
        caddy: { docs: false, path: process.cwd(), networkVisibility: "private" },
        noDns: true,
      },
    })
  })

  test("edits with a minimal PATCH and preserves an API no-op", async () => {
    const requests: Array<{ method: string; body?: unknown }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "edit", "site"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        requests.push({
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        })
        if (init?.method === "PATCH") return Response.json({ success: true, data: mutation("edit", false) })
        return Response.json({
          success: true,
          data: { project: { owner: "david", name: "site" }, revision: "current" },
        })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      { method: "GET", body: undefined },
      { method: "PATCH", body: { expectedRevision: "current" } },
    ])
    expect(stdout.join("")).toBe("unchanged david/site\n")
  })

  test("sends oidc paths inside the caddy payload on edit", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--oidc-path", "/private/*", "--oidc-path=/admin/*"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({ success: true, data: { project: {}, revision: "current" } })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toEqual([{ expectedRevision: "current", caddy: { oidcPaths: ["/private/*", "/admin/*"] } }])
  })

  test("sends only supplied edit fields inside caddy", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--enabled", "--no-spa", "--domain", "new.example"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({ success: true, data: { project: {}, revision: "current" } })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toEqual([
      { expectedRevision: "current", caddy: { domains: ["new.example"], disabled: false, spa: false } },
    ])
  })

  test("computes a complete replacement map for label edits", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--label", "team=core", "--remove-label", "old"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({
            success: true,
            data: {
              project: { labels: { team: "platform", old: "remove", ["__proto__"]: "safe" } },
              revision: "current",
            },
          })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toEqual([{ expectedRevision: "current", labels: { team: "core", ["__proto__"]: "safe" } }])
  })

  test("clears current labels before applying new labels", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "edit", "site", "--clear-labels", "--label", "new=value"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "PATCH") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("edit") })
          }
          return Response.json({ success: true, data: { project: { labels: { old: "value" } }, revision: "current" } })
        },
        stdout: () => {},
      },
    )

    expect(exitCode).toBe(0)
    expect(bodies).toEqual([{ expectedRevision: "current", labels: { new: "value" } }])
  })

  test("deletes directly with the fetched revision, matching the legacy non-confirming behavior", async () => {
    const requests: Array<{ method: string; body?: unknown }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "delete", "site"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        requests.push({
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        })
        if (init?.method === "DELETE") return Response.json({ success: true, data: mutation("delete") })
        return Response.json({ success: true, data: { project: {}, revision: "current" } })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      { method: "GET", body: undefined },
      { method: "DELETE", body: { expectedRevision: "current" } },
    ])
    expect(stdout.join("")).toBe(
      "deleted david/site\nRegistry saved; DNS changes, when enabled, run asynchronously. Use project-registry status to check DNS.\n",
    )
  })

  test("deletes the current owner's project by port through the legacy API route", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["delete", "--port", "4321"], {
      environment: { USER: "david" },
      requestFetch: async (input, init) => {
        requests.push({
          path: new URL(String(input)).pathname,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        })
        return Response.json({ success: true, data: { deleted: "site" } })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([{ path: "/projects/by-port/4321", method: "DELETE", body: undefined }])
    expect(stdout.join("")).toBe("deleted david/site\n")
  })

  test("preserves the legacy delete-by-port response in JSON output", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["delete", "--port", "4321", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () => Response.json({ success: true, data: { deleted: "site" } }),
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({ success: true, data: { deleted: "site" } })
  })

  test("keeps explicit-name docs direct without a project lookup", async () => {
    const requests: string[] = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["docs", "site", "guide/intro.md", "--http"], {
      environment: { USER: "david" },
      requestFetch: async (input) => {
        requests.push(new URL(String(input)).pathname + new URL(String(input)).search)
        return Response.json({ success: true, data: { urls: ["http://site.example/docs/guide/intro.md"] } })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual(["/api/v1/users/david/projects/site/docs?path=guide%2Fintro.md&scheme=http"])
    expect(stdout.join("")).toBe("http://site.example/docs/guide/intro.md\n")
  })

  test("publishes local docs from a docs-disabled registered project without querying projects", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const stdout: string[] = []
    const originalCwd = process.cwd()
    const cwd = await mkdtemp(join(tmpdir(), "project-registry-docs-independent-"))
    const relativePath = "./guide/intro.md"
    const sourcePath = resolve(cwd, "guide/intro.md")
    const markdown = "# CLI docs test\n"
    await mkdir(join(cwd, "guide"), { recursive: true })
    await writeFile(sourcePath, markdown)
    process.chdir(cwd)
    try {
      const exitCode = await projectRegistryCliRun(["docs", relativePath], {
        environment: { USER: "david" },
        requestFetch: async (input, init) => {
          const path = new URL(String(input)).pathname
          requests.push({
            path,
            method: init?.method ?? "GET",
            body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
          })
          if (path === "/api/v1/users/david/projects") {
            return Response.json({
              success: true,
              data: {
                projects: [{ ...project, name: basename(cwd), caddy: { docs: false, path: cwd } }],
                revision: "current",
              },
            })
          }
          return Response.json({
            success: true,
            data: {
              project: "docs",
              file: "guide/intro.md",
              index: "index.md",
              urls: ["https://docs.example/guide/intro.md"],
              indexUrls: ["https://docs.example/index.md"],
            },
          })
        },
        stdout: (text) => stdout.push(text),
      })

      expect(exitCode).toBe(0)
      expect(requests).toEqual([
        {
          path: "/api/v1/users/david/docs/publications",
          method: "POST",
          body: { sourcePath, markdown, pagePath: "guide/intro.md" },
        },
      ])
      expect(requests.some(({ path }) => path.includes("/projects"))).toBe(false)
      expect(stdout.join("")).toBe("https://docs.example/guide/intro.md\nhttps://docs.example/index.md\n")
    } finally {
      process.chdir(originalCwd)
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test("publishes a parent-segment source using its normalized in-cwd page path", async () => {
    const originalCwd = process.cwd()
    const cwd = await mkdtemp(join(tmpdir(), "project-registry-docs-normalized-"))
    const sourcePath = resolve(cwd, "guide.md")
    const markdown = "# Normalized guide\n"
    await writeFile(sourcePath, markdown)
    process.chdir(cwd)
    try {
      let requestBody: unknown
      const exitCode = await projectRegistryCliRun(["docs", "docs/../guide.md"], {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          requestBody = init?.body === undefined ? undefined : JSON.parse(String(init.body))
          return Response.json({ success: true, data: { urls: [], indexUrls: [] } })
        },
        stdout: () => undefined,
      })

      expect(exitCode).toBe(0)
      expect(requestBody).toEqual({ sourcePath, markdown, pagePath: "guide.md" })
    } finally {
      process.chdir(originalCwd)
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test("publishes local docs successfully from an unregistered cwd without project lookup", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "project-registry-unregistered-"))
    const originalCwd = process.cwd()
    const sourcePath = resolve(cwd, "guide.md")
    await writeFile(sourcePath, "# Unregistered\n")
    process.chdir(cwd)
    try {
      const requests: string[] = []
      const exitCode = await projectRegistryCliRun(["docs", "guide.md"], {
        environment: { USER: "david" },
        requestFetch: async (input) => {
          requests.push(new URL(String(input)).pathname)
          return Response.json({ success: true, data: { urls: ["https://docs.example/guide.md"], indexUrls: [] } })
        },
        stdout: () => undefined,
      })

      expect(exitCode).toBe(0)
      expect(requests).toEqual(["/api/v1/users/david/docs/publications"])
    } finally {
      process.chdir(originalCwd)
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test("publishes an absolute Markdown file under its basename", async () => {
    const requests: Array<{ body?: unknown }> = []
    const sourcePath = resolve(process.cwd(), "README.md")
    const markdown = await readFile(sourcePath, "utf8")
    const exitCode = await projectRegistryCliRun(["docs", sourcePath], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        requests.push({ body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) })
        return Response.json({ success: true, data: { urls: ["https://docs.example/README.md"], indexUrls: [] } })
      },
      stdout: () => undefined,
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([{ body: { sourcePath, markdown, pagePath: "README.md" } }])
  })

  test("rejects the reserved docs index before making a request", async () => {
    let requested = false
    const exitCode = await projectRegistryCliRun(["docs", "index.md"], {
      environment: { USER: "david" },
      requestFetch: async () => {
        requested = true
        return Response.json({ success: true, data: {} })
      },
      stderr: () => undefined,
    })
    expect(exitCode).toBe(1)
    expect(requested).toBe(false)
  })

  test("regenerates through the versioned POST endpoint", async () => {
    const requests: Array<{ path: string; method: string }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["regenerate"], {
      environment: { USER: "david" },
      requestFetch: async (input, init) => {
        requests.push({ path: new URL(String(input)).pathname, method: init?.method ?? "GET" })
        return Response.json({
          success: true,
          data: { revision: "current", changed: false, applied: true, attempts: 1 },
        })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([{ path: "/api/v1/caddy/regenerate", method: "POST" }])
    expect(stdout.join("")).toBe("regenerated\n")
  })

  test("regenerate --force asks the daemon to bypass the route-drop guard", async () => {
    const requests: Array<{ path: string; query: string; method: string }> = []
    const exitCode = await projectRegistryCliRun(["regenerate", "--force"], {
      environment: { USER: "david" },
      requestFetch: async (input, init) => {
        const url = new URL(String(input))
        requests.push({ path: url.pathname, query: url.search, method: init?.method ?? "GET" })
        return Response.json({
          success: true,
          data: { revision: "current", changed: true, applied: true, attempts: 1 },
        })
      },
      stdout: () => undefined,
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([{ path: "/api/v1/caddy/regenerate", query: "?force=1", method: "POST" }])
  })

  test("derives project name and path and disables docs by default for project create", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "create"], {
      environment: { USER: "david" },
      requestFetch: async (input, init) => {
        requests.push({
          path: new URL(String(input)).pathname,
          method: init?.method ?? "GET",
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        })
        if (init?.method === "POST") return Response.json({ success: true, data: mutation("create") }, { status: 201 })
        return Response.json({ success: true, data: { projects: [], revision: "current" } })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(requests).toEqual([
      { path: "/api/v1/users/david/projects", method: "GET" },
      {
        path: "/api/v1/users/david/projects",
        method: "POST",
        body: {
          expectedRevision: "current",
          name: basename(process.cwd()),
          caddy: { docs: false, path: process.cwd(), networkVisibility: "private" },
        },
      },
    ])
    expect(stdout.join("")).toBe(
      "created david/site\nRegistry saved; DNS changes, when enabled, run asynchronously. Use project-registry status to check DNS.\n",
    )
  })

  test("defaults a wonder1.de create to private even for a public-default owner", async () => {
    const bodies: unknown[] = []
    const exitCode = await projectRegistryCliRun(
      ["project", "create", "--name", "site", "--domain", "site.wonder1.de"],
      {
        environment: { USER: "musa" },
        requestFetch: async (_input, init) => {
          if (init?.method === "POST") {
            bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("create") }, { status: 201 })
          }
          return Response.json({ success: true, data: { projects: [], revision: "current" } })
        },
        stdout: () => {},
      },
    )
    expect(exitCode).toBe(0)
    expect(bodies).toEqual([
      expect.objectContaining({ caddy: expect.objectContaining({ networkVisibility: "private" }) }),
    ])
  })

  test("defaults project create visibility by owner without overriding explicit flags", async () => {
    const bodies: Array<{ user: string; body?: unknown }> = []
    for (const user of ["musa", "leo"]) {
      const exitCode = await projectRegistryCliRun(["project", "create", "--name", "site"], {
        environment: { USER: user },
        requestFetch: async (_input, init) => {
          if (init?.method === "POST") {
            bodies.push({ user, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined })
            return Response.json({ success: true, data: mutation("create") }, { status: 201 })
          }
          return Response.json({ success: true, data: { projects: [], revision: "current" } })
        },
        stdout: () => {},
      })
      expect(exitCode).toBe(0)
    }
    expect(bodies).toEqual([
      {
        user: "musa",
        body: expect.objectContaining({ caddy: expect.objectContaining({ networkVisibility: "public" }) }),
      },
      {
        user: "leo",
        body: expect.objectContaining({ caddy: expect.objectContaining({ networkVisibility: "private" }) }),
      },
    ])

    const explicitBodies: unknown[] = []
    const explicitExit = await projectRegistryCliRun(
      ["project", "create", "--name", "site", "--network-visibility", "public"],
      {
        environment: { USER: "david" },
        requestFetch: async (_input, init) => {
          if (init?.method === "POST") {
            explicitBodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined)
            return Response.json({ success: true, data: mutation("create") }, { status: 201 })
          }
          return Response.json({ success: true, data: { projects: [], revision: "current" } })
        },
        stdout: () => {},
      },
    )
    expect(explicitExit).toBe(0)
    expect(explicitBodies).toEqual([
      expect.objectContaining({ caddy: expect.objectContaining({ networkVisibility: "public" }) }),
    ])
  })

  test.each([
    [["project", "create", "--name", "site", "--domain", "site.example"], "POST"],
    [["project", "edit", "site", "--docs"], "PATCH"],
    [["project", "delete", "site"], "DELETE"],
    [["delete", "--port", "4321"], "DELETE"],
  ] as const)("preserves mutation errors for %p", async (args, mutationMethod) => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(args, {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        if (init?.method === mutationMethod) {
          return Response.json(
            {
              success: false,
              error: {
                code: "projects.conflict",
                message: "revision mismatch",
                op: "projectRepositoryMutation",
                status: 409,
              },
            },
            { status: 409 },
          )
        }
        return Response.json({ success: true, data: { projects: [], project: {}, revision: "stale" } })
      },
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(1)
    expect(stderr.join("")).toBe("error: revision mismatch\n")
  })

  test.each([
    [["docs", "site", "guide.md"], "projects.not-found"],
    [["regenerate"], "caddy.unavailable"],
  ] as const)("preserves operational command errors for %p", async (args, code) => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(args, {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          { success: false, error: { code, message: "operation failed", op: "operation", status: 503 } },
          { status: 503 },
        ),
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(1)
    expect(stderr.join("")).toBe("error: operation failed\n")
  })

  test("formats optional structured error hints for humans and JSON", async () => {
    const human: string[] = []
    const humanExit = await projectRegistryCliRun(["regenerate"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: {
              code: "caddy.unavailable",
              message: "Caddy is unavailable.",
              op: "caddyRegenerate",
              status: 503,
              hint: "Check that Caddy is running, then retry.",
            },
          },
          { status: 503 },
        ),
      stderr: (text) => human.push(text),
    })
    expect(humanExit).toBe(1)
    expect(human.join("")).toBe("error: Caddy is unavailable.\nhint: Check that Caddy is running, then retry.\n")

    const json: string[] = []
    const jsonExit = await projectRegistryCliRun(["regenerate", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: {
              code: "caddy.unavailable",
              message: "Caddy is unavailable.",
              op: "caddyRegenerate",
              status: 503,
              hint: "Check that Caddy is running, then retry.",
            },
          },
          { status: 503 },
        ),
      stderr: (text) => json.push(text),
    })
    expect(jsonExit).toBe(1)
    expect(JSON.parse(json.join(""))).toEqual({
      success: false,
      error: {
        code: "caddy.unavailable",
        message: "Caddy is unavailable.",
        op: "caddyRegenerate",
        status: 503,
        hint: "Check that Caddy is running, then retry.",
      },
    })
  })

  test("prints the resolved project enablement hint for documentation failures", async () => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(["docs", "disabled-project", "guide.md"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: {
              code: "projects.disabled",
              message: "documentation project is disabled",
              op: "projectDocsUrlsUseCase",
              status: 409,
              hint: "Run: project-registry project edit disabled-project --enabled --docs",
            },
          },
          { status: 409 },
        ),
      stderr: (text) => stderr.push(text),
    })

    expect(exitCode).toBe(1)
    expect(stderr.join("")).toBe(
      "error: documentation project is disabled\n" +
        "hint: Run: project-registry project edit disabled-project --enabled --docs\n",
    )
  })

  test("emits stable JSON errors and deterministic exit codes", async () => {
    const usageError: string[] = []
    const usageExit = await projectRegistryCliRun(["status", "--owner", "david", "--json"], {
      stderr: (text) => usageError.push(text),
    })
    const serverError: string[] = []
    const serverExit = await projectRegistryCliRun(["status", "--json"], {
      environment: { USER: "david" },
      requestFetch: async () =>
        Response.json(
          {
            success: false,
            error: { code: "caddy.unavailable", message: "Caddy is unavailable.", op: "caddyStatus", status: 503 },
          },
          { status: 503 },
        ),
      stderr: (text) => serverError.push(text),
    })

    expect(usageExit).toBe(2)
    expect(JSON.parse(usageError.join(""))).toEqual({
      success: false,
      error: {
        code: "cli.usage",
        message: "Unknown command or invalid syntax: status.",
        op: "projectRegistryCliArgumentsParse",
        status: null,
        hint: "Run 'project-registry --help' to see valid commands and options.",
      },
    })
    expect(serverExit).toBe(1)
    expect(JSON.parse(serverError.join(""))).toEqual({
      success: false,
      error: { code: "caddy.unavailable", message: "Caddy is unavailable.", op: "caddyStatus", status: 503 },
    })
  })

  test("does not request the daemon for invalid owner input, help, or version", async () => {
    let requests = 0
    const output: string[] = []
    const options = {
      requestFetch: async () => {
        requests += 1
        return Response.json({ success: true, data: {} })
      },
      stdout: (text: string) => output.push(text),
      stderr: (text: string) => output.push(text),
    }

    expect(await projectRegistryCliRun(["project", "list", "--owner", "../bad"], options)).toBe(2)
    expect(await projectRegistryCliRun(["--help"], options)).toBe(0)
    expect(await projectRegistryCliRun(["--version"], options)).toBe(0)
    expect(requests).toBe(0)
    expect(output.join("")).toContain("Usage: project-registry")
    expect(output.join("")).toContain("delete --port <port>")
    expect(output.join("")).toContain("project fix-acl <name>")
    expect(output.join("")).toContain("--label <KEY=VALUE>")
    expect(output.join("")).toContain("--remove-label <KEY>")
    expect(output.join("")).toContain("--clear-labels")
    expect(output.join("")).toContain("--oidc-path <pattern>")
    expect(output.join("")).toContain("--clear-oidc-paths")
    expect(output.join("")).toContain("svc logs <project> [--service <id>] [-n <lines>] [-f]")
    expect(output.join("")).toContain("--service-command")
    expect(output.join("")).toContain(`project-registry ${pkg.version}`)
  })

  test("filters project list by section and metadata in table and json output", async () => {
    const projects = [
      {
        name: "authworks-site",
        user: "david",
        kind: "static",
        port: 3045,
        domains: ["authworks-site.pages.dev"],
        labels: {
          section: "Adaptive",
          code: "https://git.contentoren.de/david/authworks-site",
        },
      },
      {
        name: "opencode-david",
        user: "david",
        kind: "proxy",
        port: 4097,
        domains: ["opencode.david-siewert.com"],
        labels: {
          section: "Entwicklung Infrastruktur",
          code: "https://github.com/anomalyco/opencode",
        },
      },
    ]

    const tableOut: string[] = []
    const exitTable = await projectRegistryCliRun(
      ["project", "list", "--section", "adaptive"],
      runOptions(projects, [], tableOut, []),
    )
    expect(exitTable).toBe(0)
    expect(tableOut.join("")).toContain("authworks-site")
    expect(tableOut.join("")).not.toContain("opencode-david")

    const jsonOut: string[] = []
    const exitJson = await projectRegistryCliRun(
      ["project", "list", "--metadata", "code=https://github.com/anomalyco/opencode", "--json"],
      {
        environment: { USER: "david" },
        requestFetch: async () =>
          Response.json({
            success: true,
            data: {
              projects: [
                {
                  schemaVersion: 2,
                  owner: "david",
                  name: "authworks-site",
                  labels: { section: "Adaptive" },
                  services: [],
                },
                {
                  schemaVersion: 2,
                  owner: "david",
                  name: "opencode-david",
                  labels: {
                    section: "Entwicklung Infrastruktur",
                    code: "https://github.com/anomalyco/opencode",
                  },
                  services: [],
                },
              ],
            },
          }),
        stdout: (text) => jsonOut.push(text),
      },
    )
    expect(exitJson).toBe(0)
    const jsonParsed = JSON.parse(jsonOut.join(""))
    expect(jsonParsed.success).toBe(true)
    expect(jsonParsed.data).toHaveLength(1)
    expect(jsonParsed.data[0].name).toBe("opencode-david")
  })

  test("rejects malformed command data", async () => {
    const stderr: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "list"], runOptions([{ user: "david" }], [], [], stderr))

    expect(exitCode).toBe(1)
    expect(stderr.join("")).toBe("error: project-registryd returned malformed project list data.\n")
  })

  test("reports healthy Cloudflare DNS status alongside Caddy status", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          cloudflareDns: {
            enabled: true,
            pendingProjects: 0,
            pendingDeletions: 0,
            trackingBlocked: false,
            lastSuccess: 1_700_000_000_000,
            errors: [],
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(
      "Caddy: pending\nDesired: new\nApplied: old\nPending: new\nCloudflare DNS: healthy (pending projects: 0, pending deletions: 0)\nPrivate DNS: unavailable (older/degraded daemon; not healthy)\nPrivate TLS: unavailable (older/degraded daemon; not healthy)\nHistory push: unavailable (older/degraded daemon; not healthy)\n",
    )
  })

  test("reports disabled Cloudflare DNS status without queue detail", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          cloudflareDns: {
            enabled: false,
            pendingProjects: 0,
            pendingDeletions: 0,
            trackingBlocked: false,
            errors: [],
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(
      "Caddy: pending\nDesired: new\nApplied: old\nPending: new\nCloudflare DNS: disabled\nPrivate DNS: unavailable (older/degraded daemon; not healthy)\nPrivate TLS: unavailable (older/degraded daemon; not healthy)\nHistory push: unavailable (older/degraded daemon; not healthy)\n",
    )
  })

  test("reports private DNS status alongside Caddy status", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          privateDns: {
            enabled: true,
            pendingProjects: 1,
            pendingDeletions: 0,
            trackingBlocked: false,
            errors: [
              {
                owner: "leo",
                project: "app",
                hostname: "app.wonder1.de",
                operation: "claim",
                errorMessage: "not claimable",
                attempts: 0,
                occurredAt: 1_700_000_000_000,
              },
            ],
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(
      "Caddy: pending\nDesired: new\nApplied: old\nPending: new\n" +
        "Cloudflare DNS: unavailable (older/degraded daemon; not healthy)\n" +
        "Private DNS: error (pending projects: 1, pending deletions: 0)\n" +
        "DNS error [claim] leo/app app.wonder1.de: not claimable (attempts: 0)\n" +
        "Private TLS: unavailable (older/degraded daemon; not healthy)\nHistory push: unavailable (older/degraded daemon; not healthy)\n",
    )
  })

  test("reports private TLS status alongside Caddy status", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          privateTls: {
            enabled: true,
            pendingOwners: 1,
            enrolled: ["api.wonder1.de"],
            wildcardCovered: ["shop.wonder1.de"],
            proven: [],
            challengeResolvers: ["1.1.1.1", "8.8.8.8"],
            errors: [
              {
                owner: "leo",
                hostname: "deep.api.wonder1.de",
                operation: "tls-token",
                errorMessage: 'Private TLS credentials for owner "leo" are missing',
                attempts: 2,
                occurredAt: 1_700_000_000_000,
                nextRetryAt: 1_700_000_060_000,
              },
            ],
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(
      "Caddy: pending\nDesired: new\nApplied: old\nPending: new\n" +
        "Cloudflare DNS: unavailable (older/degraded daemon; not healthy)\n" +
        "Private DNS: unavailable (older/degraded daemon; not healthy)\n" +
        "Private TLS: error (pending owners: 1, enrolled: 1, wildcard-covered: 1)\n" +
        'TLS error [leo deep.api.wonder1.de]: tls-token: Private TLS credentials for owner "leo" are missing\n' +
        "History push: unavailable (older/degraded daemon; not healthy)\n",
    )
  })

  test("reports pending, failed, and deferred DNS entries with identity, hostname, and retry time", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          cloudflareDns: {
            enabled: true,
            pendingProjects: 2,
            pendingDeletions: 1,
            trackingBlocked: true,
            errors: [
              {
                owner: "david",
                project: "site",
                hostname: "site.example",
                operation: "reconcile",
                errorMessage: "Cloudflare DNS request failed",
                attempts: 3,
                occurredAt: 1_700_000_000_000,
                nextRetryAt: 1_700_000_060_000,
                statusCode: 503,
                cloudflareCode: 10000,
              },
              {
                owner: "david",
                project: "site",
                recordId: "record-id",
                operation: "delete",
                errorMessage: "Cloudflare DNS delete failed",
                attempts: 1,
                occurredAt: 1_700_000_001_000,
              },
            ],
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    expect(stdout.join("")).toBe(
      "Caddy: pending\n" +
        "Desired: new\n" +
        "Applied: old\n" +
        "Pending: new\n" +
        "Cloudflare DNS: error (pending projects: 2, pending deletions: 1)\n" +
        "Tracking: blocked (state unavailable)\n" +
        "DNS error [reconcile] david/site site.example: Cloudflare DNS request failed (attempts: 3 status=503 cf=10000 retry=2023-11-14T22:14:20.000Z)\n" +
        "DNS error [delete] david/site record record-id: Cloudflare DNS delete failed (attempts: 1)\n" +
        "Private DNS: unavailable (older/degraded daemon; not healthy)\nPrivate TLS: unavailable (older/degraded daemon; not healthy)\nHistory push: unavailable (older/degraded daemon; not healthy)\n",
    )
  })

  test("summarizes DNS errors beyond the first five", async () => {
    const stdout: string[] = []
    const errors = Array.from({ length: 7 }, (_, index) => ({
      owner: "david",
      project: "site",
      hostname: `site-${index}.example`,
      operation: "reconcile",
      errorMessage: "Cloudflare DNS request failed",
      attempts: 1,
      occurredAt: 1_700_000_000_000 + index,
    }))
    const exitCode = await projectRegistryCliRun(
      ["status"],
      runOptions(
        {
          ...status,
          cloudflareDns: {
            enabled: true,
            pendingProjects: 7,
            pendingDeletions: 0,
            trackingBlocked: false,
            errors,
          },
        },
        [],
        stdout,
        [],
      ),
    )

    expect(exitCode).toBe(0)
    const output = stdout.join("")
    expect(output).toContain("Cloudflare DNS: error (pending projects: 7, pending deletions: 0)\n")
    expect(output).toContain("DNS error [reconcile] david/site site-0.example")
    expect(output).toContain("DNS error [reconcile] david/site site-4.example")
    expect(output).not.toContain("site-5.example")
    expect(output).toContain("... and 2 more DNS errors\n")
  })

  test("rejects malformed Cloudflare DNS status, code, and time values", async () => {
    const cases = [
      {
        cloudflareDns: {
          enabled: true,
          pendingProjects: -1,
          pendingDeletions: 0,
          trackingBlocked: false,
          errors: [],
        },
      },
      {
        cloudflareDns: {
          enabled: true,
          pendingProjects: 0,
          pendingDeletions: 0,
          trackingBlocked: false,
          errors: [
            {
              operation: "reconcile",
              errorMessage: "Cloudflare DNS request failed",
              attempts: 1.5,
              occurredAt: 1_700_000_000_000,
            },
          ],
        },
      },
      {
        cloudflareDns: {
          enabled: true,
          pendingProjects: 0,
          pendingDeletions: 0,
          trackingBlocked: false,
          errors: [
            {
              operation: "reconcile",
              errorMessage: "Cloudflare DNS request failed",
              attempts: 1,
              occurredAt: 1_700_000_000_000,
              statusCode: 99,
            },
          ],
        },
      },
      {
        cloudflareDns: {
          enabled: true,
          pendingProjects: 0,
          pendingDeletions: 0,
          trackingBlocked: false,
          errors: [
            {
              operation: "reconcile",
              errorMessage: "Cloudflare DNS request failed",
              attempts: 1,
              occurredAt: 1_700_000_000_000,
              nextRetryAt: -5,
            },
          ],
        },
      },
    ]

    for (const data of cases) {
      const stderr: string[] = []
      const exitCode = await projectRegistryCliRun(["status"], runOptions({ ...status, ...data }, [], [], stderr))
      expect(exitCode).toBe(1)
      expect(stderr.join("")).toBe("error: project-registryd returned malformed status data.\n")
    }
  })

  test("accepts additive DNS fields from a newer daemon and preserves them in JSON", async () => {
    const cloudflareDns = {
      enabled: true,
      pendingProjects: 0,
      pendingDeletions: 0,
      trackingBlocked: false,
      lastChecked: 42,
      errors: [
        {
          operation: "reconcile",
          errorMessage: "denied",
          attempts: 1,
          occurredAt: 42,
          futureHint: "check permissions",
        },
      ],
    }
    const human: string[] = []
    expect(await projectRegistryCliRun(["status"], runOptions({ ...status, cloudflareDns }, [], human, []))).toBe(0)
    expect(human.join("")).toContain("Caddy: pending")
    expect(human.join("")).toContain("Cloudflare DNS: error")
    const output: string[] = []
    expect(
      await projectRegistryCliRun(["status", "--json"], runOptions({ ...status, cloudflareDns }, [], output, [])),
    ).toBe(0)
    expect(JSON.parse(output.join(""))).toEqual({ success: true, data: { ...status, cloudflareDns } })
  })

  test("rejects out-of-range retry timestamps and invalid Cloudflare codes without throwing", async () => {
    for (const invalid of [{ nextRetryAt: Number.MAX_SAFE_INTEGER }, { cloudflareCode: -5 }, { cloudflareCode: 0 }]) {
      const stderr: string[] = []
      const cloudflareDns = {
        enabled: true,
        pendingProjects: 1,
        pendingDeletions: 0,
        trackingBlocked: false,
        errors: [{ operation: "reconcile", errorMessage: "denied", attempts: 1, occurredAt: 42, ...invalid }],
      }
      expect(await projectRegistryCliRun(["status"], runOptions({ ...status, cloudflareDns }, [], [], stderr))).toBe(1)
      expect(stderr.join("")).toContain("malformed status data")
    }
  })

  test("preserves Cloudflare DNS status verbatim in JSON output", async () => {
    const cloudflareDns = {
      enabled: true,
      pendingProjects: 1,
      pendingDeletions: 0,
      trackingBlocked: false,
      errors: [
        {
          owner: "david",
          project: "site",
          hostname: "site.example",
          operation: "reconcile",
          errorMessage: "Cloudflare DNS request failed",
          attempts: 2,
          occurredAt: 1_700_000_000_000,
        },
      ],
    }
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(
      ["status", "--json"],
      runOptions({ ...status, cloudflareDns }, [], stdout, []),
    )

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({ success: true, data: { ...status, cloudflareDns } })
  })

  test("keeps mutation JSON output free of the human DNS note", async () => {
    const stdout: string[] = []
    const exitCode = await projectRegistryCliRun(["project", "create", "--name", "site", "--json"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        if (init?.method === "POST") return Response.json({ success: true, data: mutation("create") })
        return Response.json({ success: true, data: { projects: [], revision: "current-revision" } })
      },
      stdout: (text) => stdout.push(text),
    })

    expect(exitCode).toBe(0)
    expect(JSON.parse(stdout.join(""))).toEqual({ success: true, data: mutation("create") })
  })

  test("notes asynchronous DNS handling on human project edit and delete output", async () => {
    const dnsNote =
      "Registry saved; DNS changes, when enabled, run asynchronously. Use project-registry status to check DNS.\n"
    const editStdout: string[] = []
    const editExit = await projectRegistryCliRun(["project", "edit", "site", "--docs"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        if (init?.method === "PATCH") return Response.json({ success: true, data: mutation("edit") })
        return Response.json({ success: true, data: { project: {}, revision: "current" } })
      },
      stdout: (text) => editStdout.push(text),
    })
    const deleteStdout: string[] = []
    const deleteExit = await projectRegistryCliRun(["project", "delete", "site"], {
      environment: { USER: "david" },
      requestFetch: async (_input, init) => {
        if (init?.method === "DELETE") return Response.json({ success: true, data: mutation("delete") })
        return Response.json({ success: true, data: { project: {}, revision: "current" } })
      },
      stdout: (text) => deleteStdout.push(text),
    })

    expect(editExit).toBe(0)
    expect(editStdout.join("")).toBe(`updated david/site\n${dnsNote}`)
    expect(deleteExit).toBe(0)
    expect(deleteStdout.join("")).toBe(`deleted david/site\n${dnsNote}`)
  })

  test("posts owner claims without resolving a registry project owner", async () => {
    const requests: { path: string; method: string }[] = []
    const exit = await projectRegistryCliRun(
      ["zitadel", "project-owner", "claim", "123", "--json", "--socket", "/tmp/test.sock"],
      {
        environment: {},
        requestFetch: async (input, init) => {
          requests.push({ path: new URL(String(input)).pathname, method: init?.method ?? "GET" })
          return Response.json({ success: true, data: { projectId: "123", subjectId: "456", outcome: "granted" } })
        },
        stdout: () => {},
      },
    )
    expect(exit).toBe(0)
    expect(requests).toEqual([{ path: "/api/v1/zitadel/projects/123/owner-claim", method: "POST" }])
  })

  test("manages Pages domains through the owner-scoped API with the current revision", async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    const stdout: string[] = []
    const domain = { hostname: "site.example.test", pagesProject: "site", purpose: "primary" }
    const options = {
      environment: { USER: "tim" },
      requestFetch: async (input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? "GET"
        requests.push({
          path: new URL(String(input)).pathname,
          method,
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        })
        if (method === "GET")
          return Response.json({ success: true, data: { revision: "current", pagesDomains: [domain] } })
        if (String(input).endsWith("/adopt")) {
          return Response.json({
            success: true,
            data: { key: { owner: "shared", name: "site" }, domain, queued: true },
          })
        }
        return Response.json({ success: true, data: { ...mutation("edit"), key: { owner: "shared", name: "site" } } })
      },
      stdout: (text: string) => stdout.push(text),
    }
    const base = "/api/v1/users/shared/projects/site/pages-domains"

    expect(await projectRegistryCliRun(["project", "pages-domain", "list", "site", "--owner", "shared"], options)).toBe(
      0,
    )
    expect(
      await projectRegistryCliRun(
        ["project", "pages-domain", "add", "site", "site.example.test", "--pages-project", "site", "--owner", "shared"],
        options,
      ),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(
        ["project", "pages-domain", "remove", "site", "site.example.test", "--owner", "shared"],
        options,
      ),
    ).toBe(0)
    expect(
      await projectRegistryCliRun(
        ["project", "pages-domain", "adopt", "site", "site.example.test", "--owner", "shared"],
        options,
      ),
    ).toBe(0)

    expect(requests).toEqual([
      { path: base, method: "GET", body: undefined },
      { path: base, method: "GET", body: undefined },
      { path: base, method: "POST", body: { expectedRevision: "current", ...domain } },
      { path: base, method: "GET", body: undefined },
      { path: `${base}/site.example.test`, method: "DELETE", body: { expectedRevision: "current" } },
      { path: `${base}/site.example.test/adopt`, method: "POST", body: undefined },
    ])
    expect(stdout[0]).toBe("site.example.test\tsite.pages.dev\tprimary\n")
    expect(stdout[1]).toContain("added Pages domain shared/site: site.example.test")
    expect(stdout[2]).toContain("removed Pages domain shared/site: site.example.test")
    expect(stdout[3]).toContain("queued adoption of Pages domain shared/site: site.example.test")
  })

  test("defaults Pages domain commands to the current user and reports API errors", async () => {
    const paths: string[] = []
    const stderr: string[] = []
    const exit = await projectRegistryCliRun(["project", "pages-domain", "list", "site", "--json"], {
      environment: { USER: "tim" },
      requestFetch: async (input) => {
        paths.push(new URL(String(input)).pathname)
        return Response.json(
          {
            success: false,
            error: { code: "projects.forbidden", message: "Access is forbidden.", op: "x", status: 403 },
          },
          { status: 403 },
        )
      },
      stderr: (text) => stderr.push(text),
    })

    expect(exit).toBe(1)
    expect(paths).toEqual(["/api/v1/users/tim/projects/site/pages-domains"])
    expect(stderr.join("")).toContain("projects.forbidden")
  })

  test("documents Pages domain commands in help", async () => {
    const { projectRegistryCliHelp } = await import("./projectRegistryCliHelp.js")

    expect(projectRegistryCliHelp).toContain("project pages-domain add <name> <hostname> --pages-project <project>")
    expect(projectRegistryCliHelp).toContain("project pages-domain adopt <name> <hostname>")
  })
})
