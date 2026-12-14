export type ProjectRegistryCliCaddyOptions = {
  port?: number
  domains?: string[]
  path?: string
  docsPath?: string
  kind?: "proxy" | "static" | "redirect"
  redirectTo?: string
  access?: "internal" | "external"
  networkVisibility?: "public" | "private"
  docs?: boolean
  browse?: boolean
  headerUp?: Record<string, string>
  disabled?: boolean
  spa?: boolean
  oidcPaths?: string[]
  flushInterval?: number
}
