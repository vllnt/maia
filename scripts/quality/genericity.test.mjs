import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { parse } from "yaml";

import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { packageScopes, plantedFixture, runGenericity } from "./genericity.mjs";
import { lineMatcher, readTerms } from "./private-data-policy.mjs";

/** Fake identifiers: none belongs to a real deployment. */
const term = "node-zeta-private";
const otherTerm = "node-eta-private";

/** @param {import("node:test").TestContext} context */
const temporaryDirectory = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-genericity-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/**
 * A fixture repository with one commit holding `files`.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<Record<string, string | Buffer>>} files
 */
const fixtureRepository = (context, files) => {
  const root = temporaryDirectory(context);
  initializeFixtureRepository(root);
  Object.entries(files).forEach(([name, content]) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  });
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--message", "chore: fixture"],
    cwd: root,
  });
  return root;
};

/** @param {string} denylist */
const withTerms = (denylist) => ({ ["MAIA_GEN_DENYLIST"]: denylist });

/** @param {import("./genericity.mjs").Verdict} verdict */
const printed = ({ lines }) => lines.join("\n").toLowerCase();

void test("reads terms from the secret and a local file, one per line", (context) => {
  const file = join(temporaryDirectory(context), "denylist.txt");
  writeFileSync(
    file,
    `# a comment\n\n  ${otherTerm.toUpperCase()}  \r\n${term}\n`,
  );
  assert.deepEqual(
    readTerms({
      ["MAIA_GEN_DENYLIST"]: `${term.toUpperCase()}\n   \n# skipped\n`,
      ["MAIA_GEN_DENYLIST_FILE"]: file,
    }),
    [term, otherTerm],
  );
  assert.deepEqual(readTerms({}), []);
  assert.deepEqual(readTerms(withTerms(" \n\n# a comment\n")), []);
});

void test("blanks the allowed package scopes and matches the rest ignoring case", () => {
  const matches = lineMatcher([term], ["node-zeta-private", "maiaos"]);
  assert.deepEqual(matches("a\nuse Node-Zeta-Private here\nb"), [2]);
  assert.deepEqual(matches('"@node-zeta-private/ui": "1.0.0"'), []);
  assert.deepEqual(matches("@node-zeta-private/ui on node-zeta-private"), [1]);
  assert.deepEqual(lineMatcher([term], [])("no scope: node-zeta-private"), [1]);
  assert.deepEqual(
    lineMatcher(["axb/x"], ["a.b"])("@axb/x"),
    [1],
    "a dot is literal",
  );
});

void test("matches a term as a whole word, never inside a longer one", () => {
  const matches = lineMatcher(["zeta", "/srv/a", "a.b"], []);
  assert.deepEqual(matches("const betaZetaPrime = 1;"), [], "inside a word");
  assert.deepEqual(matches("zetas and xzeta"), [], "a letter joins a word");
  assert.deepEqual(matches("zeta2"), [], "a digit joins a word");
  assert.deepEqual(matches("a zeta\n(zeta)\nzeta-node\nZETA."), [1, 2, 3, 4]);
  assert.deepEqual(
    matches("at x/srv/a."),
    [1],
    "an edge that is no letter needs no gap",
  );
  assert.deepEqual(matches("betazeta zeta"), [1], "a later whole match counts");
  assert.deepEqual(matches("axb"), [], "a dot in a term is literal");
});

void test("derives the allowed scopes from the tracked manifests", (context) => {
  const root = fixtureRepository(context, {
    ["apps/a/package.json"]: JSON.stringify({
      dependencies: { ["@Scope-One/x"]: "1" },
      name: "@scope-two/a",
      peerDependencies: { ["@scope-three/y"]: "1", ["left-pad"]: "1" },
    }),
    ["package.json"]: JSON.stringify({
      devDependencies: { ["@types/n"]: "1" },
    }),
  });
  const scopes = packageScopes(root, [
    "apps/a/package.json",
    "package.json",
    "README.md",
  ]);
  assert.deepEqual(scopes.toSorted(), [
    "scope-one",
    "scope-three",
    "scope-two",
    "types",
  ]);
});

