export const referrerPolicy = "strict-origin-when-cross-origin";

export type SecurityHeader = {
  readonly key: string;
  readonly value: string;
};

// Next App Router still emits inline Flight boot scripts and JSON-LD.
// This is a documented Next tradeoff, not a nonce or hash CSP.
const contentSecurityPolicyDirectives = [
  "base-uri 'self'",
  "connect-src 'self'",
  "default-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
] as const;

const contentSecurityPolicy = contentSecurityPolicyDirectives.join("; ");
const developmentContentSecurityPolicy = contentSecurityPolicyDirectives
  .map((directive) =>
    directive.startsWith("script-src")
      ? `${directive} 'unsafe-eval'`
      : directive,
  )
  .join("; ");

export const securityHeaders: readonly SecurityHeader[] = [
  {
    key: "Content-Security-Policy",
    value: contentSecurityPolicy,
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), geolocation=(), interest-cohort=(), microphone=()",
  },
  {
    key: "Referrer-Policy",
    value: referrerPolicy,
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
];

// WebKit applies CSP transport upgrades to HTTP localhost, so the app leaves
// HTTPS enforcement to the deployment edge. React development also needs eval.
export const securityHeadersForEnvironment = (
  environment: string | undefined,
): readonly SecurityHeader[] => {
  if (environment === "production") {
    return securityHeaders;
  }
  return securityHeaders
    .filter((header) => header.key !== "Strict-Transport-Security")
    .map((header) =>
      header.key === "Content-Security-Policy"
        ? { ...header, value: developmentContentSecurityPolicy }
        : header,
    );
};

export const forbiddenRuntimePatterns = [
  "connect.facebook.net",
  "doubleclick.net",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "googletagmanager.com",
  "google-analytics.com",
  "plausible.io",
  "use.typekit.net",
] as const;
