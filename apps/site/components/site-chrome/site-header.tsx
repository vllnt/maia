import { Link } from "@vllnt/ui";

import { GitHubRepositoryLink } from "./github-repository-link";

const overviewLinks = [
  { href: "/#principles", label: "Principles" },
  { href: "/#architecture", label: "Architecture" },
  { href: "/#status", label: "Status" },
] as const;

export const SiteHeader = () => (
  <header className="site-header">
    <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-x-4 px-4 sm:px-6 lg:px-8">
      <Link
        className="site-brand"
        href="/"
        title="Maia OS home"
        variant="default"
      >
        Maia OS
      </Link>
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
            <GitHubRepositoryLink />
          </li>
        </ul>
      </nav>
    </div>
  </header>
);
