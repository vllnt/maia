import { Link, Muted } from "@vllnt/ui";

import { canonicalSourceLinks, siteRelease } from "@/lib/site-config";

const authorityLinks = [
  { href: canonicalSourceLinks.nodeReadme, title: "Node" },
  { href: canonicalSourceLinks.protocolReadme, title: "Protocol" },
  { href: canonicalSourceLinks.sdkReadme, title: "SDK" },
  { href: canonicalSourceLinks.cliReadme, title: "CLI" },
] as const;

const exploreLinks = [
  { href: "/docs", title: "Documentation" },
  { href: "/#status", title: "Release status" },
  { href: "/llms.txt", title: "llms.txt" },
  { href: "/sitemap.xml", title: "Sitemap" },
] as const;

export const SiteFooter = () => (
  <footer className="mt-24 border-t border-border bg-muted/30">
    <div className="mx-auto grid max-w-6xl gap-y-10 px-4 py-12 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr] md:gap-x-12 lg:px-8">
      <div className="flex max-w-md flex-col gap-y-3">
        <p className="font-display text-lg font-semibold">Maia OS</p>
        <Muted>{siteRelease.availability}</Muted>
        <p className="text-sm font-medium text-foreground">
          Open source. Local first. One node, one brain.
        </p>
      </div>
      <nav aria-label="Explore Maia OS">
        <p className="mb-3 text-sm font-semibold">Explore</p>
        <ul className="flex flex-col gap-y-2 text-sm">
          {exploreLinks.map((item) => (
            <li key={item.href}>
              <Link href={item.href} variant="muted">
                {item.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <nav aria-label="Canonical sources">
        <p className="mb-3 text-sm font-semibold">Canonical sources</p>
        <ul className="flex flex-col gap-y-2 text-sm">
          {authorityLinks.map((source) => (
            <li key={source.href}>
              <Link
                external
                href={source.href}
                showExternalIcon={false}
                variant="muted"
              >
                {source.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  </footer>
);
