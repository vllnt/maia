import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { maximumStagedFileBytes } from "../hooks/staged-files/staged-guard.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import { runChangeGuard, titleVariable } from "./change-guard.mjs";

/** Token-shaped fixtures, built at runtime so this file holds none. */
const token = `ghp_${"a".repeat(36)}`;
const tokenLine = `export const token = "${token}";\n`;

/** @param {import("node:test").TestContext} context */
const createRepository = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-change-guard-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  return root;
};

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root }).trim();

/** Commits the files and returns the new commit's id. @param {string} root @param {Readonly<Record<string, string | Buffer>>} files @param {string} [subject] */
const commit = (root, files, subject = "chore: change files") => {
  Object.entries(files).forEach(([path, content]) => {
    writeFileSync(join(root, path), content);
  });
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--no-verify", "--message", subject]);
  return git(root, ["rev-parse", "HEAD"]);
};

/** @param {string} root @param {string} base */
const content = (root, base) =>
  runChangeGuard({
    arguments_: ["content", `--base=${base}`],
    environment: {},
    root,
  });

/** @param {string} root @param {Readonly<NodeJS.ProcessEnv>} [environment] */
const subject = (root, environment = {}) =>
  runChangeGuard({ arguments_: ["subject"], environment, root });

/** Whether a guard run passed. @param {Promise<{ passed: boolean }>} run */
const passes = async (run) => {
  const { passed } = await run;
  return passed;
};

void test("fails a token-shaped string that a change adds, without printing it", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["config.ts"]: "export const a = 1;\n" });
  commit(root, { ["config.ts"]: `export const a = 1;\n${tokenLine}` });
  const { lines, passed } = await content(root, base);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(0, 2), [
    "change-guard: Added lines and file sizes failed",
    "  config.ts:2 adds what looks like a GitHub token",
  ]);
  assert.match(lines.join("\n"), /Fix: remove it from the change's commits/u);
  assert.ok(!lines.join("\n").includes(token), "the token is never printed");
});

void test("passes the same string in a line the change leaves alone", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["fixture.mjs"]: tokenLine });
  commit(root, {
    ["fixture.mjs"]: `${tokenLine}export const other = 1;\n`,
    ["notes.md"]: "Plain notes.\n",
  });
  const { lines, passed } = await content(root, base);
  assert.equal(passed, true, lines.join("\n"));
  assert.match(lines.join("\n"), /^change-guard: .* passed in /u);
});

void test("reads every commit from the base to HEAD, and none before it", async (context) => {
  const root = createRepository(context);
  const first = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const second = commit(root, { ["a.ts"]: tokenLine });
  commit(root, { ["b.ts"]: "export {};\n" });
  const found = await content(root, first);
  assert.equal(found.passed, false);
  assert.ok(
    found.lines.includes("  a.ts:1 adds what looks like a GitHub token"),
  );
  assert.equal(await passes(content(root, second)), true);
});

void test("fails a file over 1 MiB and passes the lockfile at any size", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  commit(root, {
    ["large.bin"]: Buffer.alloc(maximumStagedFileBytes + 1),
    ["pnpm-lock.yaml"]: "x".repeat(maximumStagedFileBytes + 1),
    ["small.bin"]: Buffer.alloc(maximumStagedFileBytes),
  });
  const { lines, passed } = await content(root, base);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(1, 2), [
    "  large.bin is 1.0 MiB; keep files over 1 MiB (build output, recordings, archives) out of Git",
  ]);
  assert.equal(lines.length, 4, lines.join("\n"));
});

void test("a pull request's merge commit shows only the pull request's lines", async (context) => {
  const root = createRepository(context);
  commit(root, { ["a.ts"]: "export {};\n" });
  const trunk = git(root, ["branch", "--show-current"]);
  git(root, ["switch", "--quiet", "--create", "feature"]);
  commit(root, { ["feature.ts"]: "export {};\n" });
  git(root, ["switch", "--quiet", trunk]);
  commit(root, { ["trunk.ts"]: tokenLine });
  git(root, ["merge", "--quiet", "--no-ff", "--no-edit", "feature"]);
  assert.equal(await passes(content(root, "HEAD^1")), true);
  assert.equal(await passes(content(root, "HEAD^2")), false);
});

