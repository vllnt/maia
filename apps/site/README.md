# `@maiaos/site`

> Status: source-implemented candidate. Isolated Next.js marketing and public
> documentation presentation for `maia-os.vllnt.com`. The first public host is
> declared through repository-root `ntk.yaml`; this is not a product 1.0.

## Purpose

`@maiaos/site` is the public presentation lane for Maia OS. It explains
sovereignty, one node / one brain, local-first open source, and the CLI-led ADE
without becoming a product authority.

It is not the Maia web client. Maia has no standalone web control application
in v1. The Expo web export belongs only to the local Tauri Desktop renderer and
headless tests; this site never embeds it or connects to a Node.

## Ownership and boundaries

This package owns public routes, local MDX, robots/sitemap/llms metadata, and
the visual presentation. It does not own the node, protocol, SDK, CLI grammar,
credentials, analytics, or deployment.

It must not present planned Agent Sessions, Skills, Routines, Swarm,
observability, external adapters, approvals, resource admission, Skill bundle
sync, Desktop/mobile parity, or terminal/session candidates as enabled. Dedicated
Node, Protocol, SDK, and Product Surfaces pages summarize repository
authority; they do not replace component READMEs.

## Implemented public surface

- `/` landing page
- `/docs` index
- `/docs/concepts`
- `/docs/getting-started`
- `/docs/node`
- `/docs/protocol`
- `/docs/sdk`
- `/docs/cli`
- `/docs/surfaces`
- `/robots.txt`, `/sitemap.xml`, `/llms.txt`
- `/icon.svg`, `/opengraph-image`

Content lives in `content/docs/*.mdx`. Status labels are the AGENTS vocabulary:
implemented, source-implemented candidate, planned, unsupported, and
deprecated. No public surface on this site is implemented. `/llms.txt` is an
App Router route derived from `lib/llms/llms-text.ts` and the typed content
catalog.

Source follows the repository's
[scope-first organization](../../docs/source-organization.md). App Router files
under `app/` stay thin. Feature scopes under `components/` (`site-chrome`,
`home`, `documentation`) and `lib/` (`catalog`, `site-config`, `metadata`,
`llms`, `runtime-policy`) each expose an export-only `index.ts` with colocated
tests. `tests/` keeps site-wide source policy checks, and `tests/built/` inspects
the production build.

## Design and dependencies

The site follows the canonical [VLLNT UI design guide](https://ui.vllnt.com/DESIGN.md)
and consumes the published `@vllnt/ui` theme and server-safe primitives. Shared
ESLint and TypeScript policy come from `@vllnt/eslint-config` and
`@vllnt/typescript`. `/llms.txt` is generated with the exact-pinned
`@vllnt/next-llms` package so its shape follows the llms.txt specification while
the local typed catalog remains the route and content source of truth. The
generator has no transitive runtime dependencies and does not introduce browser
JavaScript.

## Usage

```text
pnpm --filter @maiaos/site dev
```

Local production serving:

```text
pnpm --filter @maiaos/site build
pnpm --filter @maiaos/site start
```

Internal PaaS deploy is declared in the repository-root `ntk.yaml`. A push to
`main` promotes only `maia-os-site` to `maia-os.vllnt.com` on the apps cell.
PR previews are `https://pr-<N>-maia-os-site.preview.vllnt.ai`. This site is
presentation only and is not the Personal AI OS 1.0 release.

## Security, limits, and recovery

- No analytics, cookies, remote fonts, third-party scripts, or secrets
- The production host is live; homepage copy exposes a centralized `Coming soon`
  pre-release posture until release evidence supports a reviewed status change
- Security headers are declared in `lib/runtime-policy/security-headers.ts`
- Referrer-Policy is `strict-origin-when-cross-origin` in both metadata and
  response headers
- The production app-level HSTS header omits `preload`; the app CSP leaves HTTPS
  upgrades to the deployment edge so WebKit can load local HTTP assets.
  Development also omits HSTS and permits React's development-only `eval`.
  Effective deployment-edge headers are verified against the live public host
- Content-Security-Policy includes `'unsafe-inline'` for script and style as a
  current Next.js tradeoff for Flight scripts and JSON-LD. It is not a
  nonce/hash CSP
- CSS-only light/dark via `prefers-color-scheme`
- No React client islands. Built App Router client-reference manifests must not
  register `@vllnt/ui` Banner, Separator, or other UI client modules
- `@vllnt/ui@0.3.0` remains required for server-safe primitives
- Sitemap entries omit `lastModified` until source-backed content dates exist
- This app cannot recover node, session, or receipt state

## Development and verification

```text
pnpm --filter @maiaos/site lint
pnpm --filter @maiaos/site typecheck
pnpm --filter @maiaos/site test
pnpm --filter @maiaos/site build
pnpm --filter @maiaos/site test:built
pnpm --filter @maiaos/site test:e2e
```

`test:e2e` expects a production build and starts `next start` for Chromium and
WebKit unless `NTK_PREVIEW_URL` points at a remote preview. `test:built` inspects
the production `.next` output. Node 24.19.0 and pnpm 11.20.0 are required.

## Related specifications and decisions

- [Repository README](../../README.md)
- [Component catalog](../../AGENTS.md#component-map)
- [CLI README](../cli/README.md)
- [CLI guide](../cli/README.md)
- [CLI roadmap](../../ROADMAP.md#2-cli-and-sdk)
- [SDK README](../../packages/sdk/README.md)
- [Protocol README](../../packages/protocol/README.md)
- [Node README](../../services/node/README.md)
- [Target architecture](../../ARCHITECTURE.md)
- [Target contracts](../../docs/reference/contracts.md)
- [Target CLI and tool reference](../../docs/reference/cli.md)
- [Target operations and observability](../../docs/operations.md)
- [Target desktop and mobile clients](../../docs/clients/architecture.md)
- [VLLNT UI design](https://ui.vllnt.com/DESIGN.md)
