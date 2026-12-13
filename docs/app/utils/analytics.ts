import { DOCTOR_DOCS_URL } from "../../../src/core/docs-url.js";
import type { AnalyticsEvent } from "../../shared/analytics";

// Only the live site reports, so local dev and preview deployments stay out of the numbers.
// Page views come from the Web Analytics beacon Cloudflare injects.
export const analyticsHost = new URL(DOCTOR_DOCS_URL).hostname;

export function trackEvent(name: AnalyticsEvent, label: string) {
  if (location.hostname !== analyticsHost) return;
  navigator.sendBeacon("/api/event", JSON.stringify({ name, label, path: location.pathname }));
}
