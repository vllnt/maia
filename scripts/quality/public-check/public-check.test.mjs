import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import process, { env } from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { secretScannerVersion } from "../../hooks/secret-scan.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import { addressCheckExcept, reviewedBlobs } from "./checks.mjs";
import { scanHistory } from "./history.mjs";
import {
  dependencyBotSignOff,
  isPlaceholderAddress,
  maskAddress,
} from "./identity.mjs";
import {
  formatReport,
  formatWorkList,
  runPublicCheck,
} from "./public-check.mjs";

/**
 * Made-up values: no term, address or token belongs to anyone. This file
 * builds each address outside placeholder domains from its parts, so it
 * holds none.
 */
const term = "node-zeta-private";
const owner = "1+owner@users.noreply.github.com";
/** @param {string} local */
const madeUp = (local) => [local, "corp-mail.com"].join("@");
const personal = madeUp("jane.doe");
const token = `token = ${"a1B2".repeat(8)}`;

const script = fileURLToPath(new URL("public-check.mjs", import.meta.url));

/** @param {import("node:test").TestContext} context */
const temporaryDirectory = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-public-check-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

const mitLicence = [
  "MIT License",
  "",
  "Copyright (c) 2026 Fixture",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy",
  "",
].join("\n");

const guard =
  "    if: ${{ github.event.pull_request.head.repo.full_name == github.repository }}\n";

const guardedWorkflow = [
  "on:",
  "  pull_request:",
  "jobs:",
  "  build:",
  `${guard}    runs-on: own-runner`,
  "  lint:",
  "    runs-on: ubuntu-latest",
  "",
].join("\n");

/** The files of a repository that passes every check. */
const cleanFiles = {
  [".github/workflows/ci.yml"]: guardedWorkflow,
  [".gitleaks.toml"]: 'title = "fixture"\n',
  [".mailmap"]: `Owner <${owner}>\n`,
  ["LICENSE"]: mitLicence,
  ["package.json"]:
    '{ "name": "fixture", "license": "MIT", "dependencies": { "@fixture/sdk": "1.0.0" } }\n',
  ["README.md"]: "Write to someone@example.com or ops@host.invalid.\n",
};

/**
 * Commits `files` with `message`; `extra` holds more `git commit` arguments.
 * @param {string} root
 * @param {Readonly<{ extra?: ReadonlyArray<string>; files: Readonly<Record<string, string | Uint8Array>>; message: string }>} change
 */
const commit = (root, { extra = [], files, message }) => {
  Object.entries(files).forEach(([name, content]) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  });
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--message", message, ...extra],
    cwd: root,
  });
};

/**
 * A repository whose main branch passes every check; `side` puts one more
 * commit on a branch of its own, so the history alone holds it.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ extra?: ReadonlyArray<string>; files?: Readonly<Record<string, string | Uint8Array>>; message?: string }>} [side]
 */
const fixture = (context, side) => {
  const root = temporaryDirectory(context);
  initializeFixtureRepository(root);
  runIsolatedGit({ arguments: ["config", "user.email", owner], cwd: root });
  runIsolatedGit({
    arguments: ["checkout", "--quiet", "-b", "main"],
    cwd: root,
  });
  commit(root, { files: cleanFiles, message: "feat: start" });
  if (side !== undefined) {
    runIsolatedGit({
      arguments: ["checkout", "--quiet", "-b", "side"],
      cwd: root,
    });
    commit(root, {
      extra: side.extra,
      files: side.files ?? { ["notes.txt"]: "more\n" },
      message: side.message ?? "docs: notes",
    });
    runIsolatedGit({ arguments: ["checkout", "--quiet", "main"], cwd: root });
  }
  return root;
};

