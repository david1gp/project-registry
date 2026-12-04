export interface UnitRenameRunner {
  list(path: string): Promise<string[]>
  read(path: string): Promise<string | undefined>
  writeAtomic(path: string, value: string): Promise<void>
  remove(path: string): Promise<void>
  copyStamp(from: string, to: string): Promise<void>
  command(program: string, args: string[]): Promise<{ code: number; stdout: string }>
  now(): number
  sleep(ms: number): Promise<void>
  log(message: string): void
}
