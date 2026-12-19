# @maiaos/agent

Maia's own AI coding agent, `maia agent`, and the managed worker that Maia Node
runs, both built on the official
[`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
SDK.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

Node.js 24.22.1.

## Install

`maia agent` ships with the `maia` CLI:

```sh
pnpm add -g --ignore-scripts --config.package-import-method=clone-or-copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/cli@canary
```

To embed the library in your own process, first deny three install scripts
it does not need, in the `pnpm-workspace.yaml` at your workspace root (beside
`package.json` in a single-package project). Create the file if there is
none; if it already has `allowBuilds`, add these three entries to it:

```yaml
allowBuilds:
  "@google/genai": false
  esbuild: false
  protobufjs: false
```

Then add the library to your project:

```sh
pnpm add --config.minimum-release-age-exclude='@maiaos/*' @maiaos/agent@canary
```

pnpm 11 and later stop an install when a dependency has an install script
you have neither approved nor denied. Three packages that Pi brings have one,
and the agent needs none of them: `@google/genai`'s prints a message,
`esbuild`'s checks its binary, which still runs without it, and
`protobufjs`'s only warns when the package that depends on it pins its
version in another way. pnpm 11 and 12 read the `allowBuilds` entries and
deny each script, for this install and later ones; pnpm 10 skips these
scripts without stopping. The release-age option is not recorded: pass it
again to install a newer canary.

Do not deny them with `--allow-build='!<name>'` instead: pnpm reads that form
as a denial only from 11.26 and 12.4. Earlier versions record `!<name>` as a
package name in `pnpm-workspace.yaml` and stop the install.

## Usage

```sh
maia agent                                      # interactive; type /login to sign in
maia agent --print --no-session -- "Explain this repository"
maia agent --json-events --no-session -- "Review the current diff"
```

Pi supplies the agent loop, models, providers, TUI, sessions and extensions.
Maia adds Maia-owned paths and credentials, digest-pinned project Skills, a
few reviewed built-ins, and the boundary to Maia Node. It never runs an
installed `pi` executable or reads `~/.pi`.

`maia agent` loads an extension only when you name its path with
`--extension <path>`. A repository's own configuration cannot name one:
extension keys in `.maia/maia.json` are ignored. `--no-extensions` is accepted
and changes nothing, because Maia discovers no extensions. An extension you
name runs with your operating-system permissions, so review it before you
load it.

Every entry sets `PI_OFFLINE=1` and `PI_SKIP_VERSION_CHECK=1`.

## Status

**Source candidate.** `maia agent` and its built-ins work from source. Running
Maia Agent as a general Node worker for swarms is planned.

## Links

- [Agent architecture](https://maia-os.vllnt.com/en/docs/maia-agent/architecture)
- [CLI reference](https://maia-os.vllnt.com/en/docs/reference/cli)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
