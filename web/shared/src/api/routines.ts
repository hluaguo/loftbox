import { requestJson, type ApiOptions } from "./http.ts"

export type Cadence = "once" | "daily" | "weekly"
export type RoutineInput = { name: string; instruction: string; cadence: Cadence; zone: string; start: string; paused: boolean }
export type Routine = RoutineInput & { id: string; next?: string; lastHandled?: string; history?: { dueAt: string; handledAt: string }[] }
export interface RoutinesApi {
  list(): Promise<Routine[]>
  save(input: RoutineInput, id?: string): Promise<Routine[]>
  action(id: string, action: "pause" | "resume" | "handled"): Promise<Routine[]>
  remove(id: string): Promise<Routine[]>
}

export function createRoutinesApi(options?: ApiOptions): RoutinesApi {
  const send = (method: string, path: string, body?: unknown) => requestJson<Routine[]>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  }, options)
  return {
    list: () => send("GET", "/routines"),
    save: (input, id) => send(id ? "PUT" : "POST", id ? `/routines/${encodeURIComponent(id)}` : "/routines", input),
    action: (id, action) => send("PATCH", `/routines/${encodeURIComponent(id)}`, { action }),
    remove: (id) => send("DELETE", `/routines/${encodeURIComponent(id)}`),
  }
}
