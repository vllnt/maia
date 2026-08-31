import { join } from "node:path";

import createMdx from "@next/mdx";
import type { NextConfig } from "next";

import { securityHeaders } from "./lib/security-headers";

const nextConfig: NextConfig = {
  compress: true,
  experimental: {
    inlineCss: true,
    optimizePackageImports: ["@vllnt/ui"],
  },
  generateEtags: true,
  headers() {
    return [
      {
        headers: [...securityHeaders],
        source: "/:path*",
      },
    ];
  },
  images: {
    unoptimized: true,
  },
  output: "standalone",
  outputFileTracingRoot: join(import.meta.dirname, "../.."),
  pageExtensions: ["md", "mdx", "ts", "tsx"],
  poweredByHeader: false,
  transpilePackages: ["@vllnt/ui"],
};

const withMdx = createMdx({
  options: {
    rehypePlugins: [],
    remarkPlugins: [],
  },
});

export default withMdx(nextConfig);
