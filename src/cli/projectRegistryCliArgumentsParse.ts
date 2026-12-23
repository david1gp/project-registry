import * as a from "valibot"
import { createResult, createResultError, type Result } from "#result"
import { projectDomainNormalize } from "../project/projectDomainNormalize.js"
import { projectDomainValidate } from "../project/projectDomainValidate.js"
import { projectPagesDomainHostnameSchema } from "../project/projectPagesDomainHostnameSchema.js"
import { projectPagesDomainPagesProjectSchema } from "../project/projectPagesDomainPagesProjectSchema.js"
import { type ProjectPagesDomain, projectPagesDomainSchema } from "../project/projectPagesDomainSchema.js"
import { projectServiceDevCommandValidate } from "../project/projectServiceDevCommandValidate.js"
import { projectServiceEnvFileValidate } from "../project/projectServiceEnvFileValidate.js"
import {
  type ProjectServiceManagedContainer,
  projectServiceManagedContainers,
} from "../project/projectServiceManagedContainers.js"
import type { ProjectServiceOwnership } from "../project/projectServiceOwnershipSchema.js"
import { projectServiceScheduleSchema } from "../project/projectServiceScheduleSchema.js"
import type { ProjectRegistryCliCaddyOptions } from "./ProjectRegistryCliCaddyOptions.js"
import type { ProjectRegistryCliInvocation } from "./ProjectRegistryCliInvocation.js"

const projectNamePattern = /^[a-z0-9][a-z0-9-]*$/
const projectNameRequirement =
  "Project names must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens."
const projectNameHint = "Use a name such as 'my-project'."
const ownerPattern = /^[A-Za-z_][A-Za-z0-9_.-]*\$?$/
const serviceIdPattern = /^[a-z0-9][a-z0-9-]*$/
const zonePattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/
const maximumAccessLogLimit = 1_000
const maximumAccessLogCursorLength = 4_096
const cloudflareTokenArgumentsError = "Cloudflare token command arguments are invalid."