/** A stand-in scanner: it reads a planted token from every ref, as the pinned scanner would. */
const scannerScript = [
  "#!/bin/sh",
  `if [ "$1" = version ]; then echo '${secretScannerVersion}'; exit 0; fi`,
  'previous=""; for argument in "$@"; do [ "$previous" = --report-path ] && report="$argument"; previous="$argument"; source="$argument"; done',
  'file=$(git -C "$source" log --all --format= --name-only -G "token = [A-Za-z0-9]{32}" | head -n 1)',
  'if [ -n "$file" ]; then',
  `  printf '[{"File":"%s","StartLine":1,"RuleID":"generic-api-key","Commit":"%s"}]' "$file" "$(git -C "$source" rev-parse side)" > "$report"; exit 1`,
  "fi",
  "printf '[]' > \"$report\"",
  "",
].join("\n");

/** The hosted settings of a public repository configured for the flip. */
const publicSettings = {
  description: "A primitive-first operating system",
  private: false,
  ["security_and_analysis"]: {
    ["secret_scanning"]: { status: "enabled" },
    ["secret_scanning_push_protection"]: { status: "enabled" },
  },
  topics: ["agents", "operating-system"],
};

const approvedForks = {
  body: { ["approval_policy"]: "all_external_contributors" },
  status: 200,
};

/**
 * @param {Readonly<{ approval?: Readonly<{ body: unknown; status: number }>; settings?: unknown }>} answers
 * @returns {import("./hosted.mjs").ReadApi}
 */
const stubApi =
  ({ approval = approvedForks, settings = publicSettings }) =>
  (path) =>
    path.endsWith("/fork-pr-contributor-approval")
      ? approval
      : { body: settings, status: 200 };

/** @param {import("node:test").TestContext} context @param {ReadonlyArray<string>} [entries] */
const confirmationsFile = (context, entries = ["R1", "R2", "O1", "O2"]) => {
  const file = join(temporaryDirectory(context), "confirmations.json");
  const confirmed = { by: "owner", date: "2026-11-29", note: "done" };
  writeFileSync(
    file,
    JSON.stringify(Object.fromEntries(entries.map((id) => [id, confirmed]))),
  );
  return file;
};

/** @param {import("node:test").TestContext} context */
const binDirectory = (context) => {
  const directory = temporaryDirectory(context);
  writeFileSync(join(directory, "gitleaks"), scannerScript, { mode: 0o755 });
  return directory;
};

/**
 * @param {import("node:test").TestContext} context @param {string} gitDirectory
 * @param {Partial<import("./public-check.mjs").Options>} [overrides]
 */
const run = (context, gitDirectory, overrides = {}) =>
  runPublicCheck({
    api: stubApi({}),
    confirmations: confirmationsFile(context),
    environment: { ["MAIA_GEN_DENYLIST"]: term },
    gitDirectory,
    repository: "fixture/repo",
    scanner: join(binDirectory(context), "gitleaks"),
    ...overrides,
  });

/** @param {import("./public-check.mjs").Report} report @param {string} id */
const result = (report, id) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, id);
  return found;
};

/** @param {import("./public-check.mjs").Report} report */
const failedIds = (report) =>
  report.checks.filter(({ ok }) => !ok).map(({ id }) => id);

/** @param {import("./public-check.mjs").Report} report */
const printed = (report) => formatReport(report).join("\n");

void test("a clean repository passes every check", async (context) => {
  const report = await run(context, fixture(context));
  assert.deepEqual(failedIds(report), []);
  assert.equal(report.ok, true);
  assert.deepEqual(report.scanned, {
    blobs: 6,
    commits: 1,
    references: 1,
    tags: 0,
  });
  assert.equal(result(report, "identity").counts["author: mailmap"], 1);
  assert.equal(result(report, "hosted").counts.workflows, 1);
  assert.deepEqual(report.workList, []);
});