void test("reports unverified, never a pass, when no term is set", (context) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  const verdict = runGenericity({}, { environment: {}, root });
  assert.deepEqual(verdict, {
    lines: ["GEN unverified: MAIA_GEN_DENYLIST is empty or unset"],
    status: "unverified",
  });
  const unreadable = runGenericity(
    {},
    {
      environment: { ["MAIA_GEN_DENYLIST_FILE"]: join(root, "missing.txt") },
      root,
    },
  );
  assert.equal(unreadable.status, "unverified");
});

void test("finds a term in a tracked file and prints the file and line alone", (context) => {
  const root = fixtureRepository(context, {
    ["docs/clean.md"]: "nothing here\n",
    ["docs/guide.md"]: `one\ntwo\nhost ${term.toUpperCase()} runs it\n`,
  });
  const verdict = runGenericity(
    {},
    { environment: withTerms(`${term}\n${otherTerm}`), root },
  );
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.lines.slice(0, 1), ["docs/guide.md:3"]);
  assert.match(verdict.lines.at(-1) ?? "", /^GEN failed: 1 match\(es\)/u);
  assert.ok(!printed(verdict).includes(term));
});

void test("finds a private hostname in a test fixture and a pull request body, with a term list that does not name it", (context) => {
  const host = ["db", "internal"].join(".");
  const root = fixtureRepository(context, {
    ["fixtures/run.jsonl"]: `{"url":"https:\\/\\/${host}\\/v1"}\n`,
  });
  const verdict = runGenericity({}, { environment: withTerms(term), root });
  assert.deepEqual(verdict.lines.slice(0, 1), [
    "fixtures/run.jsonl:1 holds a private hostname",
  ]);
  assert.ok(!printed(verdict).includes(host));
  const event = scanEvent(
    context,
    JSON.stringify({
      ["pull_request"]: { body: `a\nsee ssh://git@${host}:22/x`, title: "t" },
    }),
  );
  assert.deepEqual(event.lines.slice(0, 1), [
    "pull request body: line 2 holds a private hostname",
  ]);
});

void test("keeps a path that holds a term out of the log", (context) => {
  const root = fixtureRepository(context, {
    [`${term}.txt`]: `inside ${term}\n`,
    ["a.txt"]: "a\n",
  });
  const verdict = runGenericity({}, { environment: withTerms(term), root });
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.lines.slice(0, 2), [
    "file 2 of the list: its name matches",
    "file 2 of the list:1",
  ]);
  assert.ok(!printed(verdict).includes(term));
});

void test("skips the planted fixture, and passes a clean tree", (context) => {
  const root = fixtureRepository(context, {
    ["binary.bin"]: Buffer.from("\u0000clean"),
    ["clean.txt"]: "clean\n",
    [plantedFixture]: `${term}\n`,
  });
  symlinkSync("clean.txt", join(root, "link"));
  runIsolatedGit({ arguments: ["add", "link"], cwd: root });
  assert.deepEqual(runGenericity({}, { environment: withTerms(term), root }), {
    lines: ["GEN ok: no match (4 file(s) scanned)"],
    status: "clean",
  });
});

void test("finds a term in a tracked binary file's bytes and a tracked link's target", (context) => {
  const root = fixtureRepository(context, {
    ["binary.bin"]: Buffer.from(`\u0000${term}\u0000`),
  });
  symlinkSync(join("/srv", term), join(root, "link"));
  runIsolatedGit({ arguments: ["add", "link"], cwd: root });
  const verdict = runGenericity({}, { environment: withTerms(term), root });
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.lines.slice(0, -1), ["binary.bin:1", "link:1"]);
  assert.ok(!printed(verdict).includes(term));
});

void test("does not flag a package scope a tracked manifest names", (context) => {
  const root = fixtureRepository(context, {
    ["package.json"]: JSON.stringify({ name: `@${term}/cli` }),
    ["src.mjs"]: `import x from "@${term}/cli";\n`,
  });
  assert.equal(
    runGenericity({}, { environment: withTerms(term), root }).status,
    "clean",
  );
});

