import { Link } from "@vllnt/ui";

import { documentationPages } from "@/lib/content-catalog";

type DocumentationNavProperties = {
  readonly currentHref?: string;
};

export const DocumentationNav = ({
  currentHref,
}: DocumentationNavProperties) => (
  <nav aria-label="Documentation" className="overflow-x-auto pb-1">
    <ul className="flex min-w-max items-center gap-x-1 rounded-lg border border-border bg-muted/30 p-1">
      <li>
        <Link
          aria-current={currentHref === "/docs" ? "page" : undefined}
          className="inline-flex min-h-10 items-center rounded-md px-3 text-sm aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
          href="/docs"
          variant="muted"
        >
          Index
        </Link>
      </li>
      {documentationPages.map((page) => (
        <li key={page.href}>
          <Link
            aria-current={currentHref === page.href ? "page" : undefined}
            className="inline-flex min-h-10 items-center rounded-md px-3 text-sm aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
            href={page.href}
            variant="muted"
          >
            {page.title}
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);
