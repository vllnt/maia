import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../dev/environment.mjs";

/**
 * The changelog (DOCS-1c): `CHANGELOG.md` in Keep a Changelog form, one
 * `## [x.y.z-canary.n] - YYYY-MM-DD` heading per canary. The canary release
 * workflow writes it and nobody edits it by hand. Main holds the title, a
 * preamble and an empty `## [Unreleased]`; the workflow renders each entry
 * into a release commit that the tag names, and the next canary starts from
 * the file of the previous tag.
 *
 * `check` fails with `file:line: message` for a malformed heading, versions
 * that do not descend, a heading without its compare link (or a link without
 * its heading), a section outside the six, an entry without its `(#N)`
 * reference, and an `[Unreleased]` that is not first or not empty.
 *
 * `render` takes the pull requests merged since the previous tag, `{ number,
 * title }` each, and maps the conventional prefix of a title to a section: feat
 * to Added, fix to Fixed, security to Security, and every other prefix or none
 * to Changed. An entry reads as the title without its prefix and the `(#N)`
 * that GitHub adds, then `(#N)` once. The same input renders the same bytes.
 * It trusts its base file; the `check` that follows judges the result.
 *
 * `notes` prints the body of one version's GitHub release from its entry: the
 * same sections and lines, then its compare link. The release body comes from
 * the changelog because GitHub's generated notes compare with the latest
 * release, and every canary is a pre-release, so they list the whole history.
 */

/** @typedef {Readonly<{ number: number; title: string }>} PullRequest */
/** @typedef {Readonly<{ line: number; message: string }>} Problem */
/** @typedef {{ date: string; line: number; sections: Array<{ entries: string[]; name: string }>; version: string }} Release */
/** @typedef {{ area: string; links: Array<{ label: string; line: number; url: string }>; preamble: string[]; problems: Problem[]; releases: Release[]; unreleased: number }} State */

const SECTIONS = [
  "Added",
  "Changed",
  "Deprecated",
  "Removed",
  "Fixed",
  "Security",
];
const sectionOfPrefix = new Map([
  ["feat", "Added"],
  ["fix", "Fixed"],
  ["security", "Security"],
]);
const usage =
  "Usage: changelog.mjs check [--file F] [--newest V] | render --base F --date D --previous TAG --pulls F --version V --output F | notes --file F --version V --output F";
const releaseHeading =
  /^## \[(?<version>\d+\.\d+\.\d+-canary\.\d+)\] - (?<date>\d{4}-\d{2}-\d{2})$/u;
const linkDefinition = /^\[(?<label>[^\]]+)\]: (?<url>\S+)$/u;
const conventionalTitle =
  /^(?<prefix>[a-z]+)(?:\([^)]*\))?!?: (?<subject>\S.*)$/u;

/** @param {string} version */
const numbersOf = (version) => (version.match(/\d+/gu) ?? []).map(Number);

/** @param {string} left @param {string} right */
const compareVersions = (left, right) => {
  const other = numbersOf(right);
  return (
    numbersOf(left)
      .map((part, index) => part - (other[index] ?? 0))
      .find((difference) => difference !== 0) ?? 0
  );
};

/** @param {string} date `YYYY-MM-DD` */
const isDate = (date) => {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date);
};

/** @param {State} state @param {number} line @param {string} message */
const report = ({ problems }, line, message) => {
  problems.push({ line, message });
};

/** A `## ` line. @param {State} state @param {string} content @param {number} line */
const readHeading = (state, content, line) => {
  const heading = releaseHeading.exec(content)?.groups;
  const above = state.releases.at(-1);
  state.area = "skip";
  if (content === "## [Unreleased]" && state.unreleased === 0) {
    state.area = "unreleased";
    state.unreleased = line;
    if (above !== undefined) report(state, line, "`[Unreleased]` comes first.");
  } else if (heading === undefined) {
    report(
      state,
      line,
      `Malformed heading: use "## [x.y.z-canary.n] - YYYY-MM-DD".`,
    );
  } else {
    const { date = "", version = "" } = heading;
    state.area = "release";
    if (!isDate(date)) report(state, line, `${date} is no date.`);
    if (above !== undefined && compareVersions(version, above.version) >= 0)
      report(state, line, `${version} must be lower than ${above.version}.`);
    if (state.unreleased === 0)
      report(state, line, "`[Unreleased]` comes first.");
    state.releases.push({ date, line, sections: [], version });
  }
};

/** A `### ` line. @param {State} state @param {string} content @param {number} line */
const readSection = (state, content, line) => {
  const name = content.slice(4);
  if (state.area === "release") {
    if (!SECTIONS.includes(name))
      report(
        state,
        line,
        `Unknown section "${name}": use ${SECTIONS.join(", ")}.`,
      );
    state.releases.at(-1)?.sections.push({ entries: [], name });
  } else if (state.area !== "skip") {
    report(state, line, "A section belongs under a release.");
  }
};