void test("fails closed on a base it cannot read", async (context) => {
  const root = createRepository(context);
  commit(root, { ["a.ts"]: "export {};\n" });
  await Promise.all(
    ["f".repeat(40), "missing", "--output=/tmp/x", ""].map((base) =>
      assert.rejects(content(root, base), /Usage|is not a commit/u, base),
    ),
  );
});

void test("rejects arguments it does not know", async (context) => {
  const root = createRepository(context);
  const run = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runChangeGuard({ arguments_, environment: {}, root });
  await Promise.all(
    [
      [],
      ["content"],
      ["subject", "--base", "HEAD"],
      ["content", "--base", "HEAD", "extra"],
      ["unknown"],
      ["identity"],
      ["subject", "--head", "HEAD"],
      ["content", "--base", "HEAD", "--head", "HEAD"],
    ].map((arguments_) => assert.rejects(run(arguments_), /Usage/u)),
  );
});

void test("checks the subject of HEAD, which is what a push to main holds", async (context) => {
  const root = createRepository(context);
  commit(root, { ["a.ts"]: "export {};\n" }, "update stuff");
  const bad = await subject(root, { ["GITHUB_EVENT_NAME"]: "push" });
  assert.equal(bad.passed, false);
  assert.deepEqual(bad.lines.slice(0, 2), [
    "change-guard: Subject that lands on main failed",
    '  subject "update stuff" is not a Conventional Commit',
  ]);
  assert.match(bad.lines.join("\n"), /Fix: edit the pull request title/u);
  commit(
    root,
    { ["b.ts"]: "export {};\n" },
    "feat(cli): add the status command",
  );
  assert.equal(
    await passes(subject(root, { ["GITHUB_EVENT_NAME"]: "merge_group" })),
    true,
  );
  assert.equal(await passes(subject(root)), true);
});

void test("checks the pull request title, not the commit that carries it", async (context) => {
  const root = createRepository(context);
  commit(root, { ["a.ts"]: "export {};\n" }, "Merge branch 'feature'");
  /** @param {string} [title] */
  const check = (title) =>
    subject(root, {
      ["GITHUB_EVENT_NAME"]: "pull_request",
      ...(title === undefined ? {} : { [titleVariable]: title }),
    });
  assert.equal(await passes(check("feat(cli): add the status command")), true);
  assert.equal(await passes(check("add the status command")), false);
  assert.equal(await passes(check("")), false, "an empty title");
  assert.equal(await passes(check()), false, "no title");
  const hash = await check("#12 fix the socket path");
  assert.equal(hash.passed, false, "Git would drop it as a comment");
  assert.match(hash.lines.join("\n"), /starts with #/u);
});

void test("keeps the subject in English", async (context) => {
  const root = createRepository(context);
  const word = ["fich", "ier"].join("");
  const { lines, passed } = await subject(root, {
    ["GITHUB_EVENT_NAME"]: "pull_request",
    [titleVariable]: `docs: describe the ${word} layout`,
  });
  assert.equal(passed, false);
  assert.match(lines.join("\n"), new RegExp(`French words: ${word}`, "u"));
});

/** Noreply addresses of a made-up account and bot, built so the tree holds no address. */
const noreply = ["1234567+octo-person", "users.noreply.github.com"].join("@");
const botNoreply = [
  "49699333+dependabot[bot]",
  "users.noreply.github.com",
].join("@");
const personal = ["user", "example.com"].join("@");

/**
 * Commits a file with `author` as author and `committer` as committer.
 * @param {string} root @param {Readonly<{ author: string; committer: string; message?: string }>} who
 */
const commitAs = (root, { author, committer, message = "chore: change" }) => {
  writeFileSync(join(root, "change.txt"), `${message} ${author}\n`);
  git(root, ["add", "--all"]);
  git(root, [
    "-c",
    `user.email=${committer}`,
    "commit",
    "--quiet",
    "--no-verify",
    `--author=Someone <${author}>`,
    "--message",
    message,
  ]);
  return git(root, ["rev-parse", "HEAD"]);
};

/** @param {string} root @param {string} base @param {string} [head] */
const identity = (root, base, head) =>
  runChangeGuard({
    arguments_: [
      "identity",
      `--base=${base}`,
      ...(head === undefined ? [] : [`--head=${head}`]),
    ],
    environment: {},
    root,
  });

void test("fails a commit whose author is not a GitHub noreply address, masked, and names the fix", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const bad = commitAs(root, { author: personal, committer: noreply });
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(0, 2), [
    "change-guard: Commit author, committer, trailer and message addresses failed",
    `  ${bad.slice(0, 8)} author u***@e***.com is not a GitHub noreply address`,
  ]);
  const text = lines.join("\n");
  assert.match(text, /git config user\.email <address>/u);
  assert.match(text, /git commit --amend --reset-author --no-edit/u);
  assert.match(
    text,
    new RegExp(`git rebase --exec .* ${base.slice(0, 8)} for several`, "u"),
  );
  assert.ok(!text.includes(personal), "the address is never printed");
});