void test("a planted personal address fails, named by blob and path, and prints masked", async (context) => {
  const root = fixture(context, {
    files: { ["docs/contact.md"]: `Mail ${personal}\n` },
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["addresses"]);
  assert.match(
    printed(report),
    /addresses: blob [0-9a-f]{12} \(docs\/contact\.md\) line 1: holds the address j\*\*\*@c\*\*\*\.com\. Fix: /u,
  );
  assert.ok(!printed(report).includes(personal), "the address never prints");
});

void test("an address passes or fails by domain kind and path class", async (context) => {
  const root = fixture(context, {
    extra: ["--author", `Jane <${personal}>`],
    files: {
      ["docs/contact.md"]: `Mail ${madeUp("sales")}\n`,
      ["docs/hosts.md"]: `Point it at x@${["db", "internal"].join(".")}.\n`,
      ["src/mail.test.mjs"]: `const from = "${madeUp("a")}";\nconst author = "${personal}";\n`,
    },
  });
  const report = await run(context, root);
  assert.deepEqual(
    result(report, "addresses")
      .findings.map(({ where }) => where.replace(/blob [0-9a-f]{12}/u, "blob"))
      .toSorted((left, right) => left.localeCompare(right)),
    ["blob (docs/contact.md) line 1", "blob (src/mail.test.mjs) line 2"],
  );
  [
    ["y", "nas", "local"],
    ["z", "router", "lan"],
    ["w", "box", "home", "arpa"],
  ].forEach(([user, ...labels]) => {
    const address = `${String(user)}@${labels.join(".")}`;
    assert.equal(isPlaceholderAddress(address), true, address);
  });
});

void test("an address in a commit message fails with the commit and its ref", async (context) => {
  const root = fixture(context, {
    message: `docs: notes\n\nAsk ${personal} first.`,
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["addresses"]);
  assert.match(
    printed(report),
    /addresses: commit [0-9a-f]{12} \(side\) message line 3: holds the address j\*\*\*@c\*\*\*\.com/u,
  );
});

void test("a planted secret-shaped string fails the secret check", async (context) => {
  const root = fixture(context, { files: { ["config.env"]: `${token}\n` } });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["secrets"]);
  assert.match(
    printed(report),
    /secrets: history: config\.env:1 adds what the secret scanner reads as a secret \(rule generic-api-key, commit [0-9a-f]{8}\)\. Fix: /u,
  );
});

void test("a missing scanner leaves the secret check unverified, which fails", async (context) => {
  const report = await run(context, fixture(context), {
    scanner: join(temporaryDirectory(context), "none"),
  });
  assert.deepEqual(failedIds(report), ["secrets"]);
  assert.ok(
    printed(report).includes(
      `unverified: gitleaks ${secretScannerVersion} is not on PATH`,
    ),
  );
});

void test("a private term in a commit message on a branch fails and joins the work list; the term never prints", async (context) => {
  const root = fixture(context, { message: `chore: move the ${term} notes` });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["terms"]);
  assert.match(
    printed(report),
    /terms: commit [0-9a-f]{12} \(side\) message: holds a private term \(line 1\)\. Fix: /u,
  );
  const side = runIsolatedGit({
    arguments: ["rev-parse", "side"],
    cwd: root,
  }).trim();
  assert.deepEqual(formatWorkList(report), [`commit\t${side}\t1\t-`]);
  assert.ok(
    !printed(report).toLowerCase().includes(term),
    "the term never prints",
  );
});

void test("a private term in a blob, a file name and a ref name each join the work list", async (context) => {
  const root = fixture(context, {
    files: {
      [`docs/${term}.md`]: "Intro\n",
      ["docs/guide.md"]: `Intro\nRun it on ${term.toUpperCase()}.\n`,
    },
  });
  runIsolatedGit({ arguments: ["branch", `wip/${term}`, "side"], cwd: root });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["terms"]);
  const kinds = report.workList.map(
    ({ kind, lines, path }) => `${kind} ${lines.join(",")} ${path}`,
  );
  assert.deepEqual(kinds.sort(), [
    "blob 2 docs/guide.md",
    "ref  ",
    "tree  docs",
  ]);
  assert.ok(!formatWorkList(report).join("\n").toLowerCase().includes(term));
});

