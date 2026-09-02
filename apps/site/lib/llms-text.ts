import { documentationPages } from "./content-catalog.ts";
import { siteDescription, siteName, siteOrigin } from "./site-config.ts";

const pageLines = documentationPages.map(
  (page) => `- [${page.title}](${siteOrigin}${page.href}): ${page.summary}`,
);

export const llmsText = [
  `# ${siteName}`,
  "",
  `> ${siteDescription}`,
  "",
  "This host is an isolated marketing and public-documentation presentation.",
  "It is not a node, SDK, CLI, or product authority.",
  "Installed `maia help --json` is the classified command index, not a usage dump.",
  "It is source-callable current evidence, not the AGENTS implemented label",
  "and not product enablement.",
  "",
  "## Pages",
  "",
  `- [Home](${siteOrigin}/): Product overview with explicit status labels.`,
  `- [Docs](${siteOrigin}/docs): Public documentation index.`,
  ...pageLines,
  `- [llms.txt](${siteOrigin}/llms.txt): This file.`,
  `- [robots.txt](${siteOrigin}/robots.txt): Crawler policy.`,
  `- [sitemap.xml](${siteOrigin}/sitemap.xml): Public route list.`,
  "",
  "## Status",
  "",
  "- Status labels are implemented, source-implemented candidate, planned,",
  "  unsupported, and deprecated.",
  "- Implemented means shipped through the documented public surface and",
  "  covered by release gates.",
  "- No current public surface on this site is implemented.",
  "- Agent Sessions, Skills, Routines, Swarm, external adapters, live observability,",
  "  approvals, resource admission, Skill bundle sync, Desktop/mobile parity,",
  "  and terminal/session candidates are not currently enabled product behavior.",
  "- Use component README files, apps/README.md CLI guide and roadmap, AGENTS.md, and the classified `maia help --json` index plus `maia help <family> --json` as authority.",
  "- Canonical owners: services/node/README.md, packages/protocol/README.md, packages/sdk/README.md, and apps/cli/README.md.",
  "",
].join("\n");

export const llmsContentType = "text/plain; charset=utf-8";

export const createLlmsResponse = (): Response => {
  const headers = new Headers();
  headers.set("Content-Type", llmsContentType);
  return new Response(llmsText, { headers });
};