void test("passes account and bot noreply addresses, and GitHub's own as committer", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  commitAs(root, { author: noreply, committer: noreply });
  commitAs(root, { author: botNoreply, committer: botNoreply });
  commitAs(root, {
    author: noreply,
    committer: ["noreply", "github.com"].join("@"),
    message: `chore: merge\n\nCo-authored-by: Bot <${botNoreply}>`,
  });
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, true, lines.join("\n"));
});

void test("fails a committer or a trailer that names a personal address, and GitHub's own as author", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const committer = commitAs(root, { author: noreply, committer: personal });
  const trailer = commitAs(root, {
    author: noreply,
    committer: noreply,
    message: `feat: pair\n\nCo-authored-by: Person <${personal}>`,
  });
  const web = commitAs(root, {
    author: ["noreply", "github.com"].join("@"),
    committer: noreply,
  });
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, false);
  assert.deepEqual(
    lines.slice(1, 4).toSorted(),
    [
      `  ${committer.slice(0, 8)} committer u***@e***.com is not a GitHub noreply address`,
      `  ${trailer.slice(0, 8)} co-authored-by u***@e***.com is not a GitHub noreply address (message line 3)`,
      `  ${web.slice(0, 8)} author n***@g***.com is not a GitHub noreply address`,
    ].toSorted(),
  );
});

void test("reads the commits from the base to the head it is given, and none outside them", async (context) => {
  const root = createRepository(context);
  const first = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const bad = commitAs(root, { author: personal, committer: personal });
  const good = commitAs(root, { author: noreply, committer: noreply });
  assert.equal(await passes(identity(root, bad)), true);
  assert.equal(await passes(identity(root, first, bad)), false);
  assert.equal(await passes(identity(root, first, good)), false);
  assert.equal(await passes(identity(root, good, good)), true);
  await assert.rejects(identity(root, first, "missing"), /is not a commit/u);
});

/** A made-up mailbox outside placeholder domains, built so the tree holds none. */
const mailbox = ["jane.doe", "corp-mail.com"].join("@");

[
  [
    "a trailer with a space before the colon",
    `Co-authored-by : Me <${mailbox}>`,
  ],
  ["an indented trailer", `  Co-authored-by: Me <${mailbox}>`],
  ["a trailer without angle brackets", `Co-authored-by: ${mailbox}`],
  ["a trailer the identity rules do not own", `Reported-by: Me <${mailbox}>`],
  ["body text", `ping me at ${mailbox}`],
].forEach(([place, line]) => {
  void test(`fails an address in the message, masked: ${String(place)}`, async (context) => {
    const root = createRepository(context);
    const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
    const bad = commitAs(root, {
      author: noreply,
      committer: noreply,
      message: `feat: pair\n\n${String(line)}`,
    });
    const { lines, passed } = await identity(root, base);
    assert.equal(passed, false);
    assert.deepEqual(lines.slice(1, 2), [
      `  ${bad.slice(0, 8)} message line 3 holds the address j***@c***.com`,
    ]);
    assert.ok(!lines.join("\n").includes(mailbox), "never printed");
  });
});

void test("passes a placeholder or noreply address in the message", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  commitAs(root, {
    author: noreply,
    committer: noreply,
    message: `docs: notes\n\nWrite to ${personal} or ${noreply}.`,
  });
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, true, lines.join("\n"));
});

