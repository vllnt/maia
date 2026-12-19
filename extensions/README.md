# Extensions

Maia's default extensions. An extension is a folder of declared, static
files: UI specs over the protocol's component catalog
(`packages/protocol/src/ui-spec`), which the shell renders in its slots.
An extension holds no code that runs in the shell, reads no data of its
own and owns no authority: every read and change goes through Maia
Node's operations, as it does without the extension.

## Shape

One workspace package, `@maiaos/extensions`, holds every extension.
Each one sits in its own folder, `extensions/<publisher>/<name>/`, a
source root of its own:

- `extension.json`: its `id` (`<publisher>.<name>`), `title`,
  `description` and the `views` it declares.
- `extension.test.ts`: the test of its manifest.
- each declared view, such as `views/board.json`, and its test beside it,
  `views/board.test.ts`.

The lint policy (`pnpm lint:policy`) refuses a file an extension does not
declare, a declared view that is missing and a view without its test, and
names the fix. The shell's registry (`apps/web/src/extensions`) lists the
extensions statically; nothing loads at runtime.

## Extensions

- `maia/board`: the Tasks board, a Workspace's board tasks in six lanes.

## Verification

```sh
pnpm --filter @maiaos/extensions lint
pnpm --filter @maiaos/extensions typecheck
pnpm --filter @maiaos/extensions test
```

The test run measures coverage of every TypeScript file an extension
holds and fails below 100% per file. The lint and test scripts name each
publisher's folder (`maia`); a new publisher adds its folder to both.