void test("scans only the given paths in paths mode", (context) => {
  const root = fixtureRepository(context, {
    ["bad.txt"]: `${term}\n`,
    ["good.txt"]: "good\n",
  });
  const environment = withTerms(term);
  assert.equal(
    runGenericity({ paths: ["good.txt"] }, { environment, root }).status,
    "clean",
  );
  assert.deepEqual(
    runGenericity({ paths: ["good.txt", "bad.txt"] }, { environment, root })
      .lines[0],
    "bad.txt:1",
  );
});

/**
 * A repository whose second commit has `message`.
 * @param {import("node:test").TestContext} context @param {string} message
 */
const repositoryWithMessage = (context, message) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "--message", message],
    cwd: root,
  });
  return root;
};

void test("finds a term in a commit message of the range and not beyond it", (context) => {
  const root = repositoryWithMessage(
    context,
    `feat: change\n\nbody\nmentions ${term}`,
  );
  const head = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
  const environment = withTerms(term);
  const verdict = runGenericity(
    { commits: "HEAD~1..HEAD" },
    { environment, root },
  );
  assert.deepEqual(verdict.lines.slice(0, 1), [`commit ${head}: line 4`]);
  assert.equal(verdict.status, "failed");
  assert.ok(!printed(verdict).includes(term));
  assert.equal(
    runGenericity({ commits: "HEAD~1" }, { environment, root }).status,
    "clean",
    "the commit above the range does not count",
  );
});

void test("finds a term in a file a commit of the range adds, even when a later commit removes it", (context) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  writeFileSync(join(root, "notes.txt"), `fine\nsee ${term}\n`);
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "docs: add notes"]);
  const added = git(["rev-parse", "HEAD"]);
  rmSync(join(root, "notes.txt"));
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "docs: drop notes"]);
  const environment = withTerms(term);
  assert.equal(runGenericity({}, { environment, root }).status, "clean");
  const verdict = runGenericity(
    { commits: "HEAD~2..HEAD" },
    { environment, root },
  );
  assert.deepEqual(verdict.lines.slice(0, -1), [
    `commit ${added}: notes.txt:2`,
  ]);
  assert.equal(verdict.status, "failed");
  assert.ok(!printed(verdict).includes(term));
  assert.equal(
    runGenericity({ commits: "HEAD~1..HEAD" }, { environment, root }).status,
    "clean",
  );
});

/**
 * The findings of the one commit that adds `name`, made by `add`, scanned as
 * pre-push scans a pushed commit, and no tracked file.
 * @param {import("node:test").TestContext} context @param {string} name
 * @param {(path: string) => void} add
 */
const addedFileFindings = (context, name, add) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  add(join(root, name));
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "docs: add a file"]);
  const sha = git(["rev-parse", "HEAD"]);
  const verdict = runGenericity(
    { commits: [sha], paths: [] },
    { environment: withTerms(term), root },
  );
  assert.ok(!printed(verdict).includes(term));
  return { sha, verdict };
};

void test("finds a term in the target of a link a pushed commit adds", (context) => {
  const { sha, verdict } = addedFileFindings(context, "notes", (path) => {
    symlinkSync(join("/srv", term, "notes"), path);
  });
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.lines.slice(0, -1), [`commit ${sha}: notes:1`]);
});

void test("finds a term in the bytes of a binary file a pushed commit adds", (context) => {
  const { sha, verdict } = addedFileFindings(context, "notes.bin", (path) => {
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from([0, 1, 233]),
        Buffer.from(`/srv/${term}/notes`),
        Buffer.from([0, 255]),
      ]),
    );
  });
  assert.equal(verdict.status, "failed");
  assert.deepEqual(verdict.lines.slice(0, -1), [`commit ${sha}: notes.bin:1`]);
});

void test("treats an unreadable commit range as unverified, not a pass", (context) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  const verdict = runGenericity(
    { commits: "nope..HEAD" },
    { environment: withTerms(term), root },
  );
  assert.equal(verdict.status, "unverified");
});

