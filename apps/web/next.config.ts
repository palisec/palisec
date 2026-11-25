import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Pages are statically prerendered, so per-request nonces are not available.
// Inline scripts are limited to Next's own hydration payload; no third-party origins.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${isDev ? " ws:" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Build-time feature flags (lib/features.ts): constant in every bundle, so code behind an off flag is dropped.
  env: { FEATURE_RECOVERY_PROVIDER: process.env.FEATURE_RECOVERY_PROVIDER === "true" ? "true" : "false" },
  partialPrefetching: true,
  transpilePackages: ["@palisec/policy-schema", "@palisec/policy-engine", "policy-enforced-accounts"],
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    // The overview lived at /overview briefly; keep old links working.
    return [
      { source: "/overview", destination: "/", permanent: true },
      // /product became /infrastructure in 2.0; old links keep working.
      { source: "/product", destination: "/accounts", permanent: true },
      // The new site: /integrations became /ecosystem and /infrastructure became /accounts.
      { source: "/integrations", destination: "/ecosystem", permanent: true },
      { source: "/infrastructure", destination: "/accounts", permanent: true },
      // The SDK guides live under /docs/sdk/{typescript,python}; the bare path goes to the SDK list.
      { source: "/docs/sdk", destination: "/docs#connect", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Previews (any non-production Vercel deployment) are never indexed.
          ...(process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production" ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] : []),
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default nextConfig;