function positiveIntegerParse(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function portParse(value: string | undefined): number | undefined {
  const parsed = positiveIntegerParse(value)
  return parsed !== undefined && parsed <= 65535 ? parsed : undefined
}

function finiteNumberParse(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function optionValue(argument: string, name: string, args: readonly string[], index: number): string | undefined {
  return argument === name ? args[index + 1] : argument.slice(`${name}=`.length)
}

function optionUsesNextArgument(argument: string): boolean {
  return !argument.includes("=")
}

function projectNameError(op: string): Extract<Result<never>, { success: false }> & { hint: string } {
  return { ...createResultError(op, projectNameRequirement), hint: projectNameHint }
}

function projectNameOptionError(op: string): Extract<Result<never>, { success: false }> & { hint: string } {
  return {
    ...createResultError(op, `Option --name requires a valid project name. ${projectNameRequirement}`),
    hint: projectNameHint,
  }
}

function cloudflareTokenSetPositionalsMatch(positionals: readonly string[]): boolean {
  return positionals[0] === "user" && positionals[1] === "cloudflare-token" && positionals[2] === "set"
}

export function projectRegistryCliArgumentsParse(args: readonly string[]): Result<ProjectRegistryCliInvocation> {
  const op = "projectRegistryCliArgumentsParse"
  const positionals: string[] = []
  const domains: string[] = []
  const headerUpEntries: string[] = []
  const labels: Record<string, string> = {}
  const listMetadata: Record<string, string | undefined> = {}
  const removeLabels: string[] = []
  const seen = new Set<string>()
  const booleans = new Set<string>()
  let socket: string | undefined
  let limit: number | undefined
  let flagName: string | undefined
  let service: string | undefined
  let ownership: ProjectServiceOwnership | undefined
  let noDns = false
  let port: number | undefined
  let path: string | undefined
  let docsPath: string | undefined
  let owner: string | undefined
  let toOwner: string | undefined
  let sourcePathRewrite: { from: string; to: string } | undefined
  let before: string | undefined
  let ttlMs: number | undefined
  let devRoot: string | undefined
  let devDirectory: string | undefined
  let devCommand: string | undefined
  let serviceCommand: string | undefined
  let serviceEnvFile: string | undefined
  let serviceContainer: ProjectServiceManagedContainer | undefined
  let scheduleCalendar: string | undefined
  let scheduleRandomDelay: string | undefined
  let stateFile: string | undefined
  let stateDir: string | undefined
  let pagesProject: string | undefined
  let pagesPurpose: ProjectPagesDomain["purpose"] | undefined
  let kind: "proxy" | "static" | "redirect" | undefined
  let redirectTo: string | undefined
  let access: "internal" | "external" | undefined
  let networkVisibility: "public" | "private" | undefined
  let flushInterval: number | undefined
  let section: string | undefined
  let hasListMetadata = false
  let json = false
  let hasOidcPaths = false
  let clearOidcPaths = false
  const oidcPaths: string[] = []
  let help = false
  let version = false
  let verbose = false
  let hasLabels = false
  let clearLabels = false
  let tokenStdin = false
  let apply = false
  let all = false
  let force = false
  let fix = false

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    if (["--json", "--help", "-h", "--version", "-V", "--verbose"].includes(argument)) {
      const key = argument === "-h" ? "--help" : argument === "-V" ? "--version" : argument
      if (seen.has(key)) return createResultError(op, `Option ${key} may only be provided once.`)
      seen.add(key)
      if (key === "--json") json = true
      if (key === "--help") help = true
      if (key === "--version") version = true
      if (key === "--verbose") verbose = true
      continue
    }

    const booleanNames = [
      "--docs",
      "--no-docs",
      "--browse",
      "--no-browse",
      "--disabled",
      "--enabled",
      "--spa",
      "--no-spa",
      "--http",
      "--clear-labels",
      "--clear-oidc-paths",
      "--clear-dev-command",
      "--clear-service-command",
      "--remove-service",
      "--clear-service-env-file",
      "--clear-service-container",
      "--clear-service-schedule",
      "--autostart",
      "--no-autostart",
      "--follow",
      "-f",
      "--no-dns",
      "--token-stdin",
      "--apply",
      "--all",
      "--force",
      "--fix",
    ]
    // svc-only short/follow flags stay unknown everywhere else.
    const svcOnly = argument === "--follow" || argument === "-f" || argument === "-n" || argument.startsWith("-n=")
    if (svcOnly && positionals[0] !== "svc") return createResultError(op, `Unknown option: ${argument}.`)
    if (booleanNames.includes(argument)) {
      if (booleans.has(argument)) return createResultError(op, `Option ${argument} may only be provided once.`)
      booleans.add(argument)
      if (argument === "--clear-labels") clearLabels = true
      if (argument === "--clear-oidc-paths") clearOidcPaths = true
      if (argument === "--no-dns") noDns = true
      if (argument === "--token-stdin") tokenStdin = true
      if (argument === "--apply") apply = true
      if (argument === "--all") all = true
      if (argument === "--force") force = true
      if (argument === "--fix") fix = true
      continue
    }

    const optionNames = [
      "--socket",
      "--limit",
      "--name",
      "--service",
      "--ownership",
      "--port",
      "--domain",
      "--path",
      "--docs-path",
      "--redirect-to",
      "--kind",
      "--access",
      "--network-visibility",
      "--header-up",
      "--label",
      "--metadata",
      "--section",
      "--remove-label",
      "--oidc-path",
      "--flush-interval",
      "--owner",
      "--to-owner",
      "--source-path-rewrite",
      "--before",
      "--ttl",
      "--root",
      "--dir",
      "--dev-command",
      "--service-command",
      "--service-env-file",
      "--service-container",
      "--service-schedule-calendar",
      "--service-schedule-random-delay",
      "-n",
      "--state-file",
      "--state-dir",
      "--pages-project",
      "--purpose",
    ]
    const option = optionNames.find((name) => argument === name || argument.startsWith(`${name}=`))
    if (option !== undefined) {
      const repeatable =
        option === "--domain" ||
        option === "--oidc-path" ||
        option === "--header-up" ||
        option === "--label" ||
        option === "--metadata" ||
        option === "--remove-label"
      if (!repeatable && seen.has(option)) return createResultError(op, `Option ${option} may only be provided once.`)
      seen.add(option)
      const value = optionValue(argument, option, args, index)
      if (optionUsesNextArgument(argument)) index += 1

      if (option === "--socket") {
        if (value === undefined || value.length === 0 || value.startsWith("-")) {
          return createResultError(op, "Option --socket requires a path.")
        }
        socket = value
        continue
      }
      if (option === "--limit") {
        limit = positiveIntegerParse(value)
        if (limit === undefined) return createResultError(op, "Option --limit requires a positive integer.")
        continue
      }
      if (option === "--name") {
        if (value === undefined || !projectNamePattern.test(value)) {
          return projectNameOptionError(op)
        }
        flagName = value
        continue
      }
      if (option === "--service") {
        if (value === undefined || !serviceIdPattern.test(value)) {
          return createResultError(
            op,
            "Option --service requires a service ID starting with a lowercase letter or digit and containing only lowercase letters, digits, and hyphens.",
          )
        }
        service = value
        continue
      }
      if (option === "--ownership") {
        if (value !== "registry" && value !== "external") {
          return createResultError(op, "Option --ownership must be registry or external.")
        }
        ownership = value
        continue
      }
      if (option === "--port") {
        port = portParse(value)
        if (port === undefined) return createResultError(op, "Option --port requires an integer from 1 through 65535.")
        continue
      }
      if (option === "--domain") {
        if (value === undefined || value.length === 0 || value.startsWith("-")) {
          return createResultError(op, "Option --domain requires a hostname.")
        }
        domains.push(value)
        continue
      }
      if (option === "--oidc-path") {
        if (value === undefined || value.length === 0 || (optionUsesNextArgument(argument) && value.startsWith("-"))) {
          return createResultError(op, "Option --oidc-path requires a path pattern.")
        }
        oidcPaths.push(value)
        hasOidcPaths = true
        continue
      }
      if (option === "--path") {
        if (value === undefined || value.startsWith("-")) return createResultError(op, "Option --path requires a path.")
        path = value
        continue
      }
      if (option === "--docs-path") {
        if (value === undefined || value.startsWith("-"))
          return createResultError(op, "Option --docs-path requires a path.")
        docsPath = value
        continue
      }
      if (option === "--to-owner") {
        if (value === undefined || !ownerPattern.test(value))
          return createResultError(op, "Option --to-owner requires a valid Unix username.")
        toOwner = value
        continue
      }
      if (option === "--source-path-rewrite") {
        const separator = value?.indexOf("=") ?? -1
        if (value === undefined || separator <= 0 || separator === value.length - 1)
          return createResultError(op, "Option --source-path-rewrite requires <fromPrefix>=<toPrefix>.")
        sourcePathRewrite = { from: value.slice(0, separator), to: value.slice(separator + 1) }
        continue
      }
      if (option === "--owner") {
        if (value === undefined || !ownerPattern.test(value)) {
          return createResultError(op, "Option --owner requires a valid Unix username.")
        }
        owner = value
        continue
      }
      if (option === "--before") {
        if (
          value === undefined ||
          value.length === 0 ||
          (optionUsesNextArgument(argument) && value.startsWith("-")) ||
          value.length > maximumAccessLogCursorLength
        ) {
          return createResultError(op, "Option --before requires a bounded cursor.")
        }
        before = value
        continue
      }
      if (option === "--ttl") {
        const parsed = positiveIntegerParse(value)
        if (parsed === undefined || parsed > 86_400_000) {
          return createResultError(op, "Option --ttl requires a positive integer of milliseconds up to 86400000.")
        }
        ttlMs = parsed
        continue
      }
      if (option === "--root") {
        if (value === undefined || !value.startsWith("/") || value.includes("\0")) {
          return createResultError(op, "Option --root requires an absolute directory path.")
        }
        devRoot = value
        continue
      }
      if (option === "--dir") {
        if (value === undefined || value.length === 0 || value.startsWith("-") || value.includes("\0")) {
          return createResultError(op, "Option --dir requires a directory path.")
        }
        devDirectory = value
        continue
      }
      if (option === "--dev-command") {
        const devCommandR = projectServiceDevCommandValidate(value)
        if (value === undefined || !devCommandR.success) {
          return createResultError(
            op,
            "Option --dev-command requires an argv string without shell metacharacters, e.g. 'bun run dev -- --port {port}'.",
          )
        }
        devCommand = value.trim()
        continue
      }
      if (option === "--service-command") {
        const commandR = projectServiceDevCommandValidate(value)
        if (value === undefined || !commandR.success) {
          return createResultError(
            op,
            "Option --service-command requires an argv string without shell metacharacters, e.g. 'bun run start --port {port}'.",
          )
        }
        serviceCommand = value.trim()
        continue
      }
      if (option === "--service-env-file") {
        if (value === undefined || !projectServiceEnvFileValidate(value).success) {
          return createResultError(
            op,
            "Option --service-env-file requires a relative path inside the project directory, e.g. '.env.production'.",
          )
        }
        serviceEnvFile = value
        continue
      }
      if (option === "--service-schedule-calendar") {
        if (!a.safeParse(projectServiceScheduleSchema.entries.onCalendar, value).success)
          return createResultError(op, "Option --service-schedule-calendar requires a safe calendar expression.")
        scheduleCalendar = value
        continue
      }
      if (option === "--service-schedule-random-delay") {
        if (value === undefined || !a.safeParse(projectServiceScheduleSchema.entries.randomizedDelaySec, value).success)
          return createResultError(op, "Option --service-schedule-random-delay requires a timespan, e.g. 15min.")
        scheduleRandomDelay = value
        continue
      }
      if (option === "--service-container") {
        const container = projectServiceManagedContainers.find((name) => name === value)
        if (container === undefined) {
          return createResultError(
            op,
            `Option --service-container requires one of: ${projectServiceManagedContainers.join(", ")}.`,
          )
        }
        serviceContainer = container
        continue
      }
      if (option === "-n") {
        limit = positiveIntegerParse(value)
        if (limit === undefined) return createResultError(op, "Option -n requires a positive integer.")
        continue
      }
      if (option === "--state-file") {
        if (value === undefined || value.length === 0 || value.startsWith("-")) {
          return createResultError(op, "Option --state-file requires a path.")
        }
        stateFile = value
        continue
      }
      if (option === "--state-dir") {
        if (value === undefined || value.length === 0 || value.startsWith("-")) {
          return createResultError(op, "Option --state-dir requires a directory.")
        }
        stateDir = value
        continue
      }
      if (option === "--pages-project") {
        if (!a.safeParse(projectPagesDomainPagesProjectSchema, value).success) {
          return createResultError(
            op,
            "Option --pages-project requires a Cloudflare Pages project name (lowercase letters, digits, hyphens; not a .pages.dev hostname).",
          )
        }
        pagesProject = value
        continue
      }
      if (option === "--purpose") {
        const purposeR = a.safeParse(projectPagesDomainSchema.entries.purpose, value)
        if (!purposeR.success) return createResultError(op, "Option --purpose must be primary or www-redirect.")
        pagesPurpose = purposeR.output
        continue
      }
      if (option === "--redirect-to") {
        if (value === undefined || value.startsWith("-"))
          return createResultError(op, "Option --redirect-to requires a URL.")
        redirectTo = value
        continue
      }
      if (option === "--kind") {
        if (value !== "proxy" && value !== "static" && value !== "redirect") {
          return createResultError(op, "Option --kind must be proxy, static or redirect.")
        }
        kind = value
        continue
      }
      if (option === "--access") {
        if (value !== "internal" && value !== "external") {
          return createResultError(op, "Option --access must be internal or external.")
        }
        access = value
        continue
      }
      if (option === "--network-visibility") {
        if (value !== "public" && value !== "private") {
          return createResultError(op, "Option --network-visibility must be public or private.")
        }
        networkVisibility = value
        continue
      }
      if (option === "--header-up") {
        if (value === undefined || !value.includes("=")) {
          if (cloudflareTokenSetPositionalsMatch(positionals))
            return createResultError(op, cloudflareTokenArgumentsError)
          return createResultError(
            op,
            `Option --header-up requires K=V${value === undefined ? "." : `, got: ${value}.`}`,
          )
        }
        headerUpEntries.push(value)
        continue
      }
      if (option === "--section") {
        if (value === undefined || value.trim() === "" || value.startsWith("-")) {
          return createResultError(op, "Option --section requires a section name.")
        }
        section = value
        continue
      }
      if (option === "--metadata") {
        if (value === undefined || value.trim() === "" || (optionUsesNextArgument(argument) && value.startsWith("-"))) {
          return createResultError(op, "Option --metadata requires a key or key=value.")
        }
        for (const token of value.split(",")) {
          const trimmed = token.trim()
          if (trimmed === "") continue
          const separator = trimmed.indexOf("=")
          if (separator === -1) {
            listMetadata[trimmed] = undefined
          } else {
            const key = trimmed.slice(0, separator).trim()
            if (key === "") return createResultError(op, "Option --metadata requires a non-blank key.")
            listMetadata[key] = trimmed.slice(separator + 1)
          }
        }
        hasListMetadata = true
        continue
      }
      if (option === "--label") {
        if (value === undefined || !value.includes("=")) {
          if (cloudflareTokenSetPositionalsMatch(positionals))
            return createResultError(op, cloudflareTokenArgumentsError)
          return createResultError(op, `Option --label requires K=V${value === undefined ? "." : `, got: ${value}.`}`)
        }
        const separator = value.indexOf("=")
        const key = value.slice(0, separator)
        if (key.trim() === "") return createResultError(op, "Option --label requires a non-blank key.")
        Object.defineProperty(labels, key, {
          configurable: true,
          enumerable: true,
          value: value.slice(separator + 1),
          writable: true,
        })
        hasLabels = true
        listMetadata[key] = value.slice(separator + 1)
        continue
      }
      if (option === "--remove-label") {
        if (value === undefined || value.trim() === "")
          return createResultError(op, "Option --remove-label requires a non-blank key.")
        removeLabels.push(value)
        continue
      }

      flushInterval = finiteNumberParse(value)
      if (flushInterval === undefined) return createResultError(op, "Option --flush-interval requires a finite number.")
      continue
    }

    if (argument.startsWith("-")) {
      if (cloudflareTokenSetPositionalsMatch(positionals)) return createResultError(op, cloudflareTokenArgumentsError)
      return createResultError(op, `Unknown option: ${argument}.`)
    }
    positionals.push(argument)
  }

  if (help && version) return createResultError(op, "Options --help and --version cannot be combined.")
  if (help) return createResult({ command: { kind: "help" }, json, socket })
  if (version)
    return createResult({ command: { kind: "version", ...(verbose ? { verbose: true } : {}) }, json, socket })
  if (verbose) return createResultError(op, "Option --verbose requires --version or -V.")
  if (positionals.length === 0) return createResultError(op, "A command is required.")
  if (apply && positionals[0] !== "perms") return createResultError(op, "Option --apply is only valid for perms.")
  if (
    all &&
    positionals[0] !== "perms" &&
    positionals[0] !== "aot" &&
    !(positionals[0] === "dev" && positionals[1] === "down")
  )
    return createResultError(op, "Option --all is only valid for perms or dev down.")
  if (
    devDirectory !== undefined &&
    !(positionals[0] === "dev" && (positionals[1] === "up" || positionals[1] === "down"))
  )
    return createResultError(op, "Option --dir is only valid for dev up or dev down.")

  const pairValues: Array<[string, string, keyof ProjectRegistryCliCaddyOptions]> = [
    ["--docs", "--no-docs", "docs"],
    ["--browse", "--no-browse", "browse"],
    ["--disabled", "--enabled", "disabled"],
    ["--spa", "--no-spa", "spa"],
  ]
  const caddy: ProjectRegistryCliCaddyOptions = {}
  if (port !== undefined) caddy.port = port
  if (domains.length > 0) caddy.domains = domains
  if (path !== undefined) caddy.path = path
  if (docsPath !== undefined) caddy.docsPath = docsPath
  if (kind !== undefined) caddy.kind = kind
  if (redirectTo !== undefined) caddy.redirectTo = redirectTo
  if (access !== undefined) caddy.access = access
  if (networkVisibility !== undefined) caddy.networkVisibility = networkVisibility
  if (flushInterval !== undefined) caddy.flushInterval = flushInterval
  if (headerUpEntries.length > 0) {
    caddy.headerUp = {}
    for (const entry of headerUpEntries) {
      const separator = entry.indexOf("=")
      caddy.headerUp[entry.slice(0, separator)] = entry.slice(separator + 1)
    }
  }
  if (hasOidcPaths && clearOidcPaths) {
    return createResultError(op, "Options --oidc-path and --clear-oidc-paths cannot be combined.")
  }
  if (hasOidcPaths) caddy.oidcPaths = [...oidcPaths]
  if (clearOidcPaths) caddy.oidcPaths = []
  for (const [enabled, disabled, key] of pairValues) {
    if (booleans.has(enabled) && booleans.has(disabled)) {
      return createResultError(op, `Options ${enabled} and ${disabled} cannot be combined.`)
    }
    const value = booleans.has(enabled) ? true : booleans.has(disabled) ? false : undefined
    if (value === undefined) continue
    if (key === "docs") caddy.docs = value
    if (key === "browse") caddy.browse = value
    if (key === "disabled") caddy.disabled = value
    if (key === "spa") caddy.spa = value
  }

  const [subject, action, value, ...extra] = positionals
  const hasCaddyOptions = Object.keys(caddy).length > 0
  const hasOnlyPortOption = port !== undefined && Object.keys(caddy).length === 1
  const hasLabelOptions = hasLabels || removeLabels.length > 0 || clearLabels
  const hasFilterOptions = section !== undefined || hasListMetadata
  const clearDevCommand = booleans.has("--clear-dev-command")
  const hasDevCommandOptions = devCommand !== undefined || clearDevCommand
  const removeService = booleans.has("--remove-service")
  const clearServiceCommand = booleans.has("--clear-service-command")
  const clearServiceEnvFile = booleans.has("--clear-service-env-file")
  const clearServiceContainer = booleans.has("--clear-service-container")
  const clearSchedule = booleans.has("--clear-service-schedule")
  const autostart = booleans.has("--autostart") ? true : booleans.has("--no-autostart") ? false : undefined
  const hasManagedOptions =
    removeService ||
    serviceCommand !== undefined ||
    clearServiceCommand ||
    serviceEnvFile !== undefined ||
    clearServiceEnvFile ||
    serviceContainer !== undefined ||
    clearServiceContainer ||
    clearSchedule ||
    scheduleCalendar !== undefined ||
    scheduleRandomDelay !== undefined ||
    autostart !== undefined
  const follow = booleans.has("--follow") || booleans.has("-f")
  const hasNonServiceMutationOptions =
    hasCaddyOptions ||
    hasDevCommandOptions ||
    hasManagedOptions ||
    follow ||
    devRoot !== undefined ||
    flagName !== undefined ||
    ownership !== undefined ||
    noDns ||
    hasLabelOptions ||
    hasFilterOptions ||
    tokenStdin ||
    stateFile !== undefined ||
    stateDir !== undefined
  const hasMutationOptions = hasNonServiceMutationOptions || service !== undefined
  const hasAccessLogOptions = owner !== undefined || before !== undefined
  const hasStateOptions = stateFile !== undefined || stateDir !== undefined
  const hasHttp = booleans.has("--http")

  if (force && subject !== "regenerate" && subject !== "aot")
    return createResultError(op, "Option --force is only valid with regenerate.")
  if (fix && !(subject === "zone" && action === "audit"))
    return createResultError(op, "Option --fix is only valid with zone audit.")
  if (subject === "zitadel") {
    const projectId = extra[0]
    if (
      action !== "project-owner" ||
      value !== "claim" ||
      projectId === undefined ||
      !/^[0-9]+$/.test(projectId) ||
      extra.length !== 1 ||
      hasMutationOptions ||
      hasAccessLogOptions ||
      hasHttp ||
      hasStateOptions ||
      limit !== undefined ||
      ttlMs !== undefined ||
      pagesProject !== undefined ||
      pagesPurpose !== undefined
    )
      return createResultError(op, "Usage: zitadel project-owner claim <zitadelProjectId>.")
    return createResult({ command: { kind: "zitadel-project-owner-claim", projectId }, json, socket })
  }
  const pagesDomainCommand = subject === "project" && action === "pages-domain"
  if ((pagesProject !== undefined || pagesPurpose !== undefined) && !(pagesDomainCommand && value === "add"))
    return createResultError(op, "Options --pages-project and --purpose are only valid for project pages-domain add.")
  if (pagesDomainCommand) {
    const usage =
      "Usage: project pages-domain list <name> | add <name> <hostname> --pages-project <project> [--purpose primary|www-redirect] | remove <name> <hostname> | adopt <name> <hostname> [--owner <owner>]."
    const [name, hostnameInput, ...rest] = extra
    const needsHostname = value === "add" || value === "remove" || value === "adopt"
    if (
      (value !== "list" && !needsHostname) ||
      name === undefined ||
      rest.length !== 0 ||
      (value === "list") !== (hostnameInput === undefined) ||
      limit !== undefined ||
      hasMutationOptions ||
      before !== undefined ||
      hasStateOptions ||
      ttlMs !== undefined ||
      hasHttp
    )
      return createResultError(op, usage)
    if (!projectNamePattern.test(name)) return projectNameError(op)
    const ownerField = owner === undefined ? {} : { owner }
    if (value === "list") {
      return createResult({ command: { kind: "project-pages-domain-list", name, ...ownerField }, json, socket })
    }
    const hostname = projectDomainNormalize(hostnameInput ?? "")
    if (!a.safeParse(projectPagesDomainHostnameSchema, hostname).success) {
      return createResultError(
        op,
        "Pages domain hostname must be a DNS name with at least two labels and must not be a .pages.dev hostname.",
      )
    }
    if (value === "add") {
      if (pagesProject === undefined) return createResultError(op, "Option --pages-project is required for add.")
      return createResult({
        command: {
          kind: "project-pages-domain-add",
          name,
          ...ownerField,
          hostname,
          pagesProject,
          purpose: pagesPurpose ?? "primary",
        },
        json,
        socket,
      })
    }
    return createResult({
      command: {
        kind: value === "remove" ? "project-pages-domain-remove" : "project-pages-domain-adopt",
        name,
        ...ownerField,
        hostname,
      },
      json,
      socket,
    })
  }
  if (subject === "zone") {
    if (
      action !== "audit" ||
      value === undefined ||
      !zonePattern.test(value.toLowerCase()) ||
      extra.length !== 0 ||
      limit !== undefined ||
      hasMutationOptions ||
      hasAccessLogOptions ||
      hasHttp
    )
      return createResultError(op, "Usage: zone audit <zone> [--fix] [--json].")
    return createResult({ command: { kind: "zone-audit", zone: value.toLowerCase(), fix }, json, socket })
  }
  if ((toOwner !== undefined || sourcePathRewrite !== undefined) && !(subject === "project" && action === "move"))
    return createResultError(op, "Move options require project move.")
  if (subject === "project" && action === "move") {
    if (
      value === undefined ||
      !projectNamePattern.test(value) ||
      extra.length !== 0 ||
      owner === undefined ||
      toOwner === undefined ||
      limit !== undefined ||
      hasMutationOptions ||
      before !== undefined ||
      hasHttp
    )
      return createResultError(
        op,
        "Usage: project move <name> --owner <from> --to-owner <to> [--source-path-rewrite <fromPrefix>=<toPrefix>].",
      )
    return createResult({
      command: {
        kind: "project-move",
        name: value,
        owner,
        toOwner,
        ...(sourcePathRewrite === undefined ? {} : { sourcePathRewrite }),
      },
      json,
      socket,
    })
  }

  if (
    subject === "version" &&
    action === undefined &&
    value === undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasFilterOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "backend-version" }, json, socket })
  }
  if (
    subject === "project" &&
    action === "list" &&
    value === undefined &&
    limit === undefined &&
    !hasCaddyOptions &&
    flagName === undefined &&
    service === undefined &&
    ownership === undefined &&
    !noDns &&
    removeLabels.length === 0 &&
    !clearLabels &&
    !tokenStdin &&
    before === undefined &&
    !hasStateOptions &&
    !hasHttp
  ) {
    return createResult({
      command: {
        kind: "project-list",
        ...(owner === undefined ? {} : { owner }),
        ...(section === undefined ? {} : { section }),
        ...(hasListMetadata ? { metadata: listMetadata } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "user" &&
    action === "default-domain" &&
    value === "get" &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "user-default-domain-get" }, json, socket })
  }
  if (
    subject === "user" &&
    action === "default-domain" &&
    value === "set" &&
    extra.length === 1 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    const domainR = projectDomainValidate(extra[0], op)
    if (!domainR.success) return domainR
    return createResult({ command: { kind: "user-default-domain-set", domain: domainR.data }, json, socket })
  }
  if (
    subject === "user" &&
    action === "default-domain" &&
    value === "unset" &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "user-default-domain-unset" }, json, socket })
  }
  if (
    subject === "user" &&
    action === "cloudflare-token" &&
    value === "set" &&
    extra.length === 0 &&
    tokenStdin &&
    limit === undefined &&
    !hasCaddyOptions &&
    flagName === undefined &&
    service === undefined &&
    !noDns &&
    !hasLabelOptions &&
    !hasAccessLogOptions &&
    !hasStateOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "user-cloudflare-token-set", tokenStdin: true }, json, socket })
  }
  if (
    subject === "project" &&
    action === "fix-acl" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({ command: { kind: "project-fix-acl", name: value }, json, socket })
  }
  if (
    subject === "project" &&
    action === "reload" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    before === undefined &&
    !hasMutationOptions &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({ command: { kind: "project-reload", name: value, owner }, json, socket })
  }
  if (
    subject === "perms" &&
    value === undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasCaddyOptions &&
    !hasDevCommandOptions &&
    !hasManagedOptions &&
    !follow &&
    devRoot === undefined &&
    flagName === undefined &&
    service === undefined &&
    ownership === undefined &&
    !noDns &&
    !hasLabelOptions &&
    !hasFilterOptions &&
    !tokenStdin &&
    !hasStateOptions &&
    !hasHttp &&
    owner === undefined &&
    toOwner === undefined &&
    sourcePathRewrite === undefined &&
    before === undefined &&
    ttlMs === undefined
  ) {
    if (all && action !== undefined)
      return createResultError(
        op,
        "Usage: project-registry perms [project] [--apply] or project-registry perms --all [--apply].",
      )
    if (action !== undefined && !projectNamePattern.test(action)) return projectNameError(op)
    return createResult({
      command: {
        kind: "perms",
        ...(action === undefined ? {} : { project: action }),
        ...(all ? { all: true } : {}),
        ...(apply ? { apply: true } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "project" &&
    action === "get" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    before === undefined &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: { kind: "project-get", ...(owner === undefined ? {} : { owner }), name: value },
      json,
      socket,
    })
  }
  if (
    subject === "project" &&
    action === "access-logs" &&
    value !== undefined &&
    extra.length === 0 &&
    !hasCaddyOptions &&
    flagName === undefined &&
    service === undefined &&
    !noDns &&
    !hasStateOptions &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    if (limit !== undefined && limit > maximumAccessLogLimit) {
      return createResultError(op, "Option --limit for access logs must not exceed 1000.")
    }
    return createResult({ command: { kind: "project-access-logs", name: value, owner, limit, before }, json, socket })
  }
  if (
    subject === "project" &&
    action === "route-check" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    port === undefined &&
    path === undefined &&
    !hasCaddyOptions &&
    flagName === undefined &&
    ownership === undefined &&
    !noDns &&
    !hasLabelOptions &&
    !hasFilterOptions &&
    !tokenStdin &&
    before === undefined &&
    !hasStateOptions &&
    !hasHttp &&
    !hasManagedOptions &&
    !hasDevCommandOptions
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: {
        kind: "route-check",
        name: value,
        ...(service === undefined ? {} : { service }),
        ...(owner === undefined ? {} : { owner }),
      },
      json,
      socket,
    })
  }
  if (subject === "aot") {
    if (action !== "rebuild" || extra.length > 0) {
      return createResultError(op, "Usage: project-registry aot rebuild [<project>] [--all] [--force].")
    }
    if ((value === undefined) === !all) {
      return createResultError(
        op,
        "Usage: project-registry aot rebuild [<project>] [--all] [--force] (pass a project or --all).",
      )
    }
    if (
      service !== undefined ||
      hasCaddyOptions ||
      hasDevCommandOptions ||
      hasManagedOptions ||
      devRoot !== undefined
    ) {
      return createResultError(op, "aot rebuild only accepts <project>, --all, --force, and --json.")
    }
    if (value !== undefined && !projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: {
        kind: "aot-rebuild",
        ...(value === undefined ? {} : { name: value }),
        ...(all ? { all: true } : {}),
        ...(force ? { force: true } : {}),
      },
      json,
      socket,
    })
  }
  if (subject === "port") {
    if (action !== "next" || value !== undefined || extra.length > 0 || hasMutationOptions || hasAccessLogOptions) {
      return createResultError(op, "Usage: project-registry port next")
    }
    return createResult({ command: { kind: "port-next" }, json, socket })
  }
  if (subject === "svc") {
    const verbs = ["status", "logs", "start", "stop", "restart", "enable", "disable"] as const
    const verb = verbs.find((candidate) => candidate === action)
    if (verb === undefined || value === undefined || extra.length > 0) {
      return createResultError(op, `Usage: project-registry svc ${verbs.join("|")} <project> [--service <id>].`)
    }
    const otherOptions =
      hasCaddyOptions ||
      hasDevCommandOptions ||
      hasManagedOptions ||
      devRoot !== undefined ||
      flagName !== undefined ||
      ownership !== undefined ||
      noDns ||
      hasLabelOptions ||
      hasFilterOptions ||
      tokenStdin ||
      hasStateOptions ||
      hasAccessLogOptions ||
      hasHttp ||
      ttlMs !== undefined
    if (otherOptions) return createResultError(op, "svc only accepts --service, and -n/-f for logs.")
    if (verb !== "logs" && (limit !== undefined || follow)) {
      return createResultError(op, "Options -n and -f are only valid for svc logs.")
    }
    if (verb === "logs" && limit !== undefined && limit > 10_000) {
      return createResultError(op, "Option -n must be at most 10000.")
    }
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: {
        kind: "svc",
        verb,
        name: value,
        ...(service === undefined ? {} : { service }),
        ...(verb === "logs" && limit !== undefined ? { lines: limit } : {}),
        ...(verb === "logs" && follow ? { follow: true } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "dev" &&
    action === "up" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasCaddyOptions &&
    !hasDevCommandOptions &&
    !hasManagedOptions &&
    !follow &&
    flagName === undefined &&
    ownership === undefined &&
    !noDns &&
    !hasLabelOptions &&
    !hasFilterOptions &&
    !tokenStdin &&
    !hasStateOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: {
        kind: "dev-up",
        name: value,
        ...(ttlMs === undefined ? {} : { ttlMs }),
        ...(service === undefined ? {} : { service }),
        ...(devRoot === undefined ? {} : { root: devRoot }),
        ...(devDirectory === undefined ? {} : { directory: devDirectory }),
      },
      json,
      socket,
    })
  }
  if (
    subject === "dev" &&
    action === "down" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    if (ttlMs !== undefined) return createResultError(op, "Option --ttl is only valid for dev up.")
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: {
        kind: "dev-down",
        name: value,
        ...(devDirectory === undefined ? {} : { directory: devDirectory }),
        ...(all ? { all: true } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "dev" &&
    action === "ls" &&
    value === undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    if (ttlMs !== undefined) return createResultError(op, "Option --ttl is only valid for dev up.")
    return createResult({ command: { kind: "dev-ls" }, json, socket })
  }
  if (
    subject === "project" &&
    action === "create" &&
    value === undefined &&
    limit === undefined &&
    before === undefined &&
    !hasStateOptions &&
    !hasHttp
  ) {
    if (ownership !== undefined && service === undefined) {
      return createResultError(op, "Option --ownership requires --service.")
    }
    if (removeLabels.length > 0 || clearLabels) {
      return createResultError(op, "Options --remove-label and --clear-labels are only valid for project edit.")
    }
    if (clearOidcPaths) {
      return createResultError(op, "Option --clear-oidc-paths is only valid for project edit.")
    }
    if (hasDevCommandOptions || devRoot !== undefined || hasManagedOptions || follow) {
      return createResultError(
        op,
        "Options --dev-command, --service-command, --service-env-file, --service-container, --autostart, and --root are not valid for project create; use project edit.",
      )
    }
    return createResult({
      command: {
        kind: "project-create",
        ...(owner === undefined ? {} : { owner }),
        name: flagName,
        ...(service === undefined ? {} : { service }),
        ...(ownership === undefined ? {} : { ownership }),
        ...(noDns ? { noDns: true } : {}),
        caddy,
        ...(hasLabels ? { labels } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "project" &&
    action === "edit" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    before === undefined &&
    !hasStateOptions &&
    !noDns &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    if (flagName !== undefined) return createResultError(op, "Option --name cannot edit an immutable project name.")
    if (ownership !== undefined && service === undefined) {
      return createResultError(op, "Option --ownership requires --service.")
    }
    if (devRoot !== undefined) return createResultError(op, "Option --root is only valid for dev up.")
    if (devCommand !== undefined && clearDevCommand) {
      return createResultError(op, "Options --dev-command and --clear-dev-command cannot be combined.")
    }
    if (hasDevCommandOptions && service === undefined) {
      return createResultError(op, "Options --dev-command and --clear-dev-command require --service.")
    }
    if (follow) return createResultError(op, "Option -f is only valid for svc logs.")
    if (serviceCommand !== undefined && clearServiceCommand) {
      return createResultError(op, "Options --service-command and --clear-service-command cannot be combined.")
    }
    if (serviceEnvFile !== undefined && clearServiceEnvFile) {
      return createResultError(op, "Options --service-env-file and --clear-service-env-file cannot be combined.")
    }
    if (serviceContainer !== undefined && clearServiceContainer) {
      return createResultError(op, "Options --service-container and --clear-service-container cannot be combined.")
    }
    if (clearSchedule && (scheduleCalendar !== undefined || scheduleRandomDelay !== undefined))
      return createResultError(op, "Schedule options cannot be combined with --clear-service-schedule.")
    if (booleans.has("--autostart") && booleans.has("--no-autostart")) {
      return createResultError(op, "Options --autostart and --no-autostart cannot be combined.")
    }
    if (
      removeService &&
      (serviceCommand !== undefined ||
        clearServiceCommand ||
        serviceEnvFile !== undefined ||
        clearServiceEnvFile ||
        serviceContainer !== undefined ||
        clearServiceContainer ||
        clearSchedule ||
        scheduleCalendar !== undefined ||
        scheduleRandomDelay !== undefined ||
        autostart !== undefined)
    ) {
      return createResultError(op, "Option --remove-service cannot be combined with managed service options.")
    }
    if (hasManagedOptions && service === undefined) {
      return createResultError(op, "Managed service options, including --remove-service, require --service.")
    }
    return createResult({
      command: {
        kind: "project-edit",
        ...(owner === undefined ? {} : { owner }),
        name: value,
        ...(service === undefined ? {} : { service }),
        ...(ownership === undefined ? {} : { ownership }),
        ...(devCommand === undefined ? {} : { devCommand }),
        ...(clearDevCommand ? { clearDevCommand: true } : {}),
        ...(hasManagedOptions
          ? {
              managed: {
                ...(removeService ? { remove: true } : {}),
                ...(serviceCommand === undefined ? {} : { command: serviceCommand }),
                ...(clearServiceCommand ? { clearCommand: true } : {}),
                ...(serviceEnvFile === undefined ? {} : { envFile: serviceEnvFile }),
                ...(clearServiceEnvFile ? { clearEnvFile: true } : {}),
                ...(serviceContainer === undefined ? {} : { container: serviceContainer }),
                ...(clearServiceContainer ? { clearContainer: true } : {}),
                ...(scheduleCalendar === undefined ? {} : { scheduleCalendar }),
                ...(scheduleRandomDelay === undefined ? {} : { scheduleRandomDelay }),
                ...(clearSchedule ? { clearSchedule: true } : {}),
                ...(autostart === undefined ? {} : { autostart }),
              },
            }
          : {}),
        caddy,
        ...(hasLabels ? { labels } : {}),
        ...(removeLabels.length > 0 ? { removeLabels } : {}),
        ...(clearLabels ? { clearLabels: true } : {}),
      },
      json,
      socket,
    })
  }
  if (
    subject === "delete" &&
    action === undefined &&
    value === undefined &&
    extra.length === 0 &&
    hasOnlyPortOption &&
    port !== undefined &&
    flagName === undefined &&
    limit === undefined &&
    !hasAccessLogOptions &&
    !hasStateOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "project-delete-by-port", port }, json, socket })
  }
  if (
    subject === "project" &&
    action === "delete" &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasNonServiceMutationOptions &&
    before === undefined &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return createResultError(op, "Project name is invalid.")
    if (service !== undefined) {
      return createResult({
        command: { kind: "project-service-delete", name: value, service, ...(owner === undefined ? {} : { owner }) },
        json,
        socket,
      })
    }
    return createResult({
      command: { kind: "project-delete", ...(owner === undefined ? {} : { owner }), name: value },
      json,
      socket,
    })
  }
  if (
    subject === "project" &&
    action === "history" &&
    value !== undefined &&
    extra.length === 0 &&
    !hasMutationOptions &&
    before === undefined &&
    !hasHttp
  ) {
    if (!projectNamePattern.test(value)) return projectNameError(op)
    return createResult({
      command: { kind: "project-history", ...(owner === undefined ? {} : { owner }), name: value, limit },
      json,
      socket,
    })
  }
  if (subject === "history" && action === undefined && !hasMutationOptions && !hasAccessLogOptions && !hasHttp) {
    return createResult({ command: { kind: "history", limit }, json, socket })
  }
  if (
    subject === "docs" &&
    action !== undefined &&
    value === undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    before === undefined
  ) {
    return createResult({
      command: { kind: "docs-local", path: action, http: hasHttp, ...(owner === undefined ? {} : { owner }) },
      json,
      socket,
    })
  }
  if (
    subject === "docs" &&
    action !== undefined &&
    value !== undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions
  ) {
    if (!projectNamePattern.test(action)) return projectNameError(op)
    return createResult({ command: { kind: "docs", name: action, path: value, http: hasHttp }, json, socket })
  }
  if (
    subject === "config" &&
    value === undefined &&
    extra.length === 0 &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "config", selector: action }, json, socket })
  }
  if (
    subject === "regenerate" &&
    action === undefined &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "regenerate", ...(force ? { force: true } : {}) }, json, socket })
  }
  if (
    subject === "status" &&
    action === undefined &&
    limit === undefined &&
    !hasMutationOptions &&
    !hasAccessLogOptions &&
    !hasHttp
  ) {
    return createResult({ command: { kind: "status" }, json, socket })
  }
  if (
    subject === "tailscale" &&
    action === "split-dns" &&
    value === "rollback" &&
    extra.length === 0 &&
    limit === undefined &&
    !hasCaddyOptions &&
    flagName === undefined &&
    service === undefined &&
    ownership === undefined &&
    !noDns &&
    !hasLabelOptions &&
    !hasFilterOptions &&
    !tokenStdin &&
    before === undefined &&
    !hasHttp
  ) {
    if (stateFile !== undefined && (owner !== undefined || stateDir !== undefined)) {
      return createResultError(op, "Options --state-file and --owner/--state-dir cannot be combined.")
    }
    if (stateFile === undefined && (owner === undefined || stateDir === undefined)) {
      return createResultError(
        op,
        "Option --state-file or both --owner and --state-dir are required for tailscale split-dns rollback.",
      )
    }
    return createResult({
      command: {
        kind: "tailscale-split-dns-rollback",
        ...(owner === undefined ? {} : { owner }),
        ...(stateFile === undefined ? {} : { stateFile }),
        ...(stateDir === undefined ? {} : { stateDir }),
      },
      json,
      socket,
    })
  }
  if (cloudflareTokenSetPositionalsMatch(positionals)) return createResultError(op, cloudflareTokenArgumentsError)
  return createResultError(op, `Unknown command or invalid syntax: ${positionals.join(" ")}.`)
}
