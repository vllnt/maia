import type { MetadataRoute } from "next";

import { publicPages } from "@/lib/page-catalog";
import { siteOrigin } from "@/lib/site-config";

const priorityForPage = (href: string): number => {
  if (href === "/") {
    return 1;
  }
  return href === "/docs" ? 0.8 : 0.7;
};

export default function sitemap(): MetadataRoute.Sitemap {
  return publicPages.map((page) => ({
    changeFrequency: page.href === "/" ? "weekly" : "monthly",
    priority: priorityForPage(page.href),
    url: new URL(page.href, siteOrigin).toString(),
  }));
}
