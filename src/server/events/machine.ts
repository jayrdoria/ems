/**
 * Opens are directional and clicks are bot-filtered (D-10). Machine/bot events are still
 * stored, just flagged, so the dashboard can show both numbers.
 */

/** Security scanners, link checkers and generic HTTP clients. */
const SCANNER_UA =
  /bot|crawler|spider|scanner|preview|headless|python-requests|curl\/|wget|go-http-client|okhttp|java\/|libwww|barracuda|mimecast|proofpoint|safelinks|trendmicro|symantec|forcepoint|sophos|cisco|fireeye|zscaler|microsoft office|ms-office|outlook-ios-linkpreview/i;

/** Apple Mail Privacy Protection fetches every image from Apple's network, without a real UA. */
const APPLE_NETWORK = /^17\./;

export interface RequestInfo {
  ip: string;
  userAgent: string | null;
  method: string;
}

export function isMachineOpen(req: RequestInfo, secondsSinceInjection: number | null): boolean {
  const ua = req.userAgent?.trim() ?? "";
  if (!ua || SCANNER_UA.test(ua)) return true;
  if (APPLE_NETWORK.test(req.ip) || ua === "Mozilla/5.0") return true; // Apple MPP
  // Opened within seconds of sending: a gateway scanning the message, not a person.
  return secondsSinceInjection !== null && secondsSinceInjection < 5;
}

/**
 * `recentClicksOnMessage` = clicks on other links of the same message in the last few seconds
 * (link checkers follow every link at once).
 */
export function isBotClick(
  req: RequestInfo,
  secondsSinceInjection: number | null,
  recentClicksOnMessage: number,
): boolean {
  if (req.method === "HEAD") return true;
  const ua = req.userAgent?.trim() ?? "";
  if (!ua || SCANNER_UA.test(ua)) return true;
  if (secondsSinceInjection !== null && secondsSinceInjection < 10) return true;
  return recentClicksOnMessage >= 2;
}
