/**
 * Filesystem seam for unit files and the audit log. Tests inject an in-memory
 * fake; production writes atomically (temp file + rename).
 */
export type ManagedServiceFilesystem = {
  list(directory: string): Promise<string[]>
  /** Undefined when the file does not exist. */
  read(path: string): Promise<string | undefined>
  readPrefix(path: string, bytes: number): Promise<string | undefined>
  writeAtomic(path: string, content: string): Promise<void>
  normalizeUnitMode(path: string): Promise<void>
  /** Copy an existing timer stamp, preserving its timestamps; missing stamps are normal. */
  copyStamp?(source: string, destination: string): Promise<void>
  remove(path: string): Promise<void>
  append(path: string, content: string): Promise<void>
}
