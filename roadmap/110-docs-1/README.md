## DOCS-1: Public docs that match each release

Bar: the public Maia docs always match a release. Pages are authored as MDX in this repository's
`docs/`; the docs site imports them per release tag and shows the version on every page, so nothing
is hand-copied. Every canary carries a changelog entry, a GitHub release with the same version, the
docs and the reference assets. A bad page fails here, in PR CI, not on the site (D-242).

Layout and page contract (agreed with the docs site, 19 November):

- `docs/index.mdx`, `docs/nav.json` (ordered sections: `[{ id, title, pages: [slug, ...] }]`),
  `docs/<section>/<slug>.mdx` and `docs/assets/` for images referenced relatively;
  `CHANGELOG.md` at the repository root.
- Frontmatter: `title` (required), `description` (required, at most 160 characters), `section`,
  `order` (a fallback; `nav.json` sets the order), `since` (a release tag), `draft` (`true` keeps
  the page unpublished). A slug comes from the file path.
- Plain MDX only until the site ships its component allow-list: no imports or exports, no raw HTML,
  no scripts, links between pages relative only, no internal infrastructure names, no competitor or
  third-party product names. The allow-list will admit only `Callout`, `Tabs`, `CodeGroup`,
  `Steps`, and `CliCommand id=...` and `ConfigKey path=...`, which render from `cli-help.json`
  and `config-schema.json`; a page never restates options.
- Generated reference pages (`docs/reference/cli.md`, `docs/reference/config.md`) are plain
  Markdown with `title`, `description` and `order` (CLI-1g, CFG-1g).

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 100% of pages pass the docs contract check; a changelog entry and a
matching release for every canary from the first changelog heading on, compared by the release job; the docs build is byte-identical when built twice from a tag.