/** A text line under a heading. @param {State} state @param {string} content @param {number} line */
const readText = (state, content, line) => {
  const section = state.releases.at(-1)?.sections.at(-1);
  if (state.area === "preamble") state.preamble.push(content);
  else if (state.area === "unreleased")
    report(
      state,
      line,
      "`[Unreleased]` stays empty; the release workflow writes entries at the tag.",
    );
  else if (state.area === "release" && section === undefined)
    report(state, line, "Text outside a section.");
  else if (state.area === "release" && !/^- \S.* \(#\d+\)$/u.test(content))
    report(state, line, "An entry reads `- text (#N)`, with its pull request.");
  else if (state.area === "release") section?.entries.push(content.slice(2));
};

/** @param {State} state @param {string} content @param {number} index */
const readLine = (state, content, index) => {
  const line = index + 1;
  const link = linkDefinition.exec(content)?.groups;
  if (index === 0) {
    if (content !== "# Changelog")
      report(state, line, "Start with `# Changelog`.");
  } else if (link !== undefined) {
    state.links.push({ label: link.label ?? "", line, url: link.url ?? "" });
  } else if (content === "") {
    if (state.area === "preamble") state.preamble.push(content);
  } else if (state.links.length > 0)
    report(state, line, "Only compare links follow the entries.");
  else if (content.startsWith("## ")) readHeading(state, content, line);
  else if (content.startsWith("### ")) readSection(state, content, line);
  else if (content.startsWith("#"))
    report(state, line, "Use `##` and `###` headings.");
  else readText(state, content, line);
};

/**
 * Whether `url` is the compare link of a heading: `[Unreleased]` compares the
 * newest release with `HEAD`, a release compares its previous tag with itself.
 * @param {Readonly<{ base: string; label: string; newest?: string; url: string }>} link
 */
const isRightLink = ({ base, label, newest, url }) => {
  if (label !== "Unreleased")
    return url.startsWith(`${base}/compare/`) && url.endsWith(`...v${label}`);
  return (
    url ===
    (newest === undefined
      ? `${base}/commits/main`
      : `${base}/compare/v${newest}...HEAD`)
  );
};

/** The repository URL before `/commits/main` or `/compare/`. @param {string} url */
const repositoryOf = (url) =>
  /^(?<base>https:\/\/\S+?)\/(?:commits\/main|compare\/)/u.exec(url)?.groups
    ?.base ?? "";

/**
 * One compare link per heading, in heading order, all under the repository URL
 * that the `[Unreleased]` link names. Returns that URL.
 * @param {State} state
 */
const checkLinks = ({ links, problems, releases, unreleased }) => {
  const base = repositoryOf(links[0]?.url ?? "");
  const headings = [
    { label: "Unreleased", line: unreleased },
    ...releases.map(({ line, version }) => ({ label: version, line })),
  ];
  const wrong = headings.find(
    ({ label }, index) =>
      links[index]?.label !== label ||
      !isRightLink({
        base,
        label,
        newest: releases[0]?.version,
        url: links[index]?.url ?? "",
      }),
  );
  if (wrong !== undefined)
    problems.push({
      line: wrong.line,
      message: `The compare link for [${wrong.label}] is missing, out of order or wrong.`,
    });
  if (links.length > headings.length)
    problems.push({
      line: links[headings.length]?.line ?? 1,
      message: "A compare link has no heading.",
    });
  return base;
};

/** @param {string} text */
const parseChangelog = (text) => {
  /** @type {State} */
  const state = {
    area: "preamble",
    links: [],
    preamble: [],
    problems: [],
    releases: [],
    unreleased: 0,
  };
  const lines = text.split("\n");
  lines.forEach((content, index) => {
    readLine(state, content, index);
  });
  if (state.unreleased === 0)
    report(state, lines.length, "Missing `## [Unreleased]`.");
  const base = checkLinks(state);
  const first = state.preamble.findIndex((content) => content !== "");
  const last = state.preamble.findLastIndex((content) => content !== "");
  return {
    base,
    links: state.links,
    preamble: state.preamble.slice(first === -1 ? 0 : first, last + 1),
    problems: state.problems.toSorted((one, two) => one.line - two.line),
    releases: state.releases,
  };
};

/**
 * Every finding of a changelog text. With `newest`, the first release heading
 * must name that version, as the heading of a tag does.
 * @param {string} text
 * @param {Readonly<{ newest?: string }>} [options]
 * @returns {ReadonlyArray<Problem>}
 */
export const checkChangelog = (text, { newest } = {}) => {
  const { problems, releases } = parseChangelog(text);
  const first = releases[0];
  if (newest === undefined || first?.version === newest) return problems;
  const found = first?.version ?? "none";
  return [
    ...problems,
    {
      line: first?.line ?? 1,
      message: `The newest heading must be [${newest}], not [${found}].`,
    },
  ];
};

/** @param {PullRequest} pull */
const entryOf = ({ number, title }) => {
  const clean = title.replaceAll(/\s+/gu, " ").trim();
  const match = conventionalTitle.exec(clean)?.groups;
  const own = ` (#${String(number)})`;
  const subject = match?.subject ?? clean;
  return {
    entry: `${subject.endsWith(own) ? subject.slice(0, -own.length) : subject}${own}`,
    name: sectionOfPrefix.get(match?.prefix ?? "") ?? "Changed",
  };
};

/** @param {Release} release */
const releaseText = ({ date, sections, version }) =>
  [
    `## [${version}] - ${date}`,
    ...sections.map(
      ({ entries, name }) =>
        `### ${name}\n\n${entries.map((entry) => `- ${entry}`).join("\n")}`,
    ),
  ].join("\n\n");

/**
 * The sections of one release, in the fixed section order.
 * @param {ReadonlyArray<PullRequest>} pulls
 */
const sectionsOf = (pulls) => {
  const entries = pulls
    .filter(
      (pull, index) =>
        pulls.findIndex(({ number }) => number === pull.number) === index,
    )
    .map((pull) => entryOf(pull));
  return SECTIONS.map((name) => ({
    entries: entries
      .filter((found) => found.name === name)
      .map(({ entry }) => entry),
    name,
  })).filter(({ entries: found }) => found.length > 0);
};

/**
 * The text of `changelog` with this canary's entry on top, after the pull
 * requests merged since `previous`, and the compare links that follow.
 * @param {Readonly<{ changelog: string; date: string; previous: string; pulls: ReadonlyArray<PullRequest>; version: string }>} input
 */
export const renderChangelog = ({
  changelog,
  date,
  previous,
  pulls,
  version,
}) => {
  const { base, links, preamble, releases } = parseChangelog(changelog);
  const release = { date, line: 0, sections: sectionsOf(pulls), version };
  return `${[
    "# Changelog",
    preamble.join("\n"),
    "## [Unreleased]",
    ...[release, ...releases].map((found) => releaseText(found)),
    [
      `[Unreleased]: ${base}/compare/v${version}...HEAD`,
      `[${version}]: ${base}/compare/${previous}...v${version}`,
      ...links.slice(1).map(({ label, url }) => `[${label}]: ${url}`),
    ].join("\n"),
  ]
    .filter((block) => block !== "")
    .join("\n\n")}\n`;
};

/**
 * The GitHub release body of `version`: the sections of its entry, then the
 * compare link with the previous tag. Fails when the entry is missing.
 * @param {Readonly<{ changelog: string; version: string }>} input
 */
export const releaseNotes = ({ changelog, version }) => {
  const { links, releases } = parseChangelog(changelog);
  const release = releases.find((found) => found.version === version);
  const link = links.find(({ label }) => label === version);
  if (release === undefined || link === undefined)
    throw new Error(
      `The changelog holds no entry for ${version}, or no compare link for it.`,
    );
  const sections =
    release.sections.length === 0
      ? ["Nothing was merged since the previous canary."]
      : releaseText(release).split("\n\n").slice(1);
  return `${[...sections, `**Full Changelog**: ${link.url}`].join("\n\n")}\n`;
};

/** @param {unknown} value @returns {PullRequest[]} */
const pullsOf = (value) => {
  if (!Array.isArray(value))
    throw new TypeError("Expected a JSON array of pull requests.");
  return value.map((item) => {
    const { number, title } = /** @type {Record<string, unknown>} */ (item);
    if (
      !Number.isSafeInteger(number) ||
      typeof title !== "string" ||
      title === ""
    )
      throw new TypeError("Give each pull request a number and a title.");
    return { number: /** @type {number} */ (number), title };
  });
};

/** @param {Readonly<Record<string, string | undefined>>} options */
const checkFile = ({ file = "CHANGELOG.md", newest }) => {
  const problems = checkChangelog(readFileSync(file, "utf8"), { newest });
  if (problems.length > 0)
    throw new Error(
      problems
        .map(({ line, message }) => `${file}:${String(line)}: ${message}`)
        .join("\n"),
    );
};

/** @param {Readonly<Record<string, string | undefined>>} options */
const renderFile = ({ base, date, output, previous, pulls, version }) => {
  if (!(base && date && output && previous && pulls && version))
    throw new Error(usage);
  const input = {
    changelog: readFileSync(base, "utf8"),
    date,
    previous,
    pulls: pullsOf(JSON.parse(readFileSync(pulls, "utf8"))),
    version,
  };
  writeFileSync(output, renderChangelog(input));
};

/** @param {Readonly<Record<string, string | undefined>>} options */
const notesFile = ({ file, output, version }) => {
  if (!(file && output && version)) throw new Error(usage);
  const changelog = readFileSync(file, "utf8");
  writeFileSync(output, releaseNotes({ changelog, version }));
};

if (isDirectRun(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        [
          "base",
          "date",
          "file",
          "newest",
          "output",
          "previous",
          "pulls",
          "version",
        ].map((name) => [name, { type: "string" }]),
      ),
    });
    const commands = { check: checkFile, notes: notesFile, render: renderFile };
    const command = Object.entries(commands).find(
      ([name]) => name === positionals[0],
    )?.[1];
    if (command === undefined) throw new Error(usage);
    command(values);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
