import { lstatSync, readFileSync } from "node:fs";

/**
 * The one policy that decides whether text holds private data, for every
 * scanner: the genericity scan (tracked files, commits, pull request text),
 * the pre-push public-data rules, `pnpm public:check` and the npm tarball
 * check. Three classes, each found per line:
 *
 * - a user-home path (`/home/<name>`, `/Users/<name>`, `C:\Users\<name>`),
 *   which names an account; `$HOME`, `~` and templates (`/home/<user>`,
 *   `/Users/$USER`, `%USERNAME%`) are none, nor is the CI runner's home;
 * - a private or internal network address: RFC 1918 IPv4, CGNAT
 *   100.64.0.0/10, link-local 169.254.0.0/16 and fe80::/10, and IPv6 ULA
 *   fc00::/7. A range written with its prefix length (`10.0.0.0/8`) describes
 *   a network, not a host, and passes; so do the documentation ranges and
 *   loopback;
 * - a private term from the configured list (`MAIA_GEN_DENYLIST`, and the
 *   file `MAIA_GEN_DENYLIST_FILE` names), as a whole word, ignoring case.
 *
 * A finding names its class and line, never the text that matched.
 */

/** A reason a scan cannot verify; its message never holds scanned text. */
export class Unverified extends Error {}

/** @typedef {"private address" | "private term" | "user-home path"} PrivateDataKind */
/** @typedef {Readonly<{ kind: PrivateDataKind; line: number }>} PrivateDataHit */
/** @typedef {(text: string, path?: string) => ReadonlyArray<PrivateDataHit>} Matcher */

/**
 * A home folder path, which names an account; a template (`/home/<user>/`),
 * a quoted or bare mention of the folder itself, the CI runner's and a URL's
 * `/home/` are none.
 */