void test("a private term at HEAD fails as a tree hit, by path and line", async (context) => {
  const root = fixture(context);
  commit(root, {
    files: { ["docs/guide.md"]: `Intro\nRun it on ${term}.\n` },
    message: "docs: guide",
  });
  const report = await run(context, root);
  assert.equal(result(report, "terms").counts.treeHits, 1);
  assert.match(
    printed(report),
    /terms: docs\/guide\.md:2: holds a private term\. Fix: /u,
  );
});

void test("a hit that a pull request ref alone reaches turns the gate red, apart from the work list", async (context) => {
  const root = fixture(context, { message: `chore: ${term}` });
  const side = runIsolatedGit({
    arguments: ["rev-parse", "side"],
    cwd: root,
  }).trim();
  runIsolatedGit({
    arguments: ["update-ref", "refs/pull/1/head", side],
    cwd: root,
  });
  runIsolatedGit({ arguments: ["branch", "--quiet", "-D", "side"], cwd: root });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["terms"]);
  assert.equal(report.ok, false);
  assert.equal(result(report, "terms").counts.pullRequestRefOnlyHits, 1);
  assert.match(
    printed(report),
    /terms: commit [0-9a-f]{12} \(pull\/1\/head\) message: holds a private term \(line 1\), reachable only from a pull request ref\. Fix: GitHub Support purges the cached pull refs \(PUB-3\), then rerun/u,
  );
  assert.deepEqual(report.workList, []);
});

void test("no term list leaves the term check unverified, which fails", async (context) => {
  const report = await run(context, fixture(context), { environment: {} });
  assert.deepEqual(failedIds(report), ["terms"]);
  assert.match(printed(report), /terms: term list: unverified: /u);
});

void test("an unlisted author fails, masked, with the commit that carries it", async (context) => {
  const root = fixture(context, { extra: ["--author", `Jane <${personal}>`] });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["identity"]);
  assert.match(
    printed(report),
    /identity: commit [0-9a-f]{12} \(side\): author address j\*\*\*@c\*\*\*\.com is not allowed \(1 time\(s\)\)/u,
  );
});

void test("a dependency bot sign-off is allowed; another trailer is not", async (context) => {
  const allowed = fixture(context, {
    message: `chore: bump\n\nSigned-off-by: dependabot[bot] <${dependencyBotSignOff}>`,
  });
  assert.deepEqual(failedIds(await run(context, allowed)), []);
  const other = fixture(context, {
    message: `chore: pair\n\nCo-authored-by: Jane <${personal}>`,
  });
  assert.deepEqual(failedIds(await run(context, other)), ["identity"]);
});

/** A private repository: scanning off, push protection and fork approval not shown. */
const privateSettings = {
  ...publicSettings,
  private: true,
  ["security_and_analysis"]: { ["secret_scanning"]: { status: "disabled" } },
};
const refusedApproval = {
  body: { message: "Validation Failed" },
  status: 422,
};

void test("hosted settings the API refuses while private are unverifiable, which fails", async (context) => {
  const report = await run(context, fixture(context), {
    api: stubApi({ approval: refusedApproval, settings: privateSettings }),
  });
  assert.deepEqual(failedIds(report), ["hosted"]);
  assert.deepEqual(
    result(report, "hosted").findings.map(({ problem }) => problem),
    [
      "secret scanning is disabled",
      "push protection: unverifiable while private",
      "fork pull request approval: unverifiable while private",
    ],
  );
});

