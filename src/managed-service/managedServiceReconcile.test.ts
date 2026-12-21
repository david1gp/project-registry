import { describe, expect, test } from "bun:test"
import {
  managedServiceConfigFixture,
  managedServiceFilesystemFake,
  managedServiceProjectFilesystemFake,
  managedServiceProjectFixture,
  managedServiceRunnerFake,
  type RunnerCall,
} from "../../test/fixtures/managedServiceFixtures.js"
import { managedServiceEntriesList } from "./managedServiceEntriesList.js"
import { managedServiceReconcile } from "./managedServiceReconcile.js"
import { managedServiceSelect } from "./managedServiceSelect.js"
import { managedServiceUnitMarker } from "./managedServiceUnitMarker.js"

const unitDirectory = managedServiceConfigFixture.unitDirectory
const archiveUnit = `${unitDirectory}/archive-web.service`
const projectFilesystem = managedServiceProjectFilesystemFake({
  archive: { packageJson: { scripts: { dev: "vite --port 3000" } }, files: ["node_modules/.bin/vite"] },
  blog: { packageJson: { scripts: { dev: "clear && nice rsbuild dev" } } },
})
const archive = managedServiceProjectFixture("leo", "archive", [
  { id: "web", port: 4310, service: { autostart: true } },
])

function systemctlCalls(calls: RunnerCall[]): string[] {
  return calls.map((call) => `${call.command} ${call.args.join(" ")}`)
}

