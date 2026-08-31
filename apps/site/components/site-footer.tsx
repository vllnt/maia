import { Link, Muted } from "@vllnt/ui";

import { canonicalSourceLinks } from "@/lib/site-config";

const sourceLinks = [
  { href: canonicalSourceLinks.readme, title: "Repository README" },
  { href: canonicalSourceLinks.nodeReadme, title: "Node README" },
  { href: canonicalSourceLinks.protocolReadme, title: "Protocol README" },
  { href: canonicalSourceLinks.sdkReadme, title: "SDK README" },
  { href: canonicalSourceLinks.cliReadme, title: "CLI README" },
  { href: canonicalSourceLinks.cliGuide, title: "CLI guide" },
  { href: canonicalSourceLinks.cliRoadmap, title: "CLI roadmap" },
] as const;

export const SiteFooter = () => (
  <footer className="mt-16 border-t border-border">
    <div className="mx-auto flex max-w-5xl flex-col gap-y-3 px-4 py-8">
      <Muted>
        Public presentation only. This site is not a node, SDK, or CLI
        authority. Maia is not production-qualified. The site package remains a
        source-implemented candidate.
      </Muted>
      <nav aria-label="Canonical sources">
        <ul className="flex flex-wrap gap-x-4 gap-y-2">
          {sourceLinks.map((source) => (
            <li key={source.href}>
              <Link external href={source.href} showExternalIcon={false}>
                {source.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  </footer>
);