void test("pre-flip on a private repository lists the public-only settings as after the flip and passes", async (context) => {
  const report = await run(context, fixture(context), {
    api: stubApi({ approval: refusedApproval, settings: privateSettings }),
    preFlip: true,
  });
  assert.deepEqual(failedIds(report), []);
  assert.equal(report.ok, true);
  const lines = formatReport(report);
  assert.deepEqual(
    lines.filter((line) => line.includes("after the flip")),
    [
      "  hosted: after the flip: repository fixture/repo: secret scanning is disabled. Then: the owner turns on secret scanning in the repository's security settings",
      "  hosted: after the flip: repository fixture/repo: push protection: unverifiable while private. Then: the owner turns on push protection in the repository's security settings",
      "  hosted: after the flip: repository fixture/repo: fork pull request approval: unverifiable while private. Then: the owner sets Actions approval for fork pull requests to every outside contributor",
    ],
  );
  assert.ok(
    lines.includes(
      "PUB-1 hosted: pass (forkJobs 0, workflows 1, afterFlip 3, findings 0)",
    ),
  );
  assert.deepEqual(lines.slice(-2), [
    "PUB-1 pre-flip: 3 public-only settings wait for the flip; turn them on right after it",
    "PUB-1 ok: every check passed; the repository may go public",
  ]);
});

void test("a public-only setting off fails on a public repository, or one of unknown visibility, even with pre-flip", async (context) => {
  const root = fixture(context);
  const off = {
    ...publicSettings,
    ["security_and_analysis"]: {
      ["secret_scanning"]: { status: "enabled" },
      ["secret_scanning_push_protection"]: { status: "disabled" },
    },
  };
  const reports = [
    await run(context, root, { api: stubApi({ settings: off }) }),
    await run(context, root, {
      api: stubApi({ settings: off }),
      preFlip: true,
    }),
    await run(context, root, {
      api: stubApi({ settings: { ...off, private: undefined } }),
      preFlip: true,
    }),
  ];
  reports.forEach((report) => {
    const hosted = result(report, "hosted");
    assert.deepEqual(failedIds(report), ["hosted"]);
    assert.deepEqual(hosted.afterFlip, []);
    assert.deepEqual(
      hosted.findings.map(({ problem }) => problem),
      ["push protection is disabled"],
    );
  });
});

void test("a term in the description or a topic, a weak approval and a fork job on our runner fail", async (context) => {
  const root = fixture(context);
  commit(root, {
    files: { [".github/workflows/ci.yml"]: guardedWorkflow.replace(guard, "") },
    message: "ci: open",
  });
  const settings = {
    ...publicSettings,
    description: `Runs on ${term}`,
    topics: ["agents", term],
  };
  const approval = {
    body: { ["approval_policy"]: "first_time_contributors" },
    status: 200,
  };
  const report = await run(context, root, {
    api: stubApi({ approval, settings }),
  });
  assert.deepEqual(
    result(report, "hosted").findings.map(
      ({ problem, where }) => `${where}: ${problem}`,
    ),
    [
      "repository fixture/repo description: the description names a private term or third party",
      "repository fixture/repo topic 2 of 2: the topic names a private term or third party",
      "repository fixture/repo: fork pull requests need approval for first_time_contributors alone",
      '.github/workflows/ci.yml: a pull_request event from a fork can start job "build" on own-runner, which GitHub does not host',
    ],
  );
});

