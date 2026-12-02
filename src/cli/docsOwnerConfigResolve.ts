import { readFile, realpath } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import * as a from "valibot"
import { createResult, createResultError, type Result } from "#result"

const schema = a.object({
  docs: a.object({
    rules: a.array(
      a.object({
        paths: a.array(a.pipe(a.string(), a.minLength(1))),
        owner: a.pipe(a.string(), a.regex(/^[A-Za-z_][A-Za-z0-9_.-]*\$?$/)),
      }),
    ),
  }),
})

type Options = {
  environment: Readonly<Record<string, string | undefined>>
  cwd: string
  filePath?: string
  configPath?: string
  gitCommonDir?: (directory: string) => string | undefined
  gitFileRead?: (path: string) => Promise<string>
  read?: (path: string) => Promise<string>
  realpath?: (path: string) => Promise<string>
}

export async function docsOwnerConfigResolve(options: Options): Promise<Result<string | undefined>> {
  const op = "docsOwnerConfigResolve"
  const { environment, cwd } = options
  const configHome = environment.XDG_CONFIG_HOME || (environment.HOME ? join(environment.HOME, ".config") : undefined)
  const configPath = options.configPath ?? (configHome && join(configHome, "project-registry", "config.json"))
  if (!configPath) return createResult(undefined)
  let text: string
  try {
    text = await (options.read ?? ((path) => readFile(path, "utf8")))(configPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return createResult(undefined)
    return createResultError(op, `Cannot read config ${configPath}: ${String(error)}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return createResultError(op, `Invalid JSON in config ${configPath}.`)
  }
  const parsed = a.safeParse(schema, json)
  if (!parsed.success) return createResultError(op, `Invalid config ${configPath}: ${a.summarize(parsed.issues)}`)
  let physicalCwd = cwd
  try {
    physicalCwd = await (options.realpath ?? realpath)(cwd)
  } catch {
    // A missing or inaccessible real path does not prevent matching the given cwd.
  }
  const cwds = [resolve(cwd), resolve(physicalCwd)]
  // Shell PWD preserves a symlinked spelling that process.cwd() may discard.
  if (environment.PWD && isAbsolute(environment.PWD)) {
    try {
      const physicalPwd = await (options.realpath ?? realpath)(environment.PWD)
      if (resolve(physicalPwd) === resolve(physicalCwd)) cwds.push(resolve(environment.PWD))
    } catch {
      // Ignore stale or inaccessible PWD values.
    }
  }
  const match = (candidates: string[]): string | undefined => {
    let bestLength = -1
    let owner: string | undefined
    for (const rule of parsed.output.docs.rules) {
      for (const path of rule.paths) {
        if ((path === "~" || path.startsWith("~/")) && !environment.HOME) continue
        const expanded =
          path === "~" ? environment.HOME! : path.startsWith("~/") ? join(environment.HOME!, path.slice(2)) : path
        if (!isAbsolute(expanded)) continue
        const prefix = resolve(expanded)
        if (prefix.length <= bestLength) continue
        if (
          candidates.some(
            (candidate) => candidate === prefix || candidate.startsWith(prefix === sep ? sep : prefix + sep),
          )
        ) {
          bestLength = prefix.length
          owner = rule.owner
        }
      }
    }
    return owner
  }
  const fileDir = options.filePath ? dirname(resolve(cwd, options.filePath)) : undefined
  if (fileDir) {
    const candidates = [fileDir]
    try {
      candidates.push(resolve(await (options.realpath ?? realpath)(fileDir)))
    } catch {
      // Match the literal file directory when realpath is unavailable.
    }
    const owner = match(candidates)
    if (owner !== undefined) return createResult(owner)
  }
  const cwdOwner = match(cwds)
  if (cwdOwner !== undefined) return createResult(cwdOwner)
  const gitCommonDir =
    options.gitCommonDir ??
    ((directory: string) => {
      try {
        const result = Bun.spawnSync(
          ["git", "-C", directory, "rev-parse", "--path-format=absolute", "--git-common-dir"],
          { stdout: "pipe", stderr: "ignore" },
        )
        return result.exitCode === 0 ? result.stdout.toString().trim() : undefined
      } catch {
        return undefined
      }
    })
  for (const directory of [fileDir, cwd]) {
    if (!directory) continue
    let commonDir: string | undefined
    try {
      commonDir = gitCommonDir(directory)
    } catch {
      // A broken Git installation must not prevent owner resolution.
    }
    if (commonDir) {
      if (!isAbsolute(commonDir) || commonDir.split(sep).pop() !== ".git") continue
      const owner = match([dirname(resolve(commonDir))])
      if (owner !== undefined) return createResult(owner)
      continue
    }
    let current = resolve(directory)
    while (true) {
      try {
        const text = await (options.gitFileRead ?? ((path) => readFile(path, "utf8")))(join(current, ".git"))
        const gitdir = /^gitdir:\s*(.+?)\s*$/im.exec(text)?.[1]
        if (gitdir) {
          const gitPath = resolve(current, gitdir)
          const parts = gitPath.split(sep)
          const candidate = parts.at(-3) === ".git" && parts.at(-2) === "worktrees"
            ? dirname(dirname(dirname(gitPath)))
            : gitPath
          const owner = match([candidate])
          if (owner !== undefined) return createResult(owner)
        }
        break
      } catch {
        // Missing, inaccessible, or directory-valued .git entries are ignored.
      }
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return createResult(undefined)
}