/**
 * A repository whose second commit changes, adds and removes files that hold
 * the term, with the first commit checked out.
 * @param {import("node:test").TestContext} context
 */
const repositoryWithChanges = (context) => {
  const root = fixtureRepository(context, {
    ["a.txt"]: "a\n",
    ["gone.txt"]: "gone\n",
  });
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  const base = git(["rev-parse", "HEAD"]);
  writeFileSync(join(root, "a.txt"), `a\n${term.toUpperCase()}\n`);
  writeFileSync(join(root, "b.txt"), `fine\nuses ${term}\n`);
  writeFileSync(join(root, "bin.dat"), Buffer.from(`\0${term}`));
  writeFileSync(join(root, `${term}.txt`), "fine\n");
  // A name that would start a log line of its own never prints.
  writeFileSync(join(root, "a\n::error::b.txt"), `${term}\n`);
  // A link counts by its target too, as a tracked one does.
  symlinkSync(term, join(root, "link"));
  rmSync(join(root, "gone.txt"));
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "feat: change"]);
  const head = git(["rev-parse", "HEAD"]);
  git(["checkout", "--quiet", base]);
  return { base, head, root };
};

void test("scans the files a range adds or changes from Git, with none of them checked out", (context) => {
  const { base, head, root } = repositoryWithChanges(context);
  assert.equal(existsSync(join(root, "b.txt")), false);
  const environment = withTerms(term);
  assert.equal(runGenericity({}, { environment, root }).status, "clean");
  const verdict = runGenericity(
    { changes: `${base}...${head}` },
    { environment, root },
  );
  assert.deepEqual(verdict.lines.slice(0, -1), [
    "changed file 1:1",
    "a.txt:2",
    "b.txt:2",
    "bin.dat:1",
    "link:1",
    "changed file 6: its name matches",
  ]);
  assert.equal(verdict.status, "failed");
  assert.ok(!printed(verdict).includes(term));
  assert.equal(existsSync(join(root, "b.txt")), false, "nothing checked out");
  assert.equal(
    runGenericity({ changes: `${base}...${base}` }, { environment, root })
      .status,
    "clean",
  );
});

void test("treats a range of changes that is not two full commit ids as unverified", (context) => {
  const { base, head, root } = repositoryWithChanges(context);
  const environment = withTerms(term);
  // Git would read an empty side as the checkout and find nothing.
  [`nope...${head}`, `${base}...`, `...${head}`, `${base}..${head}`].forEach(
    (changes) => {
      assert.equal(
        runGenericity({ changes }, { environment, root }).status,
        "unverified",
        changes,
      );
    },
  );
});

/**
 * The verdict for a pull request event file holding `json`.
 * @param {import("node:test").TestContext} context @param {string} json
 */
const scanEvent = (context, json) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  const event = join(temporaryDirectory(context), "event.json");
  writeFileSync(event, json);
  return runGenericity({ event }, { environment: withTerms(term), root });
};

void test("finds a term in the title and body of a pull request event", (context) => {
  const verdict = scanEvent(
    context,
    JSON.stringify({
      ["pull_request"]: { body: `a\nb ${term}`, title: term.toUpperCase() },
    }),
  );
  assert.deepEqual(verdict.lines.slice(0, 2), [
    "pull request title: line 1",
    "pull request body: line 2",
  ]);
  assert.ok(!printed(verdict).includes(term));
  const clean = scanEvent(
    context,
    '{"pull_request":{"body":null,"title":"fine"}}',
  );
  assert.equal(clean.status, "clean");
});

void test("treats an unreadable pull request event as unverified without echoing it", (context) => {
  assert.equal(scanEvent(context, '{"push":{}}').status, "unverified");
  const broken = scanEvent(context, `{ "body": "${term}`);
  assert.equal(broken.status, "unverified");
  assert.ok(!printed(broken).includes(term), "a parse error echoes no text");
});

/**
 * The self-test verdict for a repository that holds the planted fixture.
 * @param {import("node:test").TestContext} context @param {string} denylist
 */
