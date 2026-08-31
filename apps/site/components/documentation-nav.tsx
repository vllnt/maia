import { Link } from "@vllnt/ui";

import { documentationPages } from "@/lib/content-catalog";

type DocumentationNavProperties = {
  readonly currentHref?: string;
};

export const DocumentationNav = ({
  currentHref,
}: DocumentationNavProperties) => (
  <nav aria-label="Documentation">
    <ul className="flex flex-wrap gap-x-4 gap-y-2">
      <li>
        <Link
          aria-current={currentHref === "/docs" ? "page" : undefined}
          href="/docs"
        >
          Index
        </Link>
      </li>
      {documentationPages.map((page) => (
        <li key={page.href}>
          <Link
            aria-current={currentHref === page.href ? "page" : undefined}
            href={page.href}
          >
            {page.title}
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);
