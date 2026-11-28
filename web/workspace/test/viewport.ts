type ViewportHost = Window & { readonly happyDOM: { setViewport: (viewport: { readonly width?: number }) => void } }

export const initialWidth = window.innerWidth

export function setViewportWidth(width: number): void {
  const host = window as unknown as ViewportHost
  host.happyDOM.setViewport({ width })
}