const selfTest = (context, denylist) => {
  const canary = readFileSync(join(repositoryRoot, plantedFixture), "utf8");
  const root = fixtureRepository(context, { [plantedFixture]: canary });
  return runGenericity(
    { selfTest: true },
    { environment: withTerms(denylist), root },
  );
};

void test("the self-test passes when a term detects the planted fixture", (context) => {
  const canary = readFileSync(join(repositoryRoot, plantedFixture), "utf8");
  assert.equal(selfTest(context, `${otherTerm}\n${canary}`).status, "clean");
  const missed = selfTest(context, otherTerm);
  assert.equal(missed.status, "failed");
  assert.match(missed.lines[0] ?? "", /^GEN self-test: the planted fixture/u);
});

void test("the self-test reports a missing fixture as unverified", (context) => {
  const root = fixtureRepository(context, { ["a.txt"]: "a\n" });
  const verdict = runGenericity(
    { selfTest: true },
    { environment: withTerms(term), root },
  );
  assert.equal(verdict.status, "unverified");
});

/**
 * Runs the command line against this repository.
 * @param {ReadonlyArray<string>} arguments_ @param {NodeJS.ProcessEnv} environment
 */
const command = (arguments_, environment) => {
  const result = spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/quality/genericity.mjs"), ...arguments_],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ["MAIA_GEN_DENYLIST"]: "",
        ["MAIA_GEN_DENYLIST_FILE"]: "",
        ...environment,
      },
    },
  );
  return { output: `${result.stdout}${result.stderr}`, status: result.status };
};

/** @param {import("node:test").TestContext} context */
const sampleFile = (context) => {
  const file = join(temporaryDirectory(context), "sample.txt");
  writeFileSync(file, `a\n${term}\n`);
  return file;
};

void test("exits 2 when unverified, and 0 with --warn-unverified", (context) => {
  const file = sampleFile(context);
  const unset = command(["--paths", file], {});
  assert.equal(unset.status, 2);
  assert.match(unset.output, /^GEN unverified: MAIA_GEN_DENYLIST is empty/mu);
  const warned = command(["--paths", file, "--warn-unverified"], {});
  assert.equal(warned.status, 0, "pre-push warns without failing");
  assert.match(warned.output, /GEN unverified/u);
  assert.equal(command(["--commits"], withTerms(term)).status, 2, "usage");
});

void test("exits 1 on a match and 0 on none, and the log holds no term", (context) => {
  const file = sampleFile(context);
  const found = command(["--paths", file], withTerms(term));
  assert.equal(found.status, 1);
  assert.ok(found.output.includes(`${file}:2`));
  assert.ok(!found.output.toLowerCase().includes(term), "no term in the log");
  assert.equal(command(["--paths", file], withTerms(otherTerm)).status, 0);
  const local = join(dirname(file), "denylist.txt");
  writeFileSync(local, `# local\n${term}\n`);
  const fromFile = command(["--paths", file, "--warn-unverified"], {
    ["MAIA_GEN_DENYLIST_FILE"]: local,
  });
  assert.equal(fromFile.status, 1, "a local term fails despite the warning");
});

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.ok(typeof value === "object" && value !== null);
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {string} name */
const workflowSource = (name) =>
  readFileSync(join(repositoryRoot, ".github/workflows", name), "utf8");

