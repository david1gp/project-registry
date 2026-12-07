export type SharedRootsPolicyEntry = {
  root: string
  group: string
  /**
   * Private roots grant nothing to other users: the hourly root reconciler
   * strips mode other-bits and forces other::--- default ACLs throughout
   * this root only. Group sharing is unchanged.
   */
  stripOther?: boolean
  /**
   * Projects below this root belong to registry owner `shared`: static roots
   * (and docs paths) of `shared` projects may be served from here, and ACL
   * repair for them uses this entry's group.
   */
  sharedOwner?: boolean
}

export const sharedRootsPolicy = [
  { root: "/projects", group: "projects", sharedOwner: true },
  // /servers is closed to non-members; see stripOther above.
  { root: "/servers", group: "servers", stripOther: true, sharedOwner: true },
  { root: "/opensource", group: "projects" },
  { root: "/adaptive", group: "projects", sharedOwner: true },
] as const satisfies readonly SharedRootsPolicyEntry[]
