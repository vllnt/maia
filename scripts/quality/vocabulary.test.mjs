import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCodemod } from "../dev/vocabulary-codemod.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkVocabulary,
  LANDED_STEPS,
  rewrite,
  runnableProblem,
} from "./vocabulary.mjs";

/** Lines with every old name of the three steps, and names each step must keep. */
const sample = `import { WorkspaceCheckout, workspaceCheckoutSchema } from "./checkout";
const MAX_WORKSPACE_CHECKOUTS = 8; // workspace_checkouts.checkout_id, checkoutMode
await client.request("workspace.list", { workspaceId, expectedWorkspaceRevision: 3 });
const parameters: WorkspaceSelectParameters = { sourceWorkspaceId };
run("maia workspace show --workspace workspace_01 --expected-workspace-revision 2");
import { listWorkspaces, showWorkspaceContext } from "./project-workspace/client";
const containerId = row.container_id; // "container.show", --container, maia.container/v1
export const listContainers = (input: ContainerListParameters) => CONTAINER_INDEX_PAGE_SQL;
`;

/** Names no step may change. */
const kept = `const teamWorkspaceId = row.team_workspace_id; // team-workspace.bootstrap.apply
show("presentation.workspace-directory.show", showWorkspaceDirectory);
scope = { kind: "workspace" }; ids = ["container_01h", "workspace_01h", "checkout_01h", "container_"];
dependencies = { "@maiaos/sdk": "workspace:*" }; listWorkspacePackages();
const container = document.body; // @container (min-width: 40rem); a Container
forced_chatgpt_workspace_id = MAIA_PORTFOLIO_CONTAINER_ID; inspectJobContainer(componentContainers);
fixtures = ["container_main", "workspace_docs", "containers"];
`;

/** @param {string} text */
const allSteps = (text) =>
  [1, 2, 3].reduce(
    (current, step) => rewrite(current, /** @type {1|2|3} */ (step)).text,
    text,
  );

void test("each step renames the old names in order", () => {
  assert.equal(
    allSteps(sample),
    `import { CheckoutFolder, checkoutFolderSchema } from "./checkout";
const MAX_CHECKOUT_FOLDERS = 8; // checkout_folders.checkout_folder_id, folderMode
await client.request("checkout.list", { checkoutId, expectedCheckoutRevision: 3 });
const parameters: CheckoutSelectParameters = { sourceCheckoutId };
run("maia checkout show --checkout workspace_01 --expected-checkout-revision 2");
import { listCheckouts, showCheckoutContext } from "./project-checkout/client";
const workspaceId = row.workspace_id; // "workspace.show", --workspace, maia.workspace/v1
export const listWorkspaces = (input: WorkspaceListParameters) => WORKSPACE_INDEX_PAGE_SQL;
`,
  );
});

void test("the allow-list keeps Team Workspace, the organizational Workspace, ID prefixes and third-party names", () => {
  [1, 2, 3].forEach((step) => {
    const result = rewrite(kept, /** @type {1|2|3} */ (step));
    assert.deepEqual(result.changes, [], `step ${String(step)}`);
    assert.equal(result.text, kept);
  });
});

void test("every step is idempotent: a second run changes nothing", () => {
  let text = `${sample}${kept}`;
  [1, 2, 3].forEach((step) => {
    const once = rewrite(text, /** @type {1|2|3} */ (step));
    const twice = rewrite(once.text, /** @type {1|2|3} */ (step));
    assert.ok(
      once.changes.length > 0,
      `step ${String(step)} renames something`,
    );
    assert.deepEqual(twice.changes, [], `step ${String(step)}`);
    assert.equal(twice.text, once.text);
    text = once.text;
  });
});

void test("a step runs only after the earlier steps and before the later ones", () => {
  assert.equal(runnableProblem(1, []), "");
  assert.equal(runnableProblem(1, [1]), "");
  assert.match(runnableProblem(2, []), /needs step 1 landed first/u);
  assert.match(runnableProblem(1, [1, 2]), /would undo landed step 2/u);
  assert.equal(runnableProblem(3, [1, 2]), "");
});

/** A temporary Git repository with the given files. @param {Record<string, string>} files */
const repository = (files) => {
  const root = mkdtempSync(join(tmpdir(), "vocabulary-"));
  Object.entries(files).forEach(([path, text]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  });
  initializeFixtureRepository(root);
  runIsolatedGit({ arguments: ["add", "."], cwd: root });
  return root;
};

void test("the guard fails on a planted containerId once its step is on, and names the fix", () => {
  const root = repository({
    "src/a.ts": "const x = 1;\nexport const containerId = 'container_01';\n",
  });
  try {
    assert.deepEqual(checkVocabulary({ landed: [], root }), []);
    assert.deepEqual(checkVocabulary({ landed: [1, 2], root }), []);
    const [finding, ...rest] = checkVocabulary({ landed: [1, 2, 3], root });
    assert.deepEqual(rest, []);
    assert.match(
      finding ?? "",
      /^src\/a\.ts:2: `containerId` is the old name; use `workspaceId` \(vocabulary step 3\)/u,
    );
    assert.match(
      finding ?? "",
      /node scripts\/dev\/vocabulary-codemod\.mjs --step 3/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("the codemod rewrites tracked files, skips excluded ones, and a rerun gives an empty diff", () => {
  const root = repository({
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "services/node/src/storage/migrations/v001.sql":
      "CREATE TABLE workspace_checkouts (checkout_id TEXT);\n",
    "src/a.ts": sample,
  });
  try {
    assert.throws(
      () => runCodemod({ landed: [], root, step: 2 }),
      /needs step 1/u,
    );
    assert.deepEqual(runCodemod({ landed: [], root, step: 1 }), [
      { changes: 6, path: "src/a.ts" },
    ]);
    assert.deepEqual(runCodemod({ landed: [], root, step: 1 }), []);
    assert.equal(
      readFileSync(
        join(root, "services/node/src/storage/migrations/v001.sql"),
        "utf8",
      ),
      "CREATE TABLE workspace_checkouts (checkout_id TEXT);\n",
    );
    assert.deepEqual(checkVocabulary({ landed: [1], root }), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("no step is enforced before its slice lands, and today's tree passes", () => {
  assert.deepEqual(LANDED_STEPS, []);
  assert.deepEqual(checkVocabulary({ root: repositoryRoot }), []);
});
