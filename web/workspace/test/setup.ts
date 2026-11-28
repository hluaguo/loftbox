import { cleanup } from "@solidjs/testing-library"
import { afterEach, beforeEach } from "vitest"
import { initialTouchPoints, initialWidth, setMaxTouchPoints, setViewportWidth } from "./viewport.ts"

Reflect.set(globalThis, "__UI_SDK_STRICT__", true)

HTMLElement.prototype.showPopover = () => undefined
HTMLElement.prototype.hidePopover = () => undefined
Element.prototype.getAnimations = () => []
Element.prototype.scrollIntoView = () => undefined
Element.prototype.checkVisibility = () => true
Element.prototype.getClientRects = () => [] as unknown as DOMRectList
document.elementFromPoint = () => null
document.elementsFromPoint = () => []
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: "[popover] { display: block !important }",
  }),
)

beforeEach(() => {
  localStorage.clear()
  setViewportWidth(initialWidth)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  setViewportWidth(initialWidth)
  setMaxTouchPoints(initialTouchPoints)
})
