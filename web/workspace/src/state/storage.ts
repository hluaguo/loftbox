export function workspaceStorageKey(base: string, tenant: string): string {
  return `${base}:${encodeURIComponent(tenant)}`
}

export function readWorkspaceStorage(tenant: string | null, base: string): string | null {
  if (!tenant || typeof localStorage === "undefined") return null
  try {
    return localStorage.getItem(workspaceStorageKey(base, tenant))
  } catch {
    return null
  }
}

export function writeWorkspaceStorage(tenant: string | null, base: string, value: string | null): void {
  if (!tenant || typeof localStorage === "undefined") return
  try {
    const key = workspaceStorageKey(base, tenant)
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    return
  }
}
