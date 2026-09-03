import { Button, H2, Link, P } from "@vllnt/ui";

import { siteRelease, sourceRepositoryUrl } from "@/lib/site-config";

export const HomeFinalCta = () => (
  <section aria-labelledby="next-title" className="home-final-cta">
    <div className="flex max-w-2xl flex-col gap-y-4">
      <p className="section-kicker">Follow the work</p>
      <H2 id="next-title">See how Maia OS is taking shape</H2>
      <P className="text-muted-foreground">
        The architecture, constraints, and current implementation evidence are
        open now. Product availability is still {siteRelease.phase}.
      </P>
    </div>
    <div className="flex flex-col gap-y-3 sm:flex-row sm:gap-x-3 lg:justify-end">
      <Button asChild className="min-h-11" size="lg">
        <Link href="/docs">Browse documentation</Link>
      </Button>
      <Button asChild className="min-h-11" size="lg" variant="outline">
        <a href={sourceRepositoryUrl} rel="noreferrer noopener" target="_blank">
          Open GitHub repository
        </a>
      </Button>
    </div>
  </section>
);
