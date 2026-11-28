export type StubRecord = {
  readonly id: string
  readonly label: string
  readonly replaceWith: string
}

export const STUBBED: unique symbol = Symbol("loftbox.stubbed")

export type Stubbed<T extends object> = T & { readonly [STUBBED]: StubRecord }

const registry = new Map<string, StubRecord>()

export function stubbed<T extends object>(record: StubRecord, implementation: T): Stubbed<T> {
  registry.set(record.id, record)
  return Object.assign(implementation, { [STUBBED]: record })
}

export function isStubbed<T extends object>(value: T): value is Stubbed<T> {
  return STUBBED in value
}

export function stubRegistry(): readonly StubRecord[] {
  return [...registry.values()]
}

export function stubsOf(target: object): readonly StubRecord[] {
  const out: StubRecord[] = []
  for (const value of Object.values(target)) {
    if (typeof value === "object" && value !== null && isStubbed(value)) {
      out.push(value[STUBBED])
    }
  }
  return out
}
