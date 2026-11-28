declare module "@novnc/novnc" {
  export type RfbOptions = {
    readonly wsProtocols?: readonly string[]
    readonly shared?: boolean
  }

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: RfbOptions)
    viewOnly: boolean
    scaleViewport: boolean
    clipViewport: boolean
    resizeSession: boolean
    focusOnClick: boolean
    disconnect(): void
    focus(): void
  }
}
