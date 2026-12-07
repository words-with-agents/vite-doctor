import { createRule, h3Major, isH3HandlerFile, report } from "./shared.js";
import { isIpHeaderRead, isRequestSensitiveUse } from "./request-helpers.js";

export const preferGetRequestIp = createRule({
  meta: {
    id: "h3/request/prefer-get-request-ip",
    title: "Use request IP utilities instead of raw IP headers",
    description:
      "Flags a read of x-forwarded-for, x-real-ip, cf-connecting-ip, true-client-ip, or x-client-ip whose value is passed to a rate limiter or IP allow/deny call (names such as rateLimit, throttle, blockIp), directly, through a const, or through a local helper's return value.",
    why: "Any client can send these headers. A rate limiter keyed on the raw header lets a caller pick a new key per request, and x-forwarded-for can hold a comma-separated list rather than one address.",
    recommendedReplacement:
      "Read the address with getRequestIP(event). Behind a proxy, configure which proxies are trusted in the server (H3 v2: srvx's trustProxy option; H3 v1: your platform or reverse proxy) rather than trusting the header in the handler.",
    category: "request",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://h3.dev/utils/request#getrequestipevent",
    requires: { script: true },
    prefilter: { names: ["getHeader", "getRequestHeader", "headers"] },
  },
  create(ctx) {
    if (!isH3HandlerFile(ctx)) return;
    return {
      CallExpression(node) {
        if (!isIpHeaderRead(ctx, node)) return;
        if (!isRequestSensitiveUse(ctx, node)) return;
        report(
          ctx,
          node,
          "h3/request/prefer-get-request-ip",
          "warn",
          "request",
          "This request-sensitive code reads a forwarded client IP header directly.",
          (h3Major(ctx, node.callee) ?? 0) >= 2
            ? "Configure srvx's trustProxy option for the proxies in front of the server, then read the client address with getRequestIP(event) or event.req.ip."
            : "Use getRequestIP(event). It returns the socket address; pass { xForwardedFor: true } only when a proxy you control overwrites that header.",
        );
      },
    };
  },
});
