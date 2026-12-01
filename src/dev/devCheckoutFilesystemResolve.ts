import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { lstat, open, realpath, stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

// Read only small regular files. O_NONBLOCK prevents a hostile FIFO from hanging
// the privileged daemon; the post-open stat also rejects devices and directories.
async function smallFile(path: string, limit = 4096): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit) throw new Error("invalid file")
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > limit) throw new Error("file too large")
    return buffer.subarray(0, bytesRead).toString("utf8").trim()
  } finally {
    await file.close()
  }
}

/** No git subprocess or repository configuration is used. Throws on invalid metadata. */
export async function devCheckoutFilesystemResolve(
  directory: string,
  uid: number,
  user: string,
  accessCheck?: (path: string, user: string, directory: boolean) => Promise<boolean>,
): Promise<{ top: string; common: string } | null> {
  const check =
    accessCheck ??
    (process.getuid?.() === 0
      ? async (path: string, username: string, isDirectory: boolean) =>
          new Promise<boolean>((resolveCheck) => {
            execFile(
              "/usr/sbin/runuser",
              ["-u", username, "--", "/usr/bin/test", "-r", path, ...(isDirectory ? ["-a", "-x", path] : [])],
              { env: { PATH: "/usr/bin:/bin" } },
              (error) => resolveCheck(error === null),
            )
          })
      : undefined)
  const groups = new Set<number>()
  if (uid !== 0) {
    const passwd = await smallFile("/etc/passwd", 1048576)
    const entry = passwd
      .split("\n")
      .map((line) => line.split(":"))
      .find((fields) => fields[0] === user && Number(fields[2]) === uid)
    if (entry?.[3] !== undefined) groups.add(Number(entry[3]))
    const group = await smallFile("/etc/group", 1048576)
    for (const fields of group.split("\n").map((line) => line.split(":"))) {
      if (fields[3]?.split(",").includes(user)) groups.add(Number(fields[2]))
    }
  }
  const topPath = await realpath(directory)
  // Conservative POSIX mode check: ACL-only grants are not assumed. Check all
  // ancestors for search permission and the requested directory for read.
  for (let path = topPath; ; path = dirname(path)) {
    const info = await stat(path)
    if (!info.isDirectory()) throw new Error("not a directory")
    if (check === undefined && uid !== 0) {
      const shift = info.uid === uid ? 6 : groups.has(info.gid) ? 3 : 0
      const bits = (info.mode >> shift) & 7
      if ((bits & 1) === 0 || (path === topPath && (bits & 4) === 0)) throw new Error("directory inaccessible")
    }
    if (dirname(path) === path) break
  }
  if (check !== undefined && !(await check(topPath, user, true))) throw new Error("directory inaccessible")
  for (let top = topPath; ; top = dirname(top)) {
    const git = join(top, ".git")
    let info: Awaited<ReturnType<typeof lstat>> | undefined
    try {
      info = await lstat(git)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (info !== undefined) {
      if (check !== undefined && (!(await check(top, user, true)) || !(await check(git, user, info.isDirectory()))))
        throw new Error("checkout inaccessible")
      if (check === undefined && uid !== 0) {
        const topInfo = await stat(top)
        const shift = topInfo.uid === uid ? 6 : groups.has(topInfo.gid) ? 3 : 0
        if (((topInfo.mode >> shift) & 5) !== 5) throw new Error("checkout inaccessible")
      }
      if (info.isDirectory()) return { top, common: await realpath(git) }
      if (!info.isFile()) throw new Error("invalid .git")
      const line = await smallFile(git)
      if (!line.startsWith("gitdir: ") || line.includes("\n")) throw new Error("invalid .git")
      const worktreeGit = await realpath(resolve(top, line.slice(8)))
      const backlink = await smallFile(join(worktreeGit, "gitdir"))
      if ((await realpath(resolve(worktreeGit, backlink))) !== (await realpath(git)))
        throw new Error("invalid git backlink")
      const common = await smallFile(join(worktreeGit, "commondir"))
      return { top, common: await realpath(resolve(worktreeGit, common)) }
    }
    if (dirname(top) === top) return null
  }
}
