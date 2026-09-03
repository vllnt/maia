import { Button, Link } from "@vllnt/ui";

import { siteRelease, sourceRepositoryUrl } from "@/lib/site-config";

const overviewLinks = [
  { href: "/#principles", label: "Principles" },
  { href: "/#architecture", label: "Architecture" },
  { href: "/#status", label: "Status" },
] as const;

export const SiteHeader = () => (
  <header className="site-header">
    <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-x-4 px-4 sm:px-6 lg:px-8">
      <div className="flex items-center gap-x-3">
        <Link
          className="site-brand"
          href="/"
          title="Maia OS home"
          variant="default"
        >
          <span aria-hidden="true" className="site-brand__mark">
            M
          </span>
          <span>Maia OS</span>
        </Link>
        <span className="hidden rounded-full border border-border bg-muted px-2 py-1 text-xs font-medium text-foreground sm:inline-flex">
          {siteRelease.label}
        </span>
      </div>
      <nav aria-label="Primary">
        <ul className="flex items-center gap-x-1 sm:gap-x-2">
          {overviewLinks.map((item) => (
            <li className="hidden lg:block" key={item.href}>
              <Link className="site-nav-link" href={item.href} variant="muted">
                {item.label}
              </Link>
            </li>
          ))}
          <li>
            <Link className="site-nav-link" href="/docs" variant="muted">
              Docs
            </Link>
          </li>
          <li>
            <Button asChild size="sm" variant="outline">
              <a
                href={sourceRepositoryUrl}
                rel="noreferrer noopener"
                target="_blank"
              >
                Source
              </a>
            </Button>
          </li>
        </ul>
      </nav>
    </div>
  </header>
);