void test("reads both sides of a merge commit in the range", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  git(root, ["switch", "--quiet", "--create", "side"]);
  const bad = commitAs(root, { author: personal, committer: noreply });
  git(root, ["switch", "--quiet", "-"]);
  git(root, [
    "-c",
    `user.email=${noreply}`,
    "merge",
    "--quiet",
    "--no-ff",
    "--no-edit",
    "side",
  ]);
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(1, 2), [
    `  ${bad.slice(0, 8)} author u***@e***.com is not a GitHub noreply address`,
  ]);
});

void test("reads a domain in any case: an uppercase noreply passes, an uppercase personal address fails", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const upper = noreply.replace(/@.*/u, "@USERS.NOREPLY.GITHUB.COM");
  commitAs(root, { author: upper, committer: upper });
  assert.equal(await passes(identity(root, base)), true);
  const bad = commitAs(root, {
    author: ["user", "EXAMPLE.COM"].join("@"),
    committer: upper,
  });
  const { lines } = await identity(root, base);
  assert.deepEqual(lines.slice(1, 2), [
    `  ${bad.slice(0, 8)} author u***@E***.COM is not a GitHub noreply address`,
  ]);
});

void test("fails a plus alias outside the noreply domain and an empty author address", async (context) => {
  const root = createRepository(context);
  const base = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const aliases = [
    ["octo-person+github", "corp-mail.com"].join("@"),
    ["1234567+octo-person", "noreply.github.com"].join("@"),
  ].map((author) => commitAs(root, { author, committer: noreply }));
  const empty = commitAs(root, { author: "", committer: noreply });
  const { lines, passed } = await identity(root, base);
  assert.equal(passed, false);
  assert.deepEqual(
    lines.slice(1, 4).toSorted(),
    [
      `  ${aliases[0]?.slice(0, 8) ?? ""} author o***@c***.com is not a GitHub noreply address`,
      `  ${aliases[1]?.slice(0, 8) ?? ""} author 1***@n***.com is not a GitHub noreply address`,
      `  ${empty.slice(0, 8)} author ***@***. is not a GitHub noreply address`,
    ].toSorted(),
  );
});

void test("after a force-push, reads the commits the new head adds, not the old head's", async (context) => {
  const root = createRepository(context);
  const first = commit(root, { ["readme.md"]: "Plain notes.\n" });
  const oldBad = commitAs(root, { author: personal, committer: personal });
  git(root, ["reset", "--quiet", "--hard", first]);
  const rewritten = commitAs(root, { author: noreply, committer: noreply });
  assert.equal(await passes(identity(root, oldBad, rewritten)), true);
  const oldGood = rewritten;
  git(root, ["reset", "--quiet", "--hard", first]);
  const newBad = commitAs(root, { author: personal, committer: noreply });
  const { lines, passed } = await identity(root, oldGood, newBad);
  assert.equal(passed, false);
  assert.deepEqual(lines.slice(1, 2), [
    `  ${newBad.slice(0, 8)} author u***@e***.com is not a GitHub noreply address`,
  ]);
});

/** The modules a file imports, by specifier. @param {string} source */
const importSpecifiers = (source) =>
  [...source.matchAll(/^import\b[^;]*?\bfrom\s+"([^"]+)";/gmsu)].map(
    ([, specifier = ""]) => specifier,
  );

/**
 * Every package or relative module reachable from `file` that is not a Node
 * built-in, with the module that imports it.
 * @param {string} file @param {ReadonlySet<string>} seen
 * @returns {ReadonlyArray<string>}
 */
const nonBuiltinImports = (file, seen = new Set()) =>
  importSpecifiers(readFileSync(file, "utf8")).flatMap((specifier) => {
    if (specifier.startsWith("node:")) return [];
    if (!specifier.startsWith(".")) return [`${file} imports ${specifier}`];
    const target = resolve(dirname(file), specifier);
    return seen.has(target)
      ? []
      : nonBuiltinImports(target, new Set([...seen, file, target]));
  });

void test("imports no package, so a job that installs none can run it", () => {
  assert.deepEqual(
    nonBuiltinImports(
      fileURLToPath(new URL("change-guard.mjs", import.meta.url)),
    ),
    [],
  );
});