describe("managedServiceReconcile", () => {
  test("adds, changes, leaves unchanged, and removes a scheduled timer", async () => {
    const filesystem = managedServiceFilesystemFake()
    const calls: RunnerCall[] = []
    const scheduled = (calendar: string) =>
      managedServiceProjectFixture("leo", "archive", [
        {
          id: "web",
          port: 4310,
          service: { autostart: true, command: "bun run start", schedule: { onCalendar: calendar, persistent: true } },
        },
      ])
    const run = (projects: (typeof archive)[]) =>
      managedServiceReconcile({
        config: managedServiceConfigFixture,
        projects,
        filesystem,
        projectFilesystem,
        runner: managedServiceRunnerFake(calls),
      })
    const first = await run([scheduled("daily")])
    expect(first.success && first.data.failures).toEqual([])
    expect(systemctlCalls(calls)).toEqual(["systemctl daemon-reload", "systemctl enable --now archive-web.timer"])
    expect(filesystem.files.get(archiveUnit)).toContain("Type=oneshot")
    calls.length = 0
    const normalized: string[] = []
    filesystem.normalizeUnitMode = async (path) => {
      normalized.push(path)
    }
    await run([scheduled("daily")])
    expect(normalized).toEqual([archiveUnit, `${unitDirectory}/archive-web.timer`])
    expect(calls).toEqual([])
    await run([scheduled("hourly")])
    expect(systemctlCalls(calls)).toEqual([
      "systemctl daemon-reload",
      "systemctl enable --now archive-web.timer",
      "systemctl restart archive-web.timer",
    ])
    calls.length = 0
    await run([archive])
    expect(filesystem.files.has(`${unitDirectory}/archive-web.timer`)).toBe(false)
    expect(systemctlCalls(calls)).toContain("systemctl disable --now archive-web.timer")
    calls.length = 0
    await run([scheduled("daily")])
    calls.length = 0
    await run([])
    expect(systemctlCalls(calls)).toContain("systemctl disable --now archive-web.timer")
    expect(filesystem.files.has(`${unitDirectory}/archive-web.timer`)).toBe(false)
  })
  test("leaves marker-owned legacy units untouched and reports pending rename", async () => {
    const calls: RunnerCall[] = []
    const old = `${unitDirectory}/proj-archive-web.service`
    const filesystem = managedServiceFilesystemFake({ [old]: `${managedServiceUnitMarker}\n` })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [archive],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
      startup: true,
    })
    expect(result.success && result.data.failures).toEqual([
      "archive-web.service: pending rename; legacy unit is still installed",
    ])
    expect(filesystem.files.has(old)).toBe(true)
    expect(filesystem.files.get(archiveUnit)).toContain("Environment=PORT=4310")
    expect(systemctlCalls(calls)).toEqual(["systemctl daemon-reload"])
    calls.length = 0
    await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [archive],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
      startup: true,
    })
    expect(calls).toEqual([])
  })

  test("prepares a scheduled service and timer without touching the old units", async () => {
    const calls: RunnerCall[] = []
    const old = `${unitDirectory}/proj-archive-web.service`
    const oldTimer = `${unitDirectory}/proj-archive-web.timer`
    const filesystem = managedServiceFilesystemFake({
      [old]: `${managedServiceUnitMarker}\n`,
      [oldTimer]: `${managedServiceUnitMarker}\n`,
    })
    const scheduled = managedServiceProjectFixture("leo", "archive", [
      {
        id: "web",
        service: { autostart: true, command: "bun run start", schedule: { onCalendar: "daily", persistent: true } },
      },
    ])
    await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [scheduled],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
      startup: true,
    })
    expect(filesystem.files.get(archiveUnit)).toContain("Type=oneshot")
    expect(filesystem.files.get(`${unitDirectory}/archive-web.timer`)).toContain(managedServiceUnitMarker)
    expect(filesystem.files.has(old)).toBe(true)
    expect(filesystem.files.has(oldTimer)).toBe(true)
    expect(systemctlCalls(calls)).toEqual(["systemctl daemon-reload"])
  })

  test("rejects ambiguous project and service names without confusing unrelated projects", () => {
    const listed = managedServiceEntriesList([
      managedServiceProjectFixture("leo", "foo", [{ id: "bar-baz", service: { autostart: true } }]),
      managedServiceProjectFixture("tim", "foo-bar", [{ id: "baz", service: { autostart: true } }]),
      managedServiceProjectFixture("leo", "foo", [{ id: "other", service: { autostart: true } }]),
    ])
    expect(listed.conflicts).toEqual(["foo-bar-baz.service"])
    expect(managedServiceSelect(listed, "foo", "bar-baz", false).success).toBe(false)
    expect(managedServiceSelect(listed, "foo-bar", "baz", false).success).toBe(false)
    expect(managedServiceSelect(listed, "foo", "other", false).success).toBe(true)
    expect(managedServiceSelect(listed, "foo", undefined, true).success).toBe(false)
  })

  test("disabled config never touches the filesystem or systemd", async () => {
    const calls: RunnerCall[] = []
    const filesystem = managedServiceFilesystemFake({
      [`${unitDirectory}/old-web.service`]: managedServiceUnitMarker,
    })
    const result = await managedServiceReconcile({
      config: { ...managedServiceConfigFixture, enabled: false },
      projects: [archive],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
    })
    expect(result.success).toBe(true)
    expect(filesystem.writes).toEqual([])
    expect(filesystem.removals).toEqual([])
    expect(calls).toEqual([])
  })

  test("writes a new unit with the derived command on the row port, reloads, enables, and starts it", async () => {
    const calls: RunnerCall[] = []
    const filesystem = managedServiceFilesystemFake()
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [archive],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.written).toEqual(["archive-web.service"])
    expect(result.data.failures).toEqual([])
    expect(filesystem.files.get(archiveUnit)).toContain(
      "ExecStart=/projects/archive/node_modules/.bin/vite --port 4310 --strictPort --host 127.0.0.1",
    )
    expect(systemctlCalls(calls)).toEqual([
      "systemctl daemon-reload",
      "systemctl enable archive-web.service",
      "systemctl restart archive-web.service",
    ])
  })

  test("stop-setting-only changes reload without restarting a running service", async () => {
    const filesystem = managedServiceFilesystemFake()
    const options = { config: managedServiceConfigFixture, projects: [archive], filesystem, projectFilesystem }
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake([]) })
    const original = filesystem.files.get(archiveUnit)!
    filesystem.files.set(
      archiveUnit,
      original.replace("[Service]\n", "[Service]\nKillSignal=SIGINT\nKillMode=mixed\nTimeoutStopSec=120\n"),
    )
    const calls: RunnerCall[] = []
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake(calls) })
    expect(systemctlCalls(calls)).toEqual(["systemctl daemon-reload"])
    expect(filesystem.files.get(archiveUnit)).toBe(original)
  })

  test("an unchanged unit is untouched by mutations but started at daemon startup", async () => {
    const filesystem = managedServiceFilesystemFake()
    const options = { config: managedServiceConfigFixture, projects: [archive], filesystem, projectFilesystem }
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake([]) })

    const mutationCalls: RunnerCall[] = []
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake(mutationCalls) })
    expect(mutationCalls).toEqual([])
    expect(filesystem.writes).toHaveLength(1)

    const startupCalls: RunnerCall[] = []
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake(startupCalls), startup: true })
    expect(systemctlCalls(startupCalls)).toEqual([
      "systemctl enable archive-web.service",
      "systemctl start archive-web.service",
    ])
  })

  test("an unchanged autostart timer is enabled and started on daemon startup", async () => {
    const filesystem = managedServiceFilesystemFake()
    const scheduled = managedServiceProjectFixture("leo", "archive", [
      {
        id: "web",
        service: { autostart: true, command: "bun run start", schedule: { onCalendar: "daily", persistent: true } },
      },
    ])
    const options = { config: managedServiceConfigFixture, projects: [scheduled], filesystem, projectFilesystem }
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake([]) })
    const calls: RunnerCall[] = []
    await managedServiceReconcile({ ...options, runner: managedServiceRunnerFake(calls), startup: true })
    expect(systemctlCalls(calls)).toEqual(["systemctl enable --now archive-web.timer"])
  })

  test("a changed non-autostart definition is disabled but never stopped", async () => {
    const calls: RunnerCall[] = []
    const manual = managedServiceProjectFixture("leo", "archive", [
      { id: "web", port: 4310, service: { autostart: false, command: "bun run start --port {port}" } },
    ])
    await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [manual],
      runner: managedServiceRunnerFake(calls),
      filesystem: managedServiceFilesystemFake(),
      projectFilesystem,
    })
    expect(systemctlCalls(calls)).toEqual(["systemctl daemon-reload", "systemctl disable archive-web.service"])
  })

  test("removes only marker-bearing units whose row disappeared", async () => {
    const calls: RunnerCall[] = []
    const stale = `${unitDirectory}/gone-web.service`
    const handWritten = `${unitDirectory}/handmade-web.service`
    const filesystem = managedServiceFilesystemFake({
      [stale]: `${managedServiceUnitMarker}\n[Service]\n`,
      [handWritten]: "[Service]\nExecStart=/bin/true\n",
      [`${unitDirectory}/caddy.service`]: "[Service]\n",
    })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
    })
    expect(result.success && result.data.removed).toEqual(["gone-web.service"])
    expect(filesystem.removals).toEqual([stale])
    expect(filesystem.files.has(handWritten)).toBe(true)
    expect(systemctlCalls(calls)).toEqual([
      "systemctl disable --now gone-web.service",
      "systemctl daemon-reload",
      "systemctl reset-failed gone-web.service",
    ])
  })

  test("a failing reset-failed for a never-loaded unit is ignored", async () => {
    const calls: RunnerCall[] = []
    const stale = `${unitDirectory}/gone-web.service`
    const filesystem = managedServiceFilesystemFake({ [stale]: `${managedServiceUnitMarker}\n[Service]\n` })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [],
      runner: managedServiceRunnerFake(calls, (call) =>
        call.args[0] === "reset-failed"
          ? { exitCode: 1, stderr: "Unit gone-web.service not loaded." }
          : { exitCode: 0 },
      ),
      filesystem,
      projectFilesystem,
    })
    expect(result.success && result.data.removed).toEqual(["gone-web.service"])
    expect(result.success && result.data.failures).toEqual([])
    expect(systemctlCalls(calls)).toContain("systemctl reset-failed gone-web.service")
  })

  test("never overwrites an unmanaged unit that has the managed name", async () => {
    const filesystem = managedServiceFilesystemFake({ [archiveUnit]: "[Service]\nExecStart=/bin/true\n" })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [archive],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem,
    })
    expect(filesystem.writes).toEqual([])
    expect(result.success && result.data.failures).toEqual([
      "archive-web.service: an unmanaged unit with this name exists",
    ])
  })

  test("a row that fails to resolve keeps its existing unit instead of deleting it", async () => {
    const existing = `${managedServiceUnitMarker}\nold\n`
    const filesystem = managedServiceFilesystemFake({ [`${unitDirectory}/missing-web.service`]: existing })
    const missing = managedServiceProjectFixture("leo", "missing", [
      { id: "web", port: 4320, service: { autostart: true } },
    ])
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [missing],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem,
    })
    expect(filesystem.removals).toEqual([])
    expect(result.success && result.data.failures[0]).toStartWith("missing-web.service:")
  })

  test("two owners claiming the same unit name both stay unrendered and are reported", async () => {
    const filesystem = managedServiceFilesystemFake()
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        archive,
        managedServiceProjectFixture("tim", "archive", [{ id: "web", port: 4311, service: { autostart: true } }]),
      ],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem,
    })
    expect(filesystem.writes).toEqual([])
    expect(result.success && result.data.failures).toEqual([
      "archive-web.service: claimed by more than one registry service",
    ])
  })

  test("shell-chain dev scripts fall back to bun run dev with PORT/HOST env, like dev up", async () => {
    const filesystem = managedServiceFilesystemFake()
    await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        managedServiceProjectFixture("tim", "blog", [{ id: "web", port: 4400, service: { autostart: true } }]),
      ],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem,
    })
    const unit = filesystem.files.get(`${unitDirectory}/blog-web.service`) ?? ""
    expect(unit).toContain("ExecStart=/usr/bin/env bun run dev")
    expect(unit).toContain("Environment=PORT=4400")
  })

  test("reconciles a preview service with preview:start and its .env.preview file", async () => {
    const calls: RunnerCall[] = []
    const filesystem = managedServiceFilesystemFake()
    const previewFilesystem = managedServiceProjectFilesystemFake({
      archive: {
        packageJson: { scripts: { dev: "vite --port 3000" } },
        files: ["node_modules/.bin/vite", ".env.preview"],
      },
    })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        managedServiceProjectFixture("leo", "archive", [
          {
            id: "web",
            port: 4310,
            service: {
              autostart: true,
              command: "bun run preview:start",
              envFile: ".env.preview",
              killMode: "mixed",
              timeoutStopSec: 40,
            },
          },
        ]),
      ],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem: previewFilesystem,
    })
    expect(result.success && result.data.failures).toEqual([])
    const unit = filesystem.files.get(archiveUnit) ?? ""
    expect(unit).toContain("ExecStart=/usr/bin/env bun run preview:start")
    expect(unit).toContain("EnvironmentFile=-/projects/archive/.env.preview")
    expect(unit).toContain("KillMode=mixed\nTimeoutStopSec=40\n")
    expect(unit).toContain("Environment=PORT=4310")
    expect(systemctlCalls(calls)).toEqual([
      "systemctl daemon-reload",
      "systemctl enable archive-web.service",
      "systemctl restart archive-web.service",
    ])
  })

  test("refuses env files that symlink out of the project directory", async () => {
    const linked = managedServiceProjectFilesystemFake({
      archive: { packageJson: { scripts: { dev: "vite" } }, symlinks: { ".env": "/home/leo/.secrets" } },
    })
    const filesystem = managedServiceFilesystemFake()
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        managedServiceProjectFixture("leo", "archive", [
          { id: "web", port: 4310, service: { autostart: true, envFile: ".env", command: "bun run start" } },
        ]),
      ],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem: linked,
    })
    expect(filesystem.writes).toEqual([])
    expect(result.success && result.data.failures).toEqual([
      "archive-web.service: service env file must not be a symlink",
    ])
  })

  test("a background worker without a Caddy route runs its explicit command with no port or domains", async () => {
    const calls: RunnerCall[] = []
    const filesystem = managedServiceFilesystemFake()
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        managedServiceProjectFixture("leo", "archive", [
          { id: "worker", service: { autostart: true, command: "bun run ./worker.ts" } },
        ]),
      ],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem,
    })
    expect(result.success && result.data.failures).toEqual([])
    const unit = filesystem.files.get(`${unitDirectory}/archive-worker.service`) ?? ""
    expect(unit).toContain("ExecStart=/usr/bin/env bun run ./worker.ts")
    expect(unit).not.toContain("PORT=")
    expect(unit).not.toContain("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS")
    expect(systemctlCalls(calls)).toEqual([
      "systemctl daemon-reload",
      "systemctl enable archive-worker.service",
      "systemctl restart archive-worker.service",
    ])
  })

  test("a background worker needs an explicit command and {port} placeholders fail", async () => {
    const filesystem = managedServiceFilesystemFake()
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [
        managedServiceProjectFixture("leo", "archive", [
          { id: "derived", service: { autostart: true } },
          { id: "ported", service: { autostart: true, command: "bun run ./worker.ts --port {port}" } },
        ]),
      ],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem,
    })
    expect(filesystem.writes).toEqual([])
    expect(result.success && result.data.failures).toEqual([
      "archive-derived.service: background worker without a registry port needs an explicit service command",
      "archive-ported.service: dev command placeholders need a port",
    ])
  })

  test("a podman container row renders a rootless container unit for the service user's uid", async () => {
    const calls: RunnerCall[] = []
    const scraper = managedServiceProjectFixture("shared", "scraper", [
      {
        id: "default",
        port: 11111,
        service: {
          autostart: true,
          container: "podman",
          command: "podman run --publish 127.0.0.1:{port}:8080 localhost/scraper@sha256:abc -web",
        },
      },
    ])
    const filesystem = managedServiceFilesystemFake({
      "/etc/passwd": "root:x:0:0::/root:/bin/sh\nprojects:x:994:1007::/home/projects:/bin/bash\n",
    })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [scraper],
      runner: managedServiceRunnerFake(calls),
      filesystem,
      projectFilesystem: managedServiceProjectFilesystemFake({ scraper: {} }),
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.failures).toEqual([])
    const unit = filesystem.files.get(`${unitDirectory}/scraper-default.service`) ?? ""
    expect(unit).toContain("Environment=XDG_RUNTIME_DIR=/run/user/994")
    expect(unit).toContain(
      "--runroot /run/user/994/containers run --rm --replace --name scraper-default --cgroups=split",
    )
    expect(unit).toContain("--publish 127.0.0.1:11111:8080 localhost/scraper@sha256:abc -web")
    expect(unit).not.toContain("NoNewPrivileges")
    expect(systemctlCalls(calls)).toEqual([
      "systemctl daemon-reload",
      "systemctl enable scraper-default.service",
      "systemctl restart scraper-default.service",
    ])
  })

  test("a container row whose service user is missing from passwd fails without writing a unit", async () => {
    const scraper = managedServiceProjectFixture("shared", "scraper", [
      {
        id: "default",
        port: 11111,
        service: { autostart: true, container: "podman", command: "podman run localhost/scraper@sha256:abc" },
      },
    ])
    const filesystem = managedServiceFilesystemFake({ "/etc/passwd": "root:x:0:0::/root:/bin/sh\n" })
    const result = await managedServiceReconcile({
      config: managedServiceConfigFixture,
      projects: [scraper],
      runner: managedServiceRunnerFake([]),
      filesystem,
      projectFilesystem: managedServiceProjectFilesystemFake({ scraper: {} }),
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.written).toEqual([])
    expect(result.data.failures).toEqual(["scraper-default.service: service user projects is not in passwd"])
  })
})
