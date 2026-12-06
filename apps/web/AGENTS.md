<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## One UI for every client

`apps/web` is the one Maia UI. The browser, Desktop and mobile apps are
shells that host it over the same SDK, protocol and Node contract, with the
same flows and screens (owner, 27 Nov; D-381; Desktop loads its static
export, D-378). Host chrome and native capabilities may differ (window, menu,
notifications, safe areas); pages, layout and interaction models do not.

- A host adapts only through the host seam (`src/host/`, `src/connection/`):
  transport, session and capabilities. Screens read a capability and show a
  "not offered" state when it is absent (`NotOffered` in
  `src/preview-shell/frame-pages`, which lands with the screens); they never
  branch on which host runs them.
- States that only a shell has (the Node starting, a declined native sheet, a
  permission the OS refused) are drawn here, by the shared UI, when a shell
  asks; a shell adds no screen of its own.
- Every layout holds phone widths with safe areas and touch targets, since
  the mobile shell hosts the same export.
- No desktop-only or mobile-only screen tree, here or in `apps/client`;
  `apps/client` is the iOS shell and holds no UI file (3 Dec).
- Routes stay exportable (`build:export`), so every host can load the same
  bundle.
- `scripts/one-ui.test.ts` enforces this: host-named screen folders, host
  checks outside the allow-list, and any UI file in `apps/client` fail it.
- A pull request that adds a user-facing operation to the registry either
  places it in a screen or registers it in `src/surface/baseline.ts` as a
  known gap, with its ask ID, and raises `BASELINE_SIZE` in
  `src/surface/surface.test.ts` by one (D-391). That edit is the only change
  a runtime or Desktop lane makes under `apps/web`.

## Long lists

A list that can grow past a screen, such as a chat or a Session list,
renders through `WindowedList` (`src/windowed-list`): the DOM holds the rows
near the viewport, each row measured once it renders (owner, 4 Dec).

- Give each row a stable key and an estimated height; `fromEnd` opens a chat
  at its newest message, and `keep` holds a linked row in the DOM.
- `WindowedList` alone imports `@tanstack/react-virtual`; its test fails on
  any other import.
- Rows that arrive or grow above the viewport leave the rows in view in
  place in every engine, WebKit too, which has no scroll anchoring.
  `WindowedList` owns that correction; a list adds no scroll fix of its own.
- The `lists` benchmark (`docs/contributing/benchmarks.mdx`) measures the
  result against the DOM, first-row and scroll budgets.
