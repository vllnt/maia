# Maia site (`@maiaos/site`)

The public website and documentation for Maia OS at
[maia-os.vllnt.com](https://maia-os.vllnt.com): a static Next.js site that
explains the Node, protocol, SDK, CLI and product surfaces.

> **Status:** source-implemented candidate. The production host shows a
> "Coming soon" pre-release posture until release evidence supports a reviewed
> change. This site is presentation only, not a Maia client.

The site never embeds the Expo client or connects to a Maia Node. It owns
public routes, local MDX content, robots, sitemap and `llms.txt` metadata, and
the visual presentation. It must not present a planned capability as enabled;
component READMEs remain the source of implementation status.

## Run it

```sh
pnpm --filter @maiaos/site dev
pnpm --filter @maiaos/site build && pnpm --filter @maiaos/site start
```

## Key concepts

- **Routes:** `/`, `/docs`, `/docs/concepts`, `/docs/getting-started`,
  `/docs/node`, `/docs/protocol`, `/docs/sdk`, `/docs/cli`, `/docs/surfaces`,
  plus `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/icon.svg` and
  `/opengraph-image`.
- **Content:** `content/docs/*.mdx` with a typed catalog; `/llms.txt` is
  generated from that catalog with `@vllnt/next-llms`.
- **Status labels:** implemented, source-implemented candidate, planned,
  unsupported and deprecated, as in [`AGENTS.md`](../../AGENTS.md).
- **Design:** the [VLLNT UI design guide](https://ui.vllnt.com/DESIGN.md) and
  the server-safe `@vllnt/ui` primitives; light and dark themes through CSS
  only, with no React client islands.
- **Privacy and security:** no analytics, cookies, remote fonts, third-party
  scripts or secrets. Security headers live in
  `lib/runtime-policy/security-headers.ts`; the content security policy allows
  `'unsafe-inline'` scripts and styles for Next.js Flight scripts and JSON-LD.

## Deployment

The repository-root `ntk.yaml` declares the deployment: a push to `main`
promotes `maia-os-site` to `maia-os.vllnt.com`, and pull requests get
`https://pr-<N>-maia-os-site.preview.vllnt.ai` previews.

## Development

```sh
pnpm --filter @maiaos/site lint
pnpm --filter @maiaos/site typecheck
pnpm --filter @maiaos/site test
pnpm --filter @maiaos/site build
pnpm --filter @maiaos/site test:built   # inspects the production .next output
pnpm --filter @maiaos/site test:e2e     # Chromium and WebKit against next start
```

`test:e2e` expects a production build, or a remote preview in
`NTK_PREVIEW_URL`. Build the site with `--force` before deploying it from a dev
worktree, because its standalone output holds absolute paths.

## Documentation

- [Repository README](../../README.md) and [roadmap](../../ROADMAP.md)
- [CLI](../cli/README.md), [SDK](../../packages/sdk/README.md),
  [protocol](../../packages/protocol/README.md) and
  [Node](../../services/node/README.md) READMEs
- [Source organization](../../docs/source-organization.md)

## License

No license has been published yet. All rights reserved.
