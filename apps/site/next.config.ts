import { join } from "node:path";
import process from "node:process";

import createMdx from "@next/mdx";
import type { NextConfig } from "next";

import { securityHeadersForEnvironment } from "./lib/runtime-policy/index.ts";

const responseHeaders = securityHeadersForEnvironment(process.env.NODE_ENV);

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
        headers: [...responseHeaders],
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
