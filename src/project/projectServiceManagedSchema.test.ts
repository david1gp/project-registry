import { describe, expect, test } from "bun:test"
import * as a from "valibot"
import { projectCanonicalSchema } from "./projectCanonicalSchema.js"
import { projectServiceManagedSchema } from "./projectServiceManagedSchema.js"

describe("projectServiceManagedSchema", () => {
  test("validates optional systemd stop settings", () => {
    for (const killMode of ["control-group", "mixed", "process"]) {
      expect(a.safeParse(projectServiceManagedSchema, { autostart: true, killMode, timeoutStopSec: 40 }).success).toBe(
        true,
      )
    }
    for (const timeoutStopSec of [0, -1, 1.5, 86401, "40"]) {
      expect(a.safeParse(projectServiceManagedSchema, { autostart: true, timeoutStopSec }).success).toBe(false)
    }
    expect(a.safeParse(projectServiceManagedSchema, { autostart: true, killMode: "none" }).success).toBe(false)
  })
  test("validates schedules, defaults persistence and rejects unit injection and containers", () => {
    const parsed = a.safeParse(projectServiceManagedSchema, {
      autostart: true,
      schedule: { onCalendar: "*:0/5", randomizedDelaySec: "30s" },
    })
    expect(parsed.success && parsed.output.schedule?.persistent).toBe(true)
    for (const onCalendar of ["", "daily\n", "\nExecStart=evil", "daily;evil", "daily$evil", "daily=evil"]) {
      expect(a.safeParse(projectServiceManagedSchema, { autostart: true, schedule: { onCalendar } }).success).toBe(
        false,
      )
    }
    for (const randomizedDelaySec of ["15min\n", "15min\nExecStart=x", "1min;foo", "1min=foo", "15", "1min$X"]) {
      expect(
        a.safeParse(projectServiceManagedSchema, {
          autostart: true,
          schedule: { onCalendar: "daily", randomizedDelaySec },
        }).success,
      ).toBe(false)
    }
    expect(
      a.safeParse(projectServiceManagedSchema, {
        autostart: true,
        command: "podman run x",
        container: "podman",
        schedule: { onCalendar: "daily" },
      }).success,
    ).toBe(false)
  })
  test("accepts a minimal definition (command derived later) and a full one", () => {
    expect(a.safeParse(projectServiceManagedSchema, { autostart: true }).success).toBe(true)
    expect(
      a.safeParse(projectServiceManagedSchema, {
        command: "bun run start --port {port} --host {host}",
        envFile: "config/.env.production",
        autostart: false,
      }).success,
    ).toBe(true)
  })

  test("requires an explicit autostart decision", () => {
    expect(a.safeParse(projectServiceManagedSchema, { command: "bun run start" }).success).toBe(false)
  })

  test("rejects shell-shaped or escaping commands with the dev command grammar", () => {
    for (const command of ["bun run start && evil", "/usr/bin/node server.js", "../bin/serve", "vite --port {nope}"]) {
      expect(a.safeParse(projectServiceManagedSchema, { command, autostart: true }).success).toBe(false)
    }
  })

  test("rejects env files outside the project directory", () => {
    for (const envFile of ["/etc/shadow", "../other/.env", "a/../../.env", "./.env", "a//b", ".env;rm", ""]) {
      expect(a.safeParse(projectServiceManagedSchema, { envFile, autostart: true }).success).toBe(false)
    }
  })

  test("accepts a podman container service only with an explicit command", () => {
    const command = "podman run --publish 127.0.0.1:{port}:8080 localhost/app@sha256:abc -web"
    expect(a.safeParse(projectServiceManagedSchema, { command, container: "podman", autostart: true }).success).toBe(
      true,
    )
    expect(a.safeParse(projectServiceManagedSchema, { container: "podman", autostart: true }).success).toBe(false)
    expect(a.safeParse(projectServiceManagedSchema, { command, container: "docker", autostart: true }).success).toBe(
      false,
    )
  })

  test("a canonical row carries the service definition next to caddy and dev", () => {
    const parsed = a.safeParse(projectCanonicalSchema, {
      schemaVersion: 2,
      owner: "leo",
      name: "archive",
      services: [
        {
          id: "web",
          units: [],
          caddy: { port: 4310, domains: ["archive.wonder1.de"] },
          dev: { command: "vite --port {port}" },
          service: { autostart: true, envFile: ".env" },
        },
      ],
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.output.services[0]!.service).toEqual({ autostart: true, envFile: ".env" })
  })
})
