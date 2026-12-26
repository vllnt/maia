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
names the fix. The rule is `extensionFindings` from
`@maiaos/protocol/extension`, which also exports the manifest's schema,
so a project outside this repository checks its extensions with the same
code. The shell's registry (`apps/web/src/extensions`) lists the
extensions statically; nothing loads at runtime.

## Extensions

- `maia/board`: the Tasks board, a Workspace's board tasks in its lanes.
  Its `views/board.json` declares the Tasks page: the shell shows the
  lanes that view names, in its order, and no Tasks page without it.

## Register an extension

1. Add its folder, `extensions/<publisher>/<name>/`, with `extension.json`
   (`id` is `<publisher>.<name>`), each view it declares under `views`,
   and a test beside the manifest and each view. Each declared view is a
   `.json` file in the extension's folder, other than `extension.json`.
2. Add the manifest's and each view's path to `exports` in
   `extensions/package.json`, for example
   `"./<publisher>/<name>/extension.json": "./<publisher>/<name>/extension.json"`;
   the shell imports nothing else.
3. Add one line to `SHELL_EXTENSIONS` in
   `apps/web/src/extensions/registry.ts`:
   `extensionOf(manifest, { "views/<view>.json": view })`, importing the
   manifest and each view by the subpaths step 2 exports, for example
   `@maiaos/extensions/<publisher>/<name>/extension.json`. `extensionOf`
   keeps only the views the manifest declares.
4. Run all five focused checks below, the web tests included; each must
   pass. The web registry test, `apps/web/src/extensions/registry.test.ts`,
   fails until the registry lists exactly the folders under `extensions/`.

## Turn an extension off

1. Add its id to `DISABLED_EXTENSIONS` in
   `apps/web/src/extensions/registry.ts`, for example `"maia.board"`.
2. Three web tests check the shipped default, every extension on, and
   fail until they expect the new one. Turning the Board off, change:
   - `apps/web/src/extensions/registry.test.ts`, "keeps every
     extension active unless the disabled list names it": expect
     `DISABLED_EXTENSIONS` to equal `["maia.board"]`.
   - `apps/web/src/extensions/active.test.tsx`, "shows an extension the
     registry keeps active, with no provider": expect its fallback,
     `<i>gone</i>`, rather than `<b>board</b>`.
   - `apps/web/src/preview-shell/rail/agent-row/org-nav.test.tsx`, "shows while
     the Board extension is active": expect no `>Tasks</span>`.
3. Run the focused checks. With the Board off, the Tasks page, each
   task's address and each task's drawer show "Nothing here", and the
   rail drops its Tasks row.
   The Node keeps every task:
   `maia board tasks list --workspace <workspace-id>` lists them as
   before, and the shell's read of `board.task.list` returns the same
   tasks.
4. Remove the id, and revert the three tests, to turn it back on.

## Focused checks

```sh
pnpm --filter @maiaos/extensions lint
pnpm --filter @maiaos/extensions typecheck
pnpm --filter @maiaos/extensions test
pnpm lint:policy
pnpm --filter @maiaos/web exec vitest run src/extensions src/screens src/preview-shell/rail
```

Every test is a `node:test` file, `void test(...)` with Node's
`assert`, in the form the
[protocol README](../packages/protocol/README.md#check-test-and-build)
shows outside this repository; the extensions test runs them with
`node --test` and fails below 100% line and branch coverage of the
TypeScript files an extension holds. The lint, typecheck and
test scripts, the pre-commit hook and the lint policy each cover every
publisher's folder under `extensions/`, so a new publisher needs no edit
to them. The web tests check the registry against the folders on disk, the
declared view against the Tasks page, and the Node's tasks with the Board
off.
