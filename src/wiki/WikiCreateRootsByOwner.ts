/**
 * Per-owner roots a project's `sourcePath` must live under before the wiki may
 * create a NEW note for it. Owners without an entry are unrestricted.
 */
export type WikiCreateRootsByOwner = Readonly<Record<string, readonly string[]>>
