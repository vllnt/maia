import type { MetadataRoute } from "next";

import { documentationPages } from "@/lib/content-catalog";
import { siteOrigin } from "@/lib/site-config";

const publicPaths = [
  "/",
  "/docs",
  ...documentationPages.map((page) => page.href),
];

export default function sitemap(): MetadataRoute.Sitemap {
  return publicPaths.map((path) => ({
    changeFrequency: "weekly",
    lastModified: new Date(),
    priority: path === "/" ? 1 : 0.7,
    url: `${siteOrigin}${path}`,
  }));
}
