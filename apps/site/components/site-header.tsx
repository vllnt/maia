import { Button, Link } from "@vllnt/ui";

import { sourceRepositoryUrl } from "@/lib/site-config";

export const SiteHeader = () => (
  <header className="border-b border-border">
    <div className="mx-auto flex max-w-5xl items-center justify-between gap-x-4 px-4 py-4">
      <Link className="font-semibold tracking-tight" href="/">
        Maia OS
      </Link>
      <nav aria-label="Primary">
        <ul className="flex items-center gap-x-3">
          <li>
            <Link href="/docs">Docs</Link>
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