export const homePathPattern =
  /(?<![\w.~-])(?:\/Users\/|\/home\/)(?![<${%`'"\s]|runner\b)[^/\r\n]+|[A-Za-z]:\\Users\\(?![<${%`'"\s])[^\\\r\n]+/iu;

/**
 * The private and internal IPv4 ranges, in CIDR notation.
 * @type {ReadonlyArray<string>}
 */
export const privateIpv4Ranges = Object.freeze([
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
]);

/**
 * The ranges that always pass: the three documentation ranges (RFC 5737) and
 * loopback. None overlaps a private range; the list states the contract.
 * @type {ReadonlyArray<string>}
 */
export const allowedIpv4Ranges = Object.freeze([
  "192.0.2.0/24",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "127.0.0.0/8",
]);

/** @param {ReadonlyArray<number>} octets */
const ipv4Number = (octets) =>
  octets.reduce((total, octet) => total * 256 + octet, 0);

/** @param {ReadonlyArray<number>} octets @param {ReadonlyArray<string>} ranges */
const inRanges = (octets, ranges) => {
  const address = ipv4Number(octets);
  return ranges.some((range) => {
    const [base = "", prefix = "32"] = range.split("/");
    const start = ipv4Number(base.split(".").map(Number));
    return address >= start && address < start + 2 ** (32 - Number(prefix));
  });
};

/** A dotted IPv4 address, unless a prefix length follows it. */
const ipv4Pattern =
  /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w/]|\.\d)/gu;

/**
 * An IPv6 address in ULA (fc00::/7) or link-local (fe80::/10) space: the
 * first group, a colon and more groups, unless a prefix length follows.
 * Loopback (`::1`) and documentation (2001:db8::/32) are in neither.
 */
const privateIpv6Pattern =
  /(?<![\w:.])(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]*(?:%[\w.-]+)?(?![\w:/])/iu;

/** @param {string} line */
const holdsPrivateAddress = (line) =>
  privateIpv6Pattern.test(line) ||
  [...line.matchAll(ipv4Pattern)].some((match) => {
    const octets = match.slice(1, 5).map(Number);
    return (
      octets.every((octet) => octet <= 255) &&
      !inRanges(octets, allowedIpv4Ranges) &&
      inRanges(octets, privateIpv4Ranges)
    );
  });

const maximumCodePoint = 1_114_111;

/**
 * A line as read: `%2F`, `\x2F` and `\u002F` decoded, format characters
 * dropped, fullwidth forms folded. @param {string} line
 */
const readable = (line) =>
  line
    .replaceAll(/(?:%|\\x)([\da-f]{2})/giu, (_, hex) =>
      String.fromCodePoint(Number.parseInt(String(hex), 16)),
    )
    .replaceAll(/\\u\{?([\da-f]{4,6})\}?/giu, (escape, hex) => {
      const code = Number.parseInt(String(hex), 16);
      return code > maximumCodePoint ? escape : String.fromCodePoint(code);
    })
    .replaceAll(/\p{Cf}/gu, "")
    .normalize("NFKC");

/** @param {string} line @param {(line: string) => boolean} test */
const asWrittenOrRead = (line, test) => test(line) || test(readable(line));

/**
 * The location classes (home paths, addresses), each a test of one line.
 * @type {ReadonlyArray<Readonly<{ kind: PrivateDataKind; test: (line: string) => boolean }>>}
 */
export const locationClasses = Object.freeze([
  {
    kind: "user-home path",
    test: (/** @type {string} */ line) => homePathPattern.test(line),
  },
  { kind: "private address", test: holdsPrivateAddress },
]);

/**
 * Test and fixture files, whose made-up home paths and addresses stay:
 * fixtures build them from plainly fake parts. The term class still applies.
 */
const testPath =
  /(?:^|\/)(?:__fixtures__|e2e|fixtures|testing|tests?)\/|[._-](?:spec|test)\.[^/]+$/u;

/**
 * Tracked source files reviewed to hold made-up home paths or private
 * addresses on purpose; the term class still applies to them. Read the file
 * before you add one.
 */
export const reviewedLocationPaths = new Set([
  // The reach command's help shows a private listener address, which the
  // command requires: it refuses a documentation range.
  "apps/cli/src/reach/commands.ts",
  // The range table of the private-network listener check.
  "packages/protocol/src/reach/address.ts",
  // Rust unit tests live in the source file they test.
  "apps/desktop/src-tauri/src/node_bridge.rs",
  "apps/desktop/src-tauri/src/node_lifecycle.rs",
  "apps/desktop/src-tauri/src/node_remote.rs",
  "apps/desktop/src-tauri/src/node_setup.rs",
  "apps/desktop/src-tauri/src/release_channel.rs",
  "apps/desktop/src-tauri/src/single_instance.rs",
  // An input placeholder that shows the shape of a project path.
  "apps/web/src/preview-shell/onboarding/projects.tsx",
]);

/**
 * Whether a repository path skips the location classes.
 * @param {string} path
 */
export const locationExempt = (path) =>
  testPath.test(path) || reviewedLocationPaths.has(path);

/**
 * The text of a regular, non-binary file; a missing file reads as none.
 * @param {string} file
 */
export const readText = (file) => {
  try {
    if (!lstatSync(file).isFile()) return;
    const bytes = readFileSync(file);
    return bytes.includes(0) ? undefined : bytes.toString("utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
};

/**
 * The lowercase terms of the two sources: blank lines and `#` lines drop out.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const readTerms = (environment) => {
  const file = environment.MAIA_GEN_DENYLIST_FILE;
  const local = file === undefined || file === "" ? "" : readText(file);
  if (local === undefined) {
    throw new Unverified("MAIA_GEN_DENYLIST_FILE names no readable text file");
  }
  return [
    ...new Set(
      `${environment.MAIA_GEN_DENYLIST ?? ""}\n${local}`
        .split(/\r?\n/u)
        .map((line) => line.trim().toLowerCase())
        .filter((line) => line !== "" && !line.startsWith("#")),
    ),
  ];
};

/**
 * A pattern that finds a lowercase term as a whole word: a letter or digit
 * next to an edge of the term that is itself a letter or digit joins a longer
 * word, so `betazetaprime` holds no `zeta`.
 * @param {string} term
 */
const wholeWord = (term) =>
  new RegExp(
    `${/^[a-z0-9]/u.test(term) ? "(?<![a-z0-9])" : ""}${term.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}${/[a-z0-9]$/u.test(term) ? "(?![a-z0-9])" : ""}`,
    "u",
  );

/**
 * The 1-based lines of a text that hold a term as a whole word, after the
 * allowed scope spans (`@scope/`), public npm package scopes, turn blank.
 * @param {ReadonlyArray<string>} terms @param {ReadonlyArray<string>} scopes
 * @returns {(text: string) => ReadonlyArray<number>}
 */
export const lineMatcher = (terms, scopes) => {
  const allowed = new RegExp(
    `@(?:${scopes.map((scope) => scope.replaceAll(".", String.raw`\.`)).join("|") || "(?!)"})/`,
    "gu",
  );
  const patterns = terms.map((term) => wholeWord(term));
  return (text) => {
    const lowered = text.toLowerCase();
    if (!terms.some((term) => lowered.includes(term))) return [];
    return lowered
      .replace(allowed, " ")
      .split(/\r?\n/u)
      .flatMap((line, index) =>
        patterns.some((pattern) => pattern.test(line)) ? [index + 1] : [],
      );
  };
};

/**
 * The 1-based lines of a text that hold a location class, as written or
 * decoded, each with its class.
 * @param {string} text @returns {ReadonlyArray<PrivateDataHit>}
 */
const locationHits = (text) =>
  text
    .split("\n")
    .flatMap((line, index) =>
      locationClasses
        .filter(({ test }) => asWrittenOrRead(line, test))
        .map(({ kind }) => ({ kind, line: index + 1 })),
    );

/**
 * The one matcher: every class in a text, by line. `path` names the
 * repository file the text is from, which may skip the location classes
 * (see `locationExempt`); text from no file (a message, a draft, a packed
 * file) gets every class.
 * @param {Readonly<{ scopes?: ReadonlyArray<string>; terms?: ReadonlyArray<string> }>} [policy]
 * @returns {Matcher}
 */
export const privateDataMatcher = ({ scopes = [], terms = [] } = {}) => {
  const termLines = lineMatcher(terms, scopes);
  return (text, path) => [
    ...(path !== undefined && locationExempt(path) ? [] : locationHits(text)),
    ...termLines(text).map((line) => ({
      kind: /** @type {const} */ ("private term"),
      line,
    })),
  ];
};
