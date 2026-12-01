import { execFile } from "node:child_process"

/** Run an access probe without a shell, failing closed on errors or timeout. */
export function devAccessProcessRun(command: string, args: string[], timeoutMs = 5_000): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(command, args, { env: { PATH: "/usr/bin:/bin" }, timeout: timeoutMs }, (error) =>
      resolve(error === null),
    )
  })
}
