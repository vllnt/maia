import { Button, H1, Lead, Link } from "@vllnt/ui";

import { siteRelease, siteTagline } from "@/lib/site-config";

import { GitHubRepositoryLink } from "./github-repository-link";

export const HomeHero = () => (
  <section aria-labelledby="home-title" className="home-hero">
    <div className="home-hero__content">
      <H1 className="font-display" id="home-title">
        Maia OS
      </H1>
      <Lead className="home-hero__lead">{siteTagline}</Lead>
      <p className="home-hero__summary">
        The node owns durable state, policy, event order, and receipts. Clients
        stay replaceable by using the same versioned protocol through
        @maiaos/sdk.
      </p>
      <div className="home-hero__actions">
        <Button asChild size="lg">
          <Link href={siteRelease.primaryAction.href}>
            {siteRelease.primaryAction.label}
          </Link>
        </Button>
        <GitHubRepositoryLink />
      </div>
      <aside aria-label="Release status" className="release-note">
        <strong>{siteRelease.label}.</strong> {siteRelease.availability}
      </aside>
    </div>
  </section>
);
