import RFB from "@novnc/novnc"
import type { RfbFactory } from "./session.ts"

export const viewerRfb: RfbFactory = (target, url) => {
  const rfb = new RFB(target, url, { wsProtocols: ["binary"] })
  rfb.scaleViewport = true
  return rfb
}