void test("a manifest without the MIT licence fails, named by its path", async (context) => {
  const root = fixture(context);
  commit(root, {
    files: { ["packages/tool/package.json"]: '{ "name": "tool" }\n' },
    message: "feat: tool",
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["licence"]);
  assert.match(
    printed(report),
    /licence: packages\/tool\/package\.json: has license "none"\. Fix: set "license": "MIT"/u,
  );
});

void test("confirmations fail when missing, incomplete or inside a repository", async (context) => {
  const root = fixture(context);
  const none = await run(context, root, { confirmations: undefined });
  assert.deepEqual(failedIds(none), ["confirmations"]);
  const partial = await run(context, root, {
    confirmations: confirmationsFile(context, ["R1", "R2", "O1"]),
  });
  assert.deepEqual(
    result(partial, "confirmations").findings.map(
      ({ problem, where }) => `${where} ${problem}`,
    ),
    ["O2 is missing"],
  );
  writeFileSync(join(root, "confirmations.json"), "{}");
  const inside = await run(context, root, {
    confirmations: join(root, "confirmations.json"),
  });
  assert.match(
    printed(inside),
    /confirmations: --confirmations: the confirmations file sits in a repository/u,
  );
});

void test("GitHub's own service addresses may stay in any file; another mailbox at its domain may not", async (context) => {
  assert.equal(isPlaceholderAddress(dependencyBotSignOff), true);
  assert.equal(isPlaceholderAddress("NoReply@GitHub.com"), true);
  const other = ["sales", "github.com"].join("@");
  assert.equal(isPlaceholderAddress(other), false);
  const root = fixture(context, {
    files: {
      ["docs/bots.md"]: `Sign-off <${dependencyBotSignOff}>, merges <noreply@github.com>.\n`,
    },
  });
  assert.deepEqual(failedIds(await run(context, root)), []);
  const failing = fixture(context, {
    files: { ["docs/bots.md"]: `Write to ${other}.\n` },
  });
  assert.deepEqual(failedIds(await run(context, failing)), ["addresses"]);
});

void test("placeholder and noreply addresses may stay; masking keeps one letter of each side", () => {
  [
    "a@example.com",
    "b@mail.example.org",
    "c@host.invalid",
    "d@unit.test",
    "e@localhost.localhost",
    "1+f@users.noreply.github.com",
    "noreply@github.com",
    madeUp("no-reply"),
    "dev@vendor.example",
    "git@github.com",
    "user@1000.service",
    "icon@2x.png",
  ].forEach((address) => {
    assert.equal(isPlaceholderAddress(address), true, address);
  });
  assert.equal(isPlaceholderAddress(personal), false);
  assert.equal(maskAddress(personal), "j***@c***.com");
});

void test("a patch, diff or tarball file name names no mailbox", () => {
  ["query-string@7.1.3.patch", "other@1.0.0.diff", "archive@2.0.tgz"].forEach(
    (name) => {
      assert.equal(isPlaceholderAddress(name), true, name);
    },
  );
});

void test("the pnpm patch entries pass the address check", async (context) => {
  const root = fixture(context, {
    files: {
      ["pnpm-workspace.yaml"]: [
        "patchedDependencies:",
        "  query-string@7.1.3: patches/query-string@7.1.3.patch",
        "  '@scope/pkg@1.2.3': patches/@scope__pkg@1.2.3.patch",
        "",
      ].join("\n"),
    },
  });
  assert.deepEqual(failedIds(await run(context, root)), []);
});

void test("a real address stays flagged next to a path, a version-like label or capitals", async (context) => {
  const root = fixture(context, {
    files: {
      ["docs/digits.md"]: "Mail jane@1.1-mail.com\n",
      ["docs/path.md"]: "See patches/jane.doe@acme-corp.com\n",
      ["docs/upper.md"]: "Mail Jane.Doe@Acme-Corp.COM\n",
    },
  });
  const report = await run(context, root);
  assert.deepEqual(
    result(report, "addresses")
      .findings.map(({ where }) => where.replace(/blob [0-9a-f]{12}/u, "blob"))
      .toSorted((left, right) => left.localeCompare(right)),
    [
      "blob (docs/digits.md) line 1",
      "blob (docs/path.md) line 1",
      "blob (docs/upper.md) line 1",
    ],
  );
});

/**
 * A PNG-like blob: the signature, NUL filler, then `inside`, as the
 * compressed pixels of an image hold their bytes.
 * @param {string} inside
 */
const pngLike = (inside) =>
  Buffer.concat([
    Buffer.from("\u0089PNG\r\n\u001A\n", "latin1"),
    Buffer.alloc(16),
    Buffer.from(inside, "latin1"),
    Buffer.alloc(16),
  ]);

void test("a real-looking address inside a binary blob still fails, and prints masked", async (context) => {
  const root = fixture(context, {
    files: { [".pr-shots/1/screen.png"]: pngLike(`Author ${personal} `) },
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["addresses"]);
  assert.match(
    printed(report),
    /addresses: blob [0-9a-f]{12} \(\.pr-shots\/1\/screen\.png\) line \d+: holds the address j\*\*\*@c\*\*\*\.com\. Fix: /u,
  );
  assert.ok(!printed(report).includes(personal), "the address never prints");
});

/** The domain of a random-looking run, as the reviewed screenshot holds one. */
const lookalikeDomain = "Z.qdX";

void test("short and odd addresses inside a binary blob still fail, as in text", async (context) => {
  // A one-character local part, a one-character label, the shape of the
  // random run in the reviewed screenshot, and a top-level domain that no
  // list holds: the pattern reads each one, with no filter.
  const shapes = [
    ["k", "corp-mail.com"].join("@"),
    ["jane.doe", "z.com"].join("@"),
    ["k", lookalikeDomain].join("@"),
    ["jane.doe", "corp-mail.qdx"].join("@"),
  ];
  const root = fixture(context, {
    files: { ["shots/screen.png"]: pngLike(shapes.join("\0")) },
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["addresses"]);
  assert.equal(result(report, "addresses").counts.hits, shapes.length);
});

/** @param {string} root @param {string} path */
const blobAt = (root, path) =>
  runIsolatedGit({
    arguments: ["rev-parse", `side:${path}`],
    cwd: root,
  }).trim();

/**
 * Two PNG-like blobs of one shape and different bytes, on a branch of a
 * fixture repository: the repository, and each blob's ID.
 * @param {import("node:test").TestContext} context
 */
const lookalikePair = (context) => {
  const lookalike = ["k", lookalikeDomain].join("@");
  const root = fixture(context, {
    files: {
      ["shots/one.png"]: pngLike(lookalike),
      ["shots/two.png"]: pngLike(`${lookalike} `),
    },
  });
  return {
    one: blobAt(root, "shots/one.png"),
    root,
    two: blobAt(root, "shots/two.png"),
  };
};

/** A term finder that finds none: these tests read addresses. */
const noTerms = () => [];

const noName = () => "";

/** A namer that names no commit: the lookalike blobs sit in the tree. */
const noNames = () => noName;

/** @param {string} path */
const pathAsIs = (path) => path;

/**
 * What the address check names, in sorted order and without line numbers,
 * when `reviewed` holds these blob IDs.
 * @param {string} root @param {ReadonlyArray<string>} reviewed
 */
const namedWhen = async (root, reviewed) => {
  const history = await scanHistory({
    findTerms: noTerms,
    gitDirectory: root,
    skipTermsAt: "",
  });
  return addressCheckExcept(new Set(reviewed))(history, noNames, pathAsIs)
    .findings.map(({ where }) => where.replace(/ line \d+$/u, ""))
    .toSorted((left, right) => left.localeCompare(right));
};

/** How the check names a lookalike blob. @param {string} id @param {string} path */
const named = (id, path) => `blob ${id.slice(0, 12)} (${path})`;

void test("a blob reviewed by its full ID passes; a blob of the same shape and other bytes still fails", async (context) => {
  const { one, root, two } = lookalikePair(context);
  assert.deepEqual(await namedWhen(root, [one]), [named(two, "shots/two.png")]);
});

void test("with no blob reviewed, both blobs of that shape fail", async (context) => {
  const { one, root, two } = lookalikePair(context);
  assert.deepEqual(
    await namedWhen(root, []),
    [named(one, "shots/one.png"), named(two, "shots/two.png")].toSorted(),
  );
});

void test("a short or near-miss blob ID exempts nothing", async (context) => {
  const { one, root } = lookalikePair(context);
  const nearMiss = `${one.slice(0, 39)}${one.endsWith("0") ? "1" : "0"}`;
  const findings = await namedWhen(root, [one.slice(0, 12), nearMiss]);
  assert.equal(findings.length, 2);
});

void test("the shipped list holds the one reviewed screenshot, by full blob ID", () => {
  assert.deepEqual(
    [...reviewedBlobs],
    ["108f572fbd53b6989c2c71a8fef7f393ee0331e4"],
  );
});

/** A stand-in `gh` that answers GET with the settings of a public repository. */
const ghScript = [
  "#!/bin/sh",
  'for argument in "$@"; do path="$argument"; done',
  "printf 'HTTP/2.0 200 OK\\r\\n\\r\\n'",
  `case "$path" in *fork-pr-contributor-approval) printf '%s' '${JSON.stringify(approvedForks.body)}' ;; *) printf '%s' '${JSON.stringify(publicSettings)}' ;; esac`,
  "",
].join("\n");

/**
 * The command line, with a stand-in `gh` and scanner first on PATH.
 * @param {import("node:test").TestContext} context @param {string} gitDirectory
 * @param {ReadonlyArray<string>} arguments_
 */
const runCommandLine = (context, gitDirectory, arguments_) => {
  const bin = binDirectory(context);
  writeFileSync(join(bin, "gh"), ghScript, { mode: 0o755 });
  const confirmations = confirmationsFile(context);
  return spawnSync(
    process.execPath,
    [
      script,
      "--git-dir",
      gitDirectory,
      "--repository",
      "fixture/repo",
      "--confirmations",
      confirmations,
      ...arguments_,
    ],
    {
      encoding: "utf8",
      env: {
        ...env,
        ["MAIA_GEN_DENYLIST"]: term,
        ["PATH"]: `${bin}${delimiter}${env.PATH ?? ""}`,
      },
    },
  );
};

void test("the command exits 0 on a clean repository", (context) => {
  const clean = runCommandLine(context, fixture(context), []);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /PUB-1 ok: every check passed/u);
});

void test("the command takes --pre-flip, and a public repository then gets the normal run", (context) => {
  const preFlip = runCommandLine(context, fixture(context), ["--pre-flip"]);
  assert.equal(preFlip.status, 0, preFlip.stderr);
  assert.match(preFlip.stdout, /PUB-1 ok: every check passed/u);
  assert.doesNotMatch(preFlip.stdout, /after the flip|PUB-1 pre-flip/u);
});

void test("the command exits 1 with a JSON report on a seeded repository", (context) => {
  const seeded = fixture(context, {
    extra: ["--author", `Jane <${personal}>`],
    files: { ["config.env"]: `${token}\n` },
  });
  const failed = runCommandLine(context, seeded, ["--json"]);
  assert.equal(failed.status, 1, failed.stderr);
  /** @type {{ checks: ReadonlyArray<{ id: string; ok: boolean }>; ok: boolean }} */
  const report = JSON.parse(failed.stdout);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.checks.filter(({ ok }) => !ok).map(({ id }) => id),
    ["identity", "secrets"],
  );
  assert.ok(!failed.stdout.includes(personal));
});

void test("--list prints the work list and exits 1 while it holds an item", (context) => {
  const listed = runCommandLine(
    context,
    fixture(context, { message: `chore: ${term}` }),
    ["--list"],
  );
  assert.equal(listed.status, 1, listed.stderr);
  assert.match(listed.stdout, /^commit\t[0-9a-f]{40}\t1\t-\n$/u);
});

void test("a secret in a file whose name holds a private term prints no term, in text or JSON", async (context) => {
  const root = fixture(context, {
    files: { [`config/${term}.env`]: `${token}\n` },
  });
  const report = await run(context, root);
  assert.deepEqual(failedIds(report), ["secrets", "terms"]);
  assert.match(
    printed(report),
    /secrets: history: a path that holds a private term:1 adds what the secret scanner reads as a secret/u,
  );
  assert.ok(!printed(report).toLowerCase().includes(term), "text output");
  const json = runCommandLine(context, root, ["--json"]);
  assert.equal(json.status, 1, json.stderr);
  assert.ok(json.stdout.includes("a path that holds a private term:1"));
  assert.ok(!json.stdout.toLowerCase().includes(term), "JSON output");
});
