type ViewportHost = Window & { readonly happyDOM: { setViewport: (viewport: { readonly width?: number }) => void } }

export const initialWidth = window.innerWidth

export function setViewportWidth(width: number): void {
  const host = window as unknown as ViewportHost
  host.happyDOM.setViewport({ width })
}

type TouchHost = Window & { readonly happyDOM: { readonly settings: { readonly navigator: { maxTouchPoints: number } } } }

export const initialTouchPoints = 0

export function setMaxTouchPoints(points: number): void {
  const host = window as unknown as TouchHost
  host.happyDOM.settings.navigator.maxTouchPoints = points
}
