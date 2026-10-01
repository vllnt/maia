# Tagged npm canary

`.github/workflows/publish.yml` is tag-triggered and canary-only. It recognizes
`v0.1.0-canary.N`, where `N` is a positive integer without a leading zero. The
npm version is the exact tag without the leading `v`; for example,
`v0.1.0-canary.1` publishes only `0.1.0-canary.1` under the `canary` dist-tag.
It never publishes from an ordinary push to `main`.

Before creating a tag, push the intended commit to `main` and wait for the
**CI** workflow for that same-repository `main` push to succeed. Pull-request
CI, including CI from a fork, is insufficient. The release preflight performs
one GitHub API read and does not wait for CI.

After CI succeeds, create and push a lightweight tag:

```sh
git switch main
git pull --ff-only
git tag v0.1.0-canary.1
git push origin refs/tags/v0.1.0-canary.1
```

Use the next unused positive integer for later canaries. Do not reuse a tag or
npm version. `CANARY_ENABLED` remains an independent repository kill switch;
this procedure does not change it.

## Retired package guard

The five-package canary closure excludes retired `@maiaos/local-ipc`;
SDK and Node no longer depend on it. Preflight still rejects any reintroduced
retired package or dependency. The obsolete workspace package has been
removed; historical stable-only inventories remain unchanged while stable
publication stays blocked. This closure change does not enable publication or
establish full release qualification.

## Stable channel

The exact `v0.1.0` tag is recognized for future compatibility, but stable
publication is explicitly blocked. There is no implemented stable release,
promotion, or `latest`-tag path in this workflow. Any future stable release
requires a separate reviewed decision and workflow change.
