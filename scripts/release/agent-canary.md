# `@maiaos/agent` canary release

This runbook is the entry point for the first npm registration of `@maiaos/agent`. Use this dedicated agent-only path before enabling either broader canary publisher. The script only permits an explicit canary version and the npm `canary` tag. It has no stable, `latest`, promotion, or multi-package operation.

After that first registration, the manual and automatic canary paths prepare and verify an exact five-package closure: the stable packages except the retired `@maiaos/local-ipc`, plus `@maiaos/agent`, published before Node and CLI. The stable preparation and local stable-artifact path deliberately keep the stable package policy and fail closed while Node or CLI references the canary-only agent package. The automatic workflow is not a first-registration path, and neither broader canary path replaces the stricter agent-only checks in this script.

The script does not qualify a release, establish provenance, build source, install dependencies, log in, discover credentials, or read the normal npm home configuration. Preparation requires an already-built and separately qualified `packages/agent/dist` tree.

## Simple launcher for the prepared first canary

From the repository root, run:

```sh
./scripts/release/first-agent-canary.sh
```

No arguments or `sudo` are needed. This launcher uses the existing artifact in
`.artifacts/task186-agent-canary`, reads its version from the manifest, and
inspects it before starting npm browser login with an isolated temporary home,
cache, and configuration. Complete npm login/2FA and the existing publisher's
exact release confirmation; no configuration path or token entry into the launcher
is needed. It ignores inherited npm credentials and repository/home npm settings.
Temporary authentication files are removed on normal exit or handled signals;
this deletes local files, not the registry-issued token. Revoke that token through
npm when no longer needed. A hard kill or power loss can leave temporary files.
The launcher does not build, prepare new bytes, select another release, or bypass
canary, confirmation, and uncertain-outcome recovery checks. Do not use `sudo`.

## Preconditions

- Use the repository-pinned Node and pnpm versions.
- Complete the applicable agent build, tests, review, and release qualification outside this script.
- Choose a new explicit version such as `0.1.0-canary.<revision>.agent.1`.
- Use a new absolute artifact directory whose existing parent is a regular, non-symlinked directory.
- Do not reuse a version for different bytes. npm versions are immutable.

Set local shell variables for a local preparation run:

```sh
REVISION=$(git rev-parse HEAD)
VERSION="0.1.0-canary.${REVISION:0:7}.agent.1"
ARTIFACTS="$PWD/.artifacts/agent-canary/$VERSION"
pnpm --filter @maiaos/agent build
```

The build command is local only: it does not publish or contact npm. Review and qualify that output separately before preparation.

## 1. Prepare

Preparation copies only the already-built `dist` tree and public README into an isolated staging package. It resolves the three runtime dependency versions from the matching workspace catalog and lockfile without installing or resolving dependencies. It then uses local `npm pack --ignore-scripts` and validates the resulting tarball.

```sh
mkdir -p "$(dirname "$ARTIFACTS")"
node scripts/release/agent-canary.mjs prepare \
  --directory="$ARTIFACTS" \
  --version="$VERSION"
```

Preparation rejects unexpected archive paths, links, traversal, unsupported file types, source-map source content, common credential/private-path indicators, manifest drift, missing exports or binary targets, a non-executable worker binary, and a worker bundle metafile with an external non-platform import. It records tarball integrity plus worker-entry and package-closure SHA-256 identities in `agent-canary.json`.

## 2. Inspect

Inspection is local and performs the complete artifact validation again:

```sh
node scripts/release/agent-canary.mjs inspect \
  --directory="$ARTIFACTS" \
  --version="$VERSION"
```

Review both files in the artifact directory and the printed identities. The manifest deliberately records `provenance: false` and `releaseQualified: false`.

## 3. Plan

Planning performs read-only npm registry queries through an isolated temporary npm configuration with no inherited token or credential-like environment values:

```sh
node scripts/release/agent-canary.mjs plan \
  --directory="$ARTIFACTS" \
  --version="$VERSION"
```

Review the normalized JSON plan and retain the exact printed confirmation. Planning fails if the immutable version has different bytes, the intended `canary` tag conflicts, or this version is on `latest`. An already-published version is accepted only when both its integrity and `canary` tag exactly match.

## 4. Supply explicit authentication and publish

Create an npm user configuration through an explicitly authorized authentication process outside this script. Do not pass the normal home npm configuration. The file must be an absolute, normalized, non-symlinked, mode-600 regular file. The script never runs `npm login` or `npm whoami`.

```sh
chmod 600 /absolute/path/to/agent-canary.npmrc
node scripts/release/agent-canary.mjs publish \
  --directory="$ARTIFACTS" \
  --version="$VERSION" \
  --npm-config=/absolute/path/to/agent-canary.npmrc
```

Publication requires an interactive terminal. Immediately before its only write, the script re-reads registry integrity and tags and requires them to reproduce the exact confirmed plan. The confirmation binds the normalized plan, package, version, tarball integrity, and `canary` tag.

The only registry write is equivalent to:

```sh
npm publish <exact-tarball> \
  --access=public \
  --ignore-scripts \
  --provenance=false \
  --registry=https://registry.npmjs.org/ \
  --tag=canary
```

## Recovery

After success or a publish error, the script reconciles all of these conditions:

- `@maiaos/agent@VERSION` has the exact prepared tarball integrity;
- `dist-tags.canary` equals `VERSION`;
- `dist-tags.latest` is unchanged from the confirmed plan.

Before invoking npm, the script flushes `agent-canary-publish-attempt.json` in the artifact directory. It binds the package, version, tarball digests, and original `latest` tag. Keep this marker, including after a crash: subsequent invocations refuse another write even when the registry still reports absence. Do not delete the marker or prepare a new directory to bypass an uncertain outcome.

A timeout, unavailable registry, different integrity, conflicting tag, or changed `latest` is an unknown or conflicting outcome. Stop and inspect registry state; do not rerun publication blindly. A later invocation is idempotent only after the exact immutable integrity and intended `canary` tag are both observable and the original `latest` tag remains unchanged.

`npm publish` can report success before reconciliation discovers a tag conflict. In particular, a first package registration may unexpectedly create `latest` even when publication selected `canary`. The package bytes may therefore be published even though this script exits nonzero. This is a conflict, not a hang or permission to retry: keep the attempt marker, do not change registry tags through this procedure, and follow separately authorized recovery. With responsive registry queries, propagation can also keep reconciliation waiting for roughly five minutes after npm returns; each child query remains separately bounded by the command timeout.

The tarball digests are rechecked after confirmation, before recording the attempt. npm runs from an isolated working directory so a repository `.npmrc` cannot override the supplied configuration. Keep the artifact directory under exclusive operator control throughout publication; this script is not a sandbox against concurrent filesystem mutation.

Delete or revoke the explicitly supplied authentication material using its owning procedure after the release. The script does not own credential creation or revocation.
