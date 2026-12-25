# @maiaos/protocol

The operation registry and Effect Schema contracts that Maia Node and every
Maia OS client agree on: operation IDs, request and response envelopes, errors,
receipts and MCP tool definitions.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

Node.js 24.24.0.

## Install

```sh
pnpm add --config.minimum-release-age-exclude='@maiaos/*' @maiaos/protocol@canary
```

`@canary` moves with each build; to get the same build every time, name
an exact version instead, such as `@maiaos/protocol@0.1.0-canary.<n>`.

## Usage

Validate a Maia payload with a runtime schema:

```ts
import {
  MAIA_PROTOCOL_VERSION,
  projectListParametersSchema,
} from "@maiaos/protocol";

const parsed = projectListParametersSchema.safeParse({
  afterCursor: "0",
  limit: 20,
});
if (parsed.success) console.log(MAIA_PROTOCOL_VERSION, parsed.data.limit);
// maia.protocol/v1alpha1 20
```

Every schema exposes `parse` and `safeParse`, and its TypeScript type is
inferred from it. To call a running Node, use
[`@maiaos/sdk`](https://github.com/vllnt/maia/blob/main/packages/sdk/README.md).

## Static extensions

A static extension is a folder of JSON files that Maia's shell renders,
with no code that runs in it. `extensions/<publisher>/<name>/` holds:

- `extension.json`: its `id` (`<publisher>.<name>`), `title`,
  `description` and the `views` it declares;
- each declared view, such as `views/demo.json`: a UI spec the protocol's
  `uiSpecSchema` decodes;
- a test beside the manifest and each view, named after it:
  `extension.test.ts`, `views/demo.test.ts`.

`@maiaos/protocol/extension` exports `extensionFindings`, the rule Maia's
own lint policy runs on this layout, `extensionManifestSchema`, which fails
on any key it does not name, and the `ExtensionManifest` type.

### Check, test and build

Start in an empty folder with this `package.json`, then run the install
line above:

```json
{
  "private": true,
  "type": "module",
  "scripts": {
    "check": "node check.mjs",
    "test": "node --test \"extensions/**/*.test.ts\"",
    "build": "node check.mjs && node build.mjs"
  }
}
```

`check.mjs` prints each finding with its fix and fails if there is one.
`extensionFindings` takes a folder's files, relative to it, and its
decoded manifest, `undefined` when `extension.json` is not JSON; it reads
no files.

```js
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { extensionFindings } from "@maiaos/protocol/extension";

const folders = (path) =>
  readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(path, entry.name));
const manifestOf = (folder) => {
  try {
    return JSON.parse(readFileSync(join(folder, "extension.json"), "utf8"));
  } catch {
    return undefined;
  }
};
const findings = folders("extensions")
  .flatMap(folders)
  .flatMap((folder) =>
    extensionFindings({
      files: readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name))),
      folder,
      manifest: manifestOf(folder),
    }),
  );
for (const finding of findings) console.log(finding);
process.exitCode = findings.length > 0 ? 1 : 0;
```

`build.mjs` writes what the shell reads, each manifest and its declared
views, to `dist/<publisher>/<name>/`; a static extension compiles nothing.

```js
import { cpSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

rmSync("dist", { force: true, recursive: true });
for (const publisher of readdirSync("extensions")) {
  for (const name of readdirSync(join("extensions", publisher))) {
    const folder = join("extensions", publisher, name);
    const manifest = JSON.parse(
      readFileSync(join(folder, "extension.json"), "utf8"),
    );
    for (const file of ["extension.json", ...manifest.views])
      cpSync(join(folder, file), join("dist", publisher, name, file));
  }
}
```

An extension with one view, `extensions/example/demo/`:

`extension.json`

```json
{
  "id": "example.demo",
  "title": "Demo",
  "description": "A demo extension.",
  "views": ["views/demo.json"]
}
```

`views/demo.json`, the smallest view: an empty task board in a page
section.

```json
{
  "catalog": "maia.ui-spec.catalog/v1",
  "elements": {
    "board": {
      "actions": [],
      "children": [],
      "props": {},
      "query": "board.task.list",
      "type": "TaskBoard"
    }
  },
  "root": "board",
  "slot": "page.section"
}
```

The tests run on Node's own test runner, which strips the types from a
`.ts` file; Maia's own extensions use the same form. `void` marks the
promise `test` returns, which the runner awaits itself.
`extension.test.ts`:

```ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { extensionManifestSchema } from "@maiaos/protocol/extension";

void test("the manifest decodes and names its folder", () => {
  const manifest = extensionManifestSchema.parse(
    JSON.parse(
      readFileSync(new URL("extension.json", import.meta.url), "utf8"),
    ),
  );
  assert.equal(manifest.id, "example.demo");
});
```

`views/demo.test.ts`:

```ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { uiSpecSchema } from "@maiaos/protocol";

void test("the view is a UI spec the protocol decodes unchanged", () => {
  const view = JSON.parse(
    readFileSync(new URL("demo.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(uiSpecSchema.parse(view), view);
});
```

`pnpm check`, `pnpm test` and `pnpm build` then pass. Remove
`views/demo.test.ts` and `pnpm check` prints:

```text
extensions/example/demo/views/demo.test.ts: is missing; add the test of views/demo.json beside it
```

## Status

**Source candidate.** This package is the single source of truth for Maia's
wire contracts: the Node validates every request against it, and the SDK, CLI
and MCP server are generated from it or checked against it. The contracts
carry the `maia.protocol/v1alpha1` identifier, and additions to it are listed
in the [compatibility
policy](https://maia-os.vllnt.com/en/docs/reference/contracts#version-and-compatibility-policy).

A client states its version in `protocolVersion` on every request. The Node
serves the versions in `MAIA_SUPPORTED_PROTOCOL_VERSIONS` and refuses any other
with `protocol_incompatible` (HTTP 426) and a message that names both sides,
before a handler runs or a row is written. A request on a served version is
answered in that version, so a client on an older served version reads every
answer. A version bump adds an entry and keeps the old one until the release
that stops serving it.

## Links

- [Normative contracts](https://maia-os.vllnt.com/en/docs/reference/contracts)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