void test("runs in CI on every pull request, merge group and push to main, with the secret", () => {
  const source = workflowSource("genericity.yml");
  const workflow = requireRecord(parse(source));
  assert.deepEqual(Object.keys(requireRecord(workflow.on)), [
    "pull_request",
    "push",
    "merge_group",
  ]);
  const pullRequest = requireRecord(requireRecord(workflow.on).pull_request);
  assert.ok(
    Array.isArray(pullRequest.types) && pullRequest.types.includes("edited"),
  );
  assert.deepEqual(requireRecord(workflow.on).merge_group, {
    types: ["checks_requested"],
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.ok(!source.includes("--warn-unverified"), "CI fails closed");
  assert.equal(source.match(/secrets\.MAIA_GEN_DENYLIST/gu)?.length, 4);
  assert.ok(source.includes("genericity.mjs --self-test"));
  assert.ok(source.includes('--event "$GITHUB_EVENT_PATH"'));
});

const requiredName = "Deployment-specific identifiers";
/** True on a pull request event for a branch of this repository alone. */
const sameRepository =
  "github.event.pull_request.head.repo.full_name == github.repository";
const fromFork = sameRepository.replace("==", "!=");

/** The one job of an identifier scan workflow. @param {string} file */
const scanJob = (file) => {
  const jobs = requireRecord(requireRecord(parse(workflowSource(file))).jobs);
  assert.deepEqual(Object.keys(jobs), ["genericity"]);
  return requireRecord(jobs.genericity);
};

void test("one workflow scans a pull request and reports the required name: genericity.yml for this repository, genericity-fork.yml for a fork", () => {
  // A skipped job reports success under its name, so each job takes the
  // required name where it scans and nowhere else, and the two conditions
  // never both hold.
  const own = `github.event_name != 'pull_request' || ${sameRepository}`;
  const main = scanJob("genericity.yml");
  assert.equal(main.if, `\${{ ${own} }}`);
  assert.equal(
    main.name,
    `\${{ (${own}) && '${requiredName}' || 'Identifier scan, run by the fork workflow' }}`,
  );
  const fork = scanJob("genericity-fork.yml");
  assert.equal(fork.if, `\${{ ${fromFork} }}`);
  assert.equal(
    fork.name,
    `\${{ ${fromFork} && '${requiredName}' || 'Identifier scan of a fork, not needed here' }}`,
  );
});

/** The steps of the fork workflow's job. */
const forkSteps = () =>
  /** @type {Array<Record<string, unknown>>} */ (
    scanJob("genericity-fork.yml").steps
  );

void test("one workflow starts on pull_request_target: the fork scan, on every event that changes the pull request", () => {
  const triggered = readdirSync(join(repositoryRoot, ".github/workflows"))
    .filter((file) => /\.ya?ml$/u.test(file))
    .filter((file) =>
      Object.keys(requireRecord(requireRecord(parse(workflowSource(file))).on))
        .join(" ")
        .includes("pull_request_target"),
    );
  assert.deepEqual(triggered, ["genericity-fork.yml"]);
  const source = workflowSource("genericity-fork.yml");
  const workflow = requireRecord(parse(source));
  // This event alone: one run of the workflow for a commit.
  assert.deepEqual(Object.keys(requireRecord(workflow.on)), [
    "pull_request_target",
  ]);
  const { types } = requireRecord(
    requireRecord(workflow.on).pull_request_target,
  );
  // Every event that changes the commits, the title or the description.
  assert.deepEqual(types, ["opened", "edited", "reopened", "synchronize"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.ok(!source.includes("--warn-unverified"), "CI fails closed");
});

void test("the denylist reaches the two steps of the fork scan that scan", () => {
  const source = workflowSource("genericity-fork.yml");
  const steps = forkSteps();
  // No wider environment holds it.
  assert.equal(
    requireRecord(parse(source)).env ?? scanJob("genericity-fork.yml").env,
    undefined,
  );
  assert.equal(source.match(/secrets\.MAIA_GEN_DENYLIST/gu)?.length, 2);
  assert.deepEqual(
    steps.map(({ env }) => Object.keys(requireRecord(env ?? {})).sort()),
    [
      [],
      [],
      [],
      ["MAIA_GEN_DENYLIST"],
      ["GITHUB_TOKEN", "HEAD_SHA"],
      ["BASE_SHA", "HEAD_SHA", "MAIA_GEN_DENYLIST"],
    ],
  );
});

void test("the fork scan runs two actions and four commands, each one named here", () => {
  const steps = forkSteps();
  assert.deepEqual(
    steps.map(({ run, uses }) =>
      typeof uses === "string"
        ? uses.replace(/@.*$/u, "")
        : String(run).trim().split("\n").at(-1)?.trim(),
    ),
    [
      "actions/checkout",
      "actions/setup-node",
      'chmod -R go-w "$(dirname "$(dirname "$(realpath "$(type -P node)")")")"',
      "node scripts/quality/genericity.mjs --self-test",
      'git fetch --no-tags --quiet origin "$HEAD_SHA"',
      'node scripts/quality/genericity.mjs --changes "$BASE_SHA...$HEAD_SHA" --commits "$BASE_SHA..$HEAD_SHA" --event "$GITHUB_EVENT_PATH"',
    ],
  );
  assert.equal(
    steps.filter(({ run }) => String(run).trim().includes("\n")).length,
    1,
    "the fetch alone has more than one line",
  );
});

void test("a pull request from a fork is read as Git data by the base branch's script: no step checks out or runs its files", () => {
  const steps = forkSteps();
  // The checkout names no ref: the base branch on this event.
  const checkouts = steps.filter(({ uses }) =>
    String(uses).startsWith("actions/checkout@"),
  );
  assert.equal(checkouts.length, 1);
  assert.deepEqual(Object.keys(requireRecord(checkouts[0]?.with)).sort(), [
    "fetch-depth",
    "persist-credentials",
    "set-safe-directory",
  ]);
  // The pull request reaches a command as a commit id from the environment,
  // and nothing else of it does.
  steps.forEach((step) => {
    assert.doesNotMatch(
      JSON.stringify([step.run, step.with]),
      /\$\{\{|refs\/pull|git (?:checkout|switch|worktree|merge|reset|restore)|head\.ref|clone_url/u,
      String(step.name),
    );
  });
});

void test("the fetch of a fork's commits holds the read-only token and no denylist, and the token is no argument", () => {
  const steps = forkSteps();
  assert.deepEqual(steps.at(-2)?.env, {
    ["GITHUB_TOKEN"]: "${{ github.token }}",
    ["HEAD_SHA"]: "${{ github.event.pull_request.head.sha }}",
  });
  assert.deepEqual(
    String(steps.at(-2)?.run)
      .trim()
      .split("\n")
      .slice(0, -1)
      .map((line) => line.trim().replace(/[= ].*$/u, "")),
    ["header", "GIT_CONFIG_COUNT"],
  );
  assert.doesNotMatch(String(steps.at(-2)?.run), /git [^\n]*GITHUB_TOKEN/u);
});

void test("scans a merge group from its base commit to its head, through the environment", () => {
  const jobs = requireRecord(
    requireRecord(parse(workflowSource("genericity.yml"))).jobs,
  );
  const steps = /** @type {Array<Record<string, unknown>>} */ (
    requireRecord(jobs.genericity).steps
  );
  const scan = steps.find(
    ({ name }) => name === "Scan the files and commits of the merge group",
  );
  assert.ok(scan);
  assert.equal(scan.if, "${{ github.event_name == 'merge_group' }}");
  assert.deepEqual(scan.env, {
    ["BASE_SHA"]: "${{ github.event.merge_group.base_sha }}",
    ["HEAD_SHA"]: "${{ github.event.merge_group.head_sha }}",
    ["MAIA_GEN_DENYLIST"]: "${{ secrets.MAIA_GEN_DENYLIST }}",
  });
  assert.equal(
    scan.run,
    'node scripts/quality/genericity.mjs --commits "$BASE_SHA..$HEAD_SHA"',
  );
});

void test("stops a release that cannot verify the denylist before it plans one", () => {
  const source = workflowSource("publish.yml");
  const jobs = requireRecord(requireRecord(parse(source)).jobs);
  const steps = /** @type {Array<Record<string, unknown>>} */ (
    requireRecord(jobs.plan).steps
  );
  const scan = steps.findIndex((step) =>
    String(step.run).includes("scripts/quality/genericity.mjs"),
  );
  const plan = steps.findIndex((step) =>
    String(step.run).includes("release-plan.mjs"),
  );
  assert.ok(scan > 0 && scan < plan, "the scan runs before the release plan");
  assert.deepEqual(steps[scan]?.env, {
    ["MAIA_GEN_DENYLIST"]: "${{ secrets.MAIA_GEN_DENYLIST }}",
  });
  assert.ok(!source.includes("--warn-unverified"));
});
