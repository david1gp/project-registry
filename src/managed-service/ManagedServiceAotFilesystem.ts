/**
 * Read seam for AOT preparation: `.env.preview`, `<program>.bun-revision`
 * and mtimes. Missing paths are `undefined`, never an error. Tests inject a fake.
 */
export type ManagedServiceAotFilesystem = {
  readFile(path: string): Promise<string | undefined>
  mtimeMs(path: string): Promise<number | undefined>
}
