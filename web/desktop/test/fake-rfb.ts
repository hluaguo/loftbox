import type { RemoteFrameBuffer, RfbFactory } from "../src/session.ts"

type Listener = (event: Event) => void

export class FakeRemoteFrameBuffer implements RemoteFrameBuffer {
  viewOnly = false
  closed = false
  private readonly listeners = new Map<string, Set<Listener>>()

  constructor(
    readonly target: HTMLElement,
    readonly url: string,
  ) {}

  addEventListener(type: "connect" | "disconnect", listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set<Listener>()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  disconnect(): void {
    this.closed = true
  }

  emit(type: "connect" | "disconnect"): void {
    for (const listener of this.listeners.get(type) ?? []) listener(new Event(type))
  }
}

export class FakeDesktops {
  readonly opened: FakeRemoteFrameBuffer[] = []

  readonly connect: RfbFactory = (target, url) => {
    const desktop = new FakeRemoteFrameBuffer(target, url)
    this.opened.push(desktop)
    return desktop
  }

  get urls(): string[] {
    return this.opened.map((desktop) => desktop.url)
  }

  latest(): FakeRemoteFrameBuffer {
    const desktop = this.opened.at(-1)
    if (desktop === undefined) throw new Error("the viewer opened no RFB socket")
    return desktop
  }
}
