import { Badge, Button, H1, Lead, Link } from "@vllnt/ui";

import {
  siteRelease,
  siteTagline,
  sourceRepositoryUrl,
} from "@/lib/site-config";

import { HomeSystemMap } from "./home-system-map";

export const HomeHero = () => (
  <section
    aria-labelledby="home-title"
    className="home-hero grid items-center gap-y-12 py-8 lg:grid-cols-[1.05fr_0.95fr] lg:gap-x-16 lg:py-16"
  >
    <div className="flex flex-col items-start gap-y-6">
      <Badge className="gap-x-2 px-3 py-1" variant="secondary">
        <span aria-hidden="true" className="release-dot" />
        {siteRelease.label}
      </Badge>
      <div className="flex flex-col gap-y-4">
        <p className="section-kicker">Open-source personal AI OS</p>
        <H1
          className="max-w-2xl font-display text-5xl font-semibold tracking-tight sm:text-6xl"
          id="home-title"
        >
          Maia OS
        </H1>
        <Lead className="max-w-2xl text-2xl leading-snug text-foreground sm:text-3xl">
          {siteTagline}
        </Lead>
      </div>
      <p className="max-w-2xl text-lg leading-relaxed text-muted-foreground">
        A local-first control plane for durable AI work. Maia OS is being built
        around one authoritative node, a versioned protocol, and replaceable
        clients you can inspect.
      </p>
      <div className="flex w-full flex-col gap-y-3 sm:w-auto sm:flex-row sm:gap-x-3">
        <Button asChild className="min-h-11" size="lg">
          <Link href={siteRelease.primaryAction.href}>
            {siteRelease.primaryAction.label}
          </Link>
        </Button>
        <Button asChild className="min-h-11" size="lg" variant="outline">
          <a
            href={sourceRepositoryUrl}
            rel="noreferrer noopener"
            target="_blank"
          >
            {siteRelease.secondaryAction.label}
          </a>
        </Button>
      </div>
      <aside aria-label="Release status" className="release-note">
        <span className="font-medium text-foreground">Pre-release.</span>{" "}
        {siteRelease.availability}
      </aside>
    </div>
    <HomeSystemMap />
  </section>
);
