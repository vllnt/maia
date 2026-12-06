import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { checkChangelog, releaseNotes, renderChangelog } from "./changelog.mjs";

const script = fileURLToPath(new URL("changelog.mjs", import.meta.url));
const fixture = (/** @type {string} */ name) =>
  readFileSync(
    fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)),
    "utf8",
  );
const main = readFileSync(
  fileURLToPath(new URL("../../CHANGELOG.md", import.meta.url)),
  "utf8",
);
const pulls = /** @type {Array<{ number: number; title: string }>} */ (
  JSON.parse(fixture("changelog-pulls.json"))
);
const rendered = fixture("changelog-canary-65.md");
const directory = mkdtempSync(join(tmpdir(), "changelog-test-"));

after(() => {
  rmSync(directory, { force: true, recursive: true });
});

const repository = "https://github.com/vllnt/maia";
/** @param {string} body the lines between the preamble and the links @param {string[]} links */
const changelog = (body, links) =>
  `# Changelog\n\nPreamble.\n\n## [Unreleased]\n\n${body}\n${links.join("\n")}\n`;
const goodLinks = [
  `[Unreleased]: ${repository}/compare/v0.1.0-canary.7...HEAD`,
  `[0.1.0-canary.7]: ${repository}/compare/v0.1.0-canary.6...v0.1.0-canary.7`,
];
const release = "## [0.1.0-canary.7] - 2026-11-19\n\n### Added\n\n- a (#1)\n";

/** @param {string} text @param {number} line @param {RegExp} message */
const fails = (text, line, message) => {
  const found = checkChangelog(text).find((problem) => problem.line === line);
  assert.match(found?.message ?? "no finding on that line", message);
};

void test("the committed changelog and a rendered one pass the check", () => {
  assert.deepEqual(checkChangelog(main), []);
  assert.deepEqual(checkChangelog(rendered, { newest: "0.1.0-canary.65" }), []);
  assert.deepEqual(checkChangelog(changelog(release, goodLinks)), []);
});

void test("fails a heading that is not the canary form, a bad date or a version that does not descend", () => {
  const links = [...goodLinks, "[0.1.0-canary.7]: x"];
  fails(changelog("## [0.1.0-canary.7] 2026-11-19\n", links), 7, /Malformed/u);
  fails(changelog("## [1.0.0] - 2026-11-19\n", links), 7, /Malformed/u);
  fails(changelog("## [0.1.0-canary.7] - 2026-13-45\n", links), 7, /no date/u);
  const lower = `${release}\n## [0.1.0-canary.8] - 2026-11-19\n\n### Fixed\n\n- b (#2)\n`;
  fails(changelog(lower, links), 13, /must be lower than 0\.1\.0-canary\.7/u);
});

void test("fails an Unreleased that is missing, later than a release or not empty", () => {
  fails("# Changelog\n\nPreamble.\n", 4, /Missing/u);
  const late = `# Changelog\n\n${release}\n## [Unreleased]\n`;
  fails(late, 3, /comes first/u);
  fails(late, 9, /comes first/u);
  fails(changelog("- b (#2)\n", goodLinks), 7, /stays empty/u);
  fails(
    changelog("x\n", goodLinks).replace("# Changelog", "Changelog"),
    1,
    /Start with/u,
  );
});

void test("fails a heading without a compare link, a wrong link and a link without a heading", () => {
  const body = `${release}\n## [0.1.0-canary.6] - 2026-11-18\n\n### Fixed\n\n- b (#2)\n`;
  const missing = changelog(body, goodLinks);
  fails(missing, 13, /\[0\.1\.0-canary\.6\] is missing/u);
  fails(
    changelog(release, [goodLinks[0] ?? ""]),
    7,
    /\[0\.1\.0-canary\.7\] is missing/u,
  );
  const wrong = [
    goodLinks[0] ?? "",
    `[0.1.0-canary.7]: ${repository}/compare/v0.1.0-canary.6...v0.1.0-canary.8`,
  ];
  fails(changelog(release, wrong), 7, /\[0\.1\.0-canary\.7\] is missing/u);
  fails(
    changelog(release, [...goodLinks, "[0.1.0-canary.1]: x"]),
    15,
    /no heading/u,
  );
  fails(
    changelog(release, [...goodLinks].reverse()),
    5,
    /\[Unreleased\] is missing/u,
  );
});

