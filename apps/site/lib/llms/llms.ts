import { generateLlmsText } from "@vllnt/next-llms";

import { documentationPages } from "../catalog/index.ts";
import {
  siteDescription,
  siteName,
  siteOrigin,
  siteRelease,
  sourceRepositoryUrl,
} from "../site-config/index.ts";

const absoluteUrl = (path: string): string =>
  new URL(path, siteOrigin).toString();

const documentationLinks = documentationPages.map((page) => ({
  notes: page.summary,
  title: page.title,
  url: absoluteUrl(page.href),
}));

export const llmsText = generateLlmsText({
  details: [
    `Release status: ${siteRelease.label} (${siteRelease.phase}).`,
    siteRelease.availability,
    "This host is a marketing and public-documentation presentation. It is not a node, SDK, CLI, or product authority.",
    "Installed `maia help --json` is source-callable current evidence, not the AGENTS implemented label or product enablement.",
    "Status labels are implemented, source-implemented candidate, planned, unsupported, and deprecated.",
  ].join("\n\n"),
  sections: [
    {
      links: [
        {
          notes: "Pre-release product overview and architecture.",
          title: "Home",
          url: absoluteUrl("/"),
        },
        {
          notes: "Public documentation index.",
          title: "Documentation",
          url: absoluteUrl("/docs"),
        },
        ...documentationLinks,
      ],
      title: "Documentation",
    },
    {
      links: [
        {
          notes:
            "Private pre-release repository; public source access is not available yet.",
          title: "Source repository",
          url: sourceRepositoryUrl,
        },
      ],
      title: "Source",
    },
  ],
  summary: siteDescription,
  title: siteName,
});

export const llmsContentType = "text/plain; charset=utf-8";

export const createLlmsResponse = (): Response => {
  const headers = new Headers();
  headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  headers.set("Content-Type", llmsContentType);
  return new Response(llmsText, { headers });
};
