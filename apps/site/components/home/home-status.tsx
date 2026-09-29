import { H2, Link, P } from "@vllnt/ui";

import { siteRelease } from "@/lib/site-config";

const releaseFacts = [
  { label: "Release", value: siteRelease.label },
  { label: "Repository", value: "Private during pre-release" },
  { label: "Product surfaces", value: "Planned" },
] as const;

const statusLinks = [
  { href: "/docs/getting-started", label: "Read pre-release setup notes" },
  { href: "/docs/cli", label: "Review CLI evidence" },
  { href: "/docs/surfaces", label: "Review planned surfaces" },
] as const;

export const HomeStatus = () => (
  <section
    aria-labelledby="status-title"
    className="home-section scroll-mt-24"
    id="status"
  >
    <div className="home-section__intro">
      <H2 id="status-title">Repository private. Production release pending.</H2>
      <P className="max-w-3xl text-muted-foreground">
        {siteRelease.availability} Repository access is not a release claim.
        Installed <code>maia help --json</code> remains the classified index for
        callable evidence.
      </P>
    </div>
    <dl className="release-facts">
      {releaseFacts.map((fact) => (
        <div className="release-fact" key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
    <nav aria-label="Release evidence">
      <ul className="editorial-links">
        {statusLinks.map((link) => (
          <li key={link.href}>
            <Link href={link.href}>{link.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  </section>
);