void test("fails a section outside the six, an entry without its pull request and loose text", () => {
  const section = release.replace("### Added", "### Misc");
  fails(changelog(section, goodLinks), 9, /Unknown section "Misc"/u);
  fails(
    changelog(release.replace("### Added", "#### Added"), goodLinks),
    9,
    /Use `##` and `###`/u,
  );
  const bare = release.replace("- a (#1)", "- a");
  fails(changelog(bare, goodLinks), 11, /reads `- text \(#N\)`/u);
  fails(
    changelog(release.replace("- a (#1)", "a (#1)"), goodLinks),
    11,
    /reads `- text/u,
  );
  fails(
    changelog(release.replace("### Added\n\n", ""), goodLinks),
    9,
    /outside a section/u,
  );
  fails(`${changelog(release, goodLinks)}text\n`, 15, /Only compare links/u);
});

void test("fails when the newest heading is not the version the tag names", () => {
  const found = checkChangelog(rendered, { newest: "0.1.0-canary.66" });
  assert.match(found.at(-1)?.message ?? "", /must be \[0\.1\.0-canary\.66\]/u);
});

void test("renders the next entry from recorded pull requests, byte for byte", () => {
  const text = renderChangelog({
    changelog: main,
    date: "2026-11-19",
    previous: "v0.1.0-canary.64",
    pulls,
    version: "0.1.0-canary.65",
  });
  assert.equal(text, rendered);
  assert.equal(
    renderChangelog({
      changelog: main,
      date: "2026-11-19",
      previous: "v0.1.0-canary.64",
      pulls,
      version: "0.1.0-canary.65",
    }),
    text,
  );
});

void test("prepends the next entry and moves the compare links, keeping the older ones", () => {
  const text = renderChangelog({
    changelog: rendered,
    date: "2026-11-20",
    previous: "v0.1.0-canary.65",
    pulls: [{ number: 342, title: "fix(node): keep a Session alive (#342)" }],
    version: "0.1.0-canary.66",
  });
  assert.equal(
    text,
    rendered
      .replace(
        "## [0.1.0-canary.65]",
        "## [0.1.0-canary.66] - 2026-11-20\n\n### Fixed\n\n- keep a Session alive (#342)\n\n## [0.1.0-canary.65]",
      )
      .replace(
        "compare/v0.1.0-canary.65...HEAD",
        "compare/v0.1.0-canary.66...HEAD",
      )
      .replace(
        "[0.1.0-canary.65]:",
        "[0.1.0-canary.66]: https://github.com/vllnt/maia/compare/v0.1.0-canary.65...v0.1.0-canary.66\n[0.1.0-canary.65]:",
      ),
  );
  assert.deepEqual(checkChangelog(text, { newest: "0.1.0-canary.66" }), []);
});

void test("maps each conventional prefix to its section, strips only its own pull request suffix and drops duplicates", () => {
  const titles = [
    "feat!: a",
    "fix(x): b (#2)",
    "perf: c",
    "build(deps): d",
    "chore: e (#4) (#5)",
    "security: f",
    "Update g",
    "ci: h",
  ];
  const text = renderChangelog({
    changelog: main,
    date: "2026-11-19",
    previous: "v0.1.0-canary.1",
    pulls: [...titles, "fix(x): b again"].map((title, index) => ({
      number: index === titles.length ? 2 : index + 1,
      title,
    })),
    version: "0.1.0-canary.2",
  });
  const sections = text.slice(
    text.indexOf("### Added"),
    text.indexOf("\n[Unreleased]"),
  );
  assert.equal(
    sections,
    "### Added\n\n- a (#1)\n\n### Changed\n\n- c (#3)\n- d (#4)\n- e (#4) (#5)\n- Update g (#7)\n- h (#8)\n\n### Fixed\n\n- b (#2)\n\n### Security\n\n- f (#6)\n",
  );
});

void test("renders a heading with no sections when nothing was merged", () => {
  const text = renderChangelog({
    changelog: main,
    date: "2026-11-19",
    previous: "v0.1.0-canary.1",
    pulls: [],
    version: "0.1.0-canary.2",
  });
  assert.deepEqual(checkChangelog(text, { newest: "0.1.0-canary.2" }), []);
  assert.match(
    text,
    /## \[0\.1\.0-canary\.2\] - 2026-11-19\n\n\[Unreleased\]/u,
  );
});

/** @param {string[]} arguments_ */
const cli = (arguments_) =>
  spawnSync(process.execPath, [script, ...arguments_], { encoding: "utf8" });

void test("the command line renders from a pull request file, to the same bytes", () => {
  const base = join(directory, "base.md");
  const output = join(directory, "out.md");
  writeFileSync(base, main);
  const options = [
    ["--base", base],
    ["--date", "2026-11-19"],
    ["--output", output],
    ["--previous", "v0.1.0-canary.64"],
    [
      "--pulls",
      fileURLToPath(new URL("fixtures/changelog-pulls.json", import.meta.url)),
    ],
    ["--version", "0.1.0-canary.65"],
  ];
  const done = cli(["render", ...options.flat()]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(readFileSync(output, "utf8"), rendered);
  assert.equal(
    cli(["check", "--file", output, "--newest", "0.1.0-canary.65"]).status,
    0,
  );
});

void test("the command line fails a planted entry and a planted link, naming the file and the line", () => {
  const planted = join(directory, "planted.md");
  writeFileSync(
    planted,
    rendered
      .replace("(#183)", "")
      .replace("[0.1.0-canary.65]: ", "[0.1.0-canary.99]: "),
  );
  const failed = cli(["check", "--file", planted]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /planted\.md:11: An entry reads/u);
  assert.match(
    failed.stderr,
    /planted\.md:7: The compare link for \[0\.1\.0-canary\.65\]/u,
  );
  assert.equal(cli(["render"]).status, 1);
});

// The GitHub notes of canary.196 listed every pull request since #5: they
// compared with the latest release, and every canary is a pre-release. The
// body now comes from the tag's own entry.
const canary196 = fixture("changelog-canary-196.md");
const notes196 = `### Added

- carry an agent's goal, effort and home Session in a migration file (#228)
- install or update a coding CLI from Settings (#242)
- a goal chip over a Session's composer, editable in place (#246)

### Fixed

- let a woken worker read its own children's turns (#241)

**Full Changelog**: ${repository}/compare/v0.1.0-canary.195...v0.1.0-canary.196
`;

/** @param {string} text */
const pullNumbers = (text) =>
  [...text.matchAll(/\(#(?<number>\d+)\)$/gmu)].map(
    ({ groups }) => groups?.number,
  );

void test("the release notes of a canary hold exactly its own entry and compare link", () => {
  assert.deepEqual(
    checkChangelog(canary196, { newest: "0.1.0-canary.196" }),
    [],
  );
  assert.equal(
    releaseNotes({ changelog: canary196, version: "0.1.0-canary.196" }),
    notes196,
  );
  const older = releaseNotes({
    changelog: canary196,
    version: "0.1.0-canary.195",
  });
  assert.deepEqual(pullNumbers(older), ["238", "239"]);
  assert.match(
    older,
    /compare\/v0\.1\.0-canary\.194\.\.\.v0\.1\.0-canary\.195\n$/u,
  );
});

void test("the release notes of a rendered canary list the pull requests it was rendered from", () => {
  const notes = releaseNotes({
    changelog: rendered,
    version: "0.1.0-canary.65",
  });
  assert.deepEqual(
    pullNumbers(notes).toSorted(),
    [...new Set(pulls.map(({ number }) => String(number)))].toSorted(),
  );
  const empty = renderChangelog({
    changelog: main,
    date: "2026-11-19",
    previous: "v0.1.0-canary.6",
    pulls: [],
    version: "0.1.0-canary.7",
  });
  assert.equal(
    releaseNotes({ changelog: empty, version: "0.1.0-canary.7" }),
    `Nothing was merged since the previous canary.\n\n**Full Changelog**: ${repository}/compare/v0.1.0-canary.6...v0.1.0-canary.7\n`,
  );
});

void test("the notes command writes the body of one version and fails a version without an entry", () => {
  const file = fileURLToPath(
    new URL("fixtures/changelog-canary-196.md", import.meta.url),
  );
  const output = join(directory, "notes.md");
  const done = cli([
    "notes",
    "--file",
    file,
    "--version",
    "0.1.0-canary.196",
    "--output",
    output,
  ]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(readFileSync(output, "utf8"), notes196);
  const missing = cli([
    "notes",
    "--file",
    file,
    "--version",
    "0.1.0-canary.197",
    "--output",
    output,
  ]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no entry for 0\.1\.0-canary\.197/u);
  assert.equal(cli(["notes", "--file", file]).status, 1);
});
