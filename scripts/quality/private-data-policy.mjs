import { lstatSync, readFileSync } from "node:fs";

/**
 * The one policy that decides whether text holds private data, for every
 * scanner: the genericity scan (tracked files, commits, pull request text),
 * the pre-push public-data rules, `pnpm public:check` and the npm tarball
 * check. Four classes, each found per line:
 *
 * - a user-home path (`/home/<name>`, `/Users/<name>`, `C:\Users\<name>`),
 *   which names an account; `$HOME`, `~` and templates (`/home/<user>`,
 *   `/Users/$USER`, `%USERNAME%`) are none, nor is the CI runner's home;
 * - a private or internal network address: RFC 1918 IPv4, CGNAT
 *   100.64.0.0/10, link-local 169.254.0.0/16 and fe80::/10, and IPv6 ULA
 *   fc00::/7. A range written with its prefix length (`10.0.0.0/8`) describes
 *   a network, not a host, and passes; so do the documentation ranges and
 *   loopback;
 * - a private hostname, JSON's `\/` and `\\/` read as `/`, its labels in
 *   any script: a name in a private-network zone (`.home.arpa`,
 *   `.cluster.local`) anywhere; a name of three or more labels under `.lan`,
 *   `.corp`, `.intranet` or `.localdomain` anywhere but a path; and, in a
 *   host's place (after `://` or a user's `@`, or before a port), any name
 *   under those, `.internal` or `.local`, or with an `internal` label two or
 *   more labels deep. Code reads `config.internal`, `internal.state.count`
 *   and `value.local`, and file names hold `internal.bundle.js`, so outside
 *   a host's place an `.internal`, `internal.` or `.local` name is none. A placeholder
 *   (`<host>.home.arpa`, a name that ends in `example.<private suffix>` or
 *   an RFC 2606 `example` domain) and `localhost.localdomain` pass;
 * - a private term from the configured list (`MAIA_GEN_DENYLIST`, and the
 *   file `MAIA_GEN_DENYLIST_FILE` names), as a whole word, ignoring case.
 *
 * A finding names its class and line, never the text that matched.
 */

/** A reason a scan cannot verify; its message never holds scanned text. */
export class Unverified extends Error {}

/** @typedef {"private address" | "private hostname" | "private term" | "user-home path"} PrivateDataKind */
/** @typedef {Readonly<{ kind: PrivateDataKind; line: number }>} PrivateDataHit */
/** @typedef {(text: string, path?: string) => ReadonlyArray<PrivateDataHit>} Matcher */

/**
 * A home folder path, which names an account; a template (`/home/<user>/`,
 * `/home/$USER`), the placeholder words `me` and `you` as a whole segment, a
 * bare mention of the folder itself (`` `/home/` ``), the CI runner's own
 * home and a URL's `/home/` are none.
 */
export const homePathPattern =
  /(?<![\w.~-])(?:\/Users\/|\/home\/)(?![<${%`\s]|runner(?![\w-]|\.\w)|(?:me|you)(?=[/\s"'`]|$))[^/\r\n]+|[A-Za-z]:\\Users\\(?![<${%`\s]|(?:me|you)(?=[\\\s"'`]|$))[^\\\r\n]+/iu;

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

/** @param {string} part */
const groups = (part) => (part === "" ? [] : part.split(":"));

/**
 * An IPv6 address as a number; `::` stands for the missing zero groups.
 * @param {string} address
 */
const ipv6Number = (address) => {
  const [head = "", tail] = address.split("::");
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const zeros = Array.from(
    { length: Math.max(0, 8 - left.length - right.length) },
    () => "0",
  );
  return [...left, ...zeros, ...right].reduce(
    (total, group) =>
      total * 65_536n + BigInt(Number.parseInt(group || "0", 16)),
    0n,
  );
};

/**
 * Whether an address and a prefix length name a network: a prefix shorter
 * than a single host, and no host bit set. `10.0.0.0/8` is one; a URL path
 * (`<host>/v1`), a host prefix (`/32`, `/128`) or a host address with a
 * mask (`<host>/8`) is none.
 * @param {bigint} address @param {string | undefined} prefix @param {number} bits
 */
const isNetwork = (address, prefix, bits) =>
  prefix !== undefined &&
  Number(prefix) < bits &&
  address % 2n ** BigInt(bits - Number(prefix)) === 0n;

/** @param {ReadonlyArray<number>} octets @param {ReadonlyArray<string>} ranges */
const inRanges = (octets, ranges) => {
  const address = ipv4Number(octets);
  return ranges.some((range) => {
    const [base = "", prefix = "32"] = range.split("/");
    const start = ipv4Number(base.split(".").map(Number));
    return address >= start && address < start + 2 ** (32 - Number(prefix));
  });
};

/** A dotted IPv4 address, with the prefix length that may follow it. */
const ipv4Pattern =
  /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2})(?!\d))?(?!\w|\.\d)/gu;

/**
 * An IPv6 address in ULA (fc00::/7) or link-local (fe80::/10) space: the
 * first group, a colon and more groups, with the zone and prefix length that
 * may follow it. Loopback (`::1`) and documentation (2001:db8::/32) are in
 * neither.
 */
const privateIpv6Pattern =
  /(?<![\w:.])((?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]*)(?:%[\w.-]+)?(?:\/(\d{1,3})(?!\d))?(?![\w:])/giu;

/** @param {string} line */
const holdsPrivateAddress = (line) =>
  [...line.matchAll(privateIpv6Pattern)].some(
    ([, address = "", prefix]) => !isNetwork(ipv6Number(address), prefix, 128),
  ) ||
  [...line.matchAll(ipv4Pattern)].some((match) => {
    const octets = match.slice(1, 5).map(Number);
    return (
      octets.every((octet) => octet <= 255) &&
      !isNetwork(BigInt(ipv4Number(octets)), match[5], 32) &&
      !inRanges(octets, allowedIpv4Ranges) &&
      inRanges(octets, privateIpv4Ranges)
    );
  });

/** A label's first and last character: a letter of any script, a digit or `_`. */
const word = String.raw`[\p{L}\p{N}_]`;
const label = String.raw`${word}(?:[\p{L}\p{N}_-]*${word})?`;
const nameStart = String.raw`(?<![\p{L}\p{N}_.-])`;
const nameEnd = String.raw`(?![\p{L}\p{N}_-]|\.${word})`;

/** A name in a private-network zone, which code never spells. */
const privateZonePattern = new RegExp(
  String.raw`${nameStart}(?:${label}\.)+(?:home\.arpa|cluster\.local)${nameEnd}`,
  "giu",
);

/**
 * A dotted name in a host's place: after `://`, after a user's `@` (not a
 * package scope's), or before a port of two or more digits, a root `.`
 * allowed; userinfo (`<name>@`, `<name>:<digits>@`) is none.
 */
const networkHostPattern = new RegExp(
  String.raw`(?<=:\/\/|[\p{L}\p{N}_%+.~-]@)${label}(?:\.${label})+${nameEnd}(?!(?::[^\s/@]*)?@)|${nameStart}${label}(?:\.${label})+(?=\.?:\d{2}(?!\d*@))`,
  "giu",
);

/** A bare name of three or more labels, not a path's segment (after `/`). */
const bareNamePattern = new RegExp(
  String.raw`(?<![\p{L}\p{N}_./-])${label}(?:\.${label}){2,}${nameEnd}`,
  "giu",
);

const privateSuffixes = new Set([
  "corp",
  "internal",
  "intranet",
  "lan",
  "localdomain",
]);

/**
 * A name under a private suffix, or with an `internal` label two or more
 * labels deep. A bare name counts under a suffix code never spells as a
 * word: code reads `app.config.internal` and `reading.value.local`.
 * @param {string} name @param {boolean} inHostPlace
 */
const isPrivateName = (name, inHostPlace) => {
  const labels = name.toLowerCase().split(".");
  const last = labels.at(-1) ?? "";
  if (!inHostPlace) return last !== "internal" && privateSuffixes.has(last);
  return (
    privateSuffixes.has(last) ||
    last === "local" ||
    labels.slice(0, -2).includes("internal")
  );
};

/** A documentation name: `example` before the private suffix, or an RFC 2606 domain. */
const placeholderName =
  /^localhost\.localdomain$|(?:^|\.)example\.(?:corp|internal|intranet|lan|local|localdomain|home\.arpa|cluster\.local)$|(?:^|\.)example(?:\.(?:com|net|org))?$/iu;

/**
 * Whether a line names a private host, JSON's escaped `\/` read as `/`, as
 * nested JSON's `\\/` is (a regular expression's `\/` would make other
 * classes misread code).
 * @param {string} text
 */
const holdsPrivateHostname = (text) => {
  const line = text.replaceAll(/\\+\//gu, "/");
  return [
    ...[...line.matchAll(privateZonePattern)].map(([name]) => name),
    ...[...line.matchAll(networkHostPattern)]
      .map(([name]) => name)
      .filter((name) => isPrivateName(name, true)),
    ...[...line.matchAll(bareNamePattern)]
      .map(([name]) => name)
      .filter((name) => isPrivateName(name, false)),
  ].some((name) => !placeholderName.test(name));
};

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
    .replaceAll(
      /\\u(?:\{([\da-f]{1,6})\}|([\da-f]{4}))/giu,
      (escape, braced, fixed) => {
        const code = Number.parseInt(String(braced ?? fixed), 16);
        return code > maximumCodePoint ? escape : String.fromCodePoint(code);
      },
    )
    .replaceAll(/\p{Cf}/gu, "")
    .normalize("NFKC");

/** @param {string} line @param {(line: string) => boolean} test */
const asWrittenOrRead = (line, test) => test(line) || test(readable(line));

/**
 * The location classes (home paths, addresses, hostnames), each a test of
 * one line.
 * @type {ReadonlyArray<Readonly<{ kind: PrivateDataKind; test: (line: string) => boolean }>>}
 */
export const locationClasses = Object.freeze([
  {
    kind: "user-home path",
    test: (/** @type {string} */ line) => homePathPattern.test(line),
  },
  { kind: "private address", test: holdsPrivateAddress },
  { kind: "private hostname", test: holdsPrivateHostname },
]);

/**
 * The location classes a test or fixture file skips: home paths and
 * addresses. A private hostname has no made-up form a test needs (a
 * placeholder passes), and a recorded fixture could hold a real one.
 * @type {ReadonlySet<PrivateDataKind>}
 */
const testFileKinds = new Set(["private address", "user-home path"]);

/**
 * Test and fixture files, whose made-up home paths and addresses stay:
 * fixtures build them from plainly fake parts. A test file goes by its name
 * (`*.test.ts`, `*.spec.mjs`), a test folder by a whole path segment; the
 * hostname and term classes still apply.
 */
const testFile = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const testFolder =
  /(?:^|\/)(?:__fixtures__|__tests__|e2e|fixtures|test|testing|tests)\//u;

/**
 * Tracked source files reviewed to hold made-up values of one location class
 * on purpose, each with the class it skips; every other class still applies.
 * Read the file before you add one.
 * @type {ReadonlyMap<string, PrivateDataKind>}
 */
export const reviewedLocationPaths = new Map([
  // The reach command's help shows a private listener address, which the
  // command requires: it refuses a documentation range.
  ["apps/cli/src/reach/commands.ts", "private address"],
  // Rust unit tests live in the source file they test.
  ["apps/desktop/src-tauri/src/node_bridge.rs", "user-home path"],
  ["apps/desktop/src-tauri/src/node_lifecycle.rs", "user-home path"],
  ["apps/desktop/src-tauri/src/node_remote.rs", "user-home path"],
  ["apps/desktop/src-tauri/src/node_setup.rs", "user-home path"],
  ["apps/desktop/src-tauri/src/release_channel.rs", "user-home path"],
  ["apps/desktop/src-tauri/src/single_instance.rs", "user-home path"],
  // An input placeholder that shows the shape of a project path.
  ["apps/web/src/preview-shell/onboarding/projects.tsx", "user-home path"],
  // The range table of the private-network listener check.
  ["packages/protocol/src/reach/address.ts", "private address"],
  // The node-reach story asks the Node to listen on a link-local
  // address, which the reach policy must refuse.
  ["scripts/benchmarks/node-reach.mjs", "private address"],
]);

/**
 * The location classes a repository path skips.
 * @param {string} path @returns {ReadonlySet<PrivateDataKind>}
 */
export const exemptClasses = (path) => {
  if (testFile.test(path) || testFolder.test(path)) return testFileKinds;
  const reviewed = reviewedLocationPaths.get(path);
  return new Set(reviewed === undefined ? [] : [reviewed]);
};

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
 * decoded, each with its class; the `exempt` classes skipped.
 * @param {string} text @param {ReadonlySet<PrivateDataKind>} exempt
 * @returns {ReadonlyArray<PrivateDataHit>}
 */
const locationHits = (text, exempt) => {
  const classes = locationClasses.filter(({ kind }) => !exempt.has(kind));
  return text
    .split("\n")
    .flatMap((line, index) =>
      classes
        .filter(({ test }) => asWrittenOrRead(line, test))
        .map(({ kind }) => ({ kind, line: index + 1 })),
    );
};

/**
 * The one matcher: every class in a text, by line. `path` names the
 * repository file the text is from, which may skip location classes
 * (see `exemptClasses`); text from no file (a message, a draft, a packed
 * file) gets every class.
 * @param {Readonly<{ scopes?: ReadonlyArray<string>; terms?: ReadonlyArray<string> }>} [policy]
 * @returns {Matcher}
 */
export const privateDataMatcher = ({ scopes = [], terms = [] } = {}) => {
  const termLines = lineMatcher(terms, scopes);
  return (text, path) => [
    ...locationHits(text, path === undefined ? new Set() : exemptClasses(path)),
    ...termLines(text).map((line) => ({
      kind: /** @type {const} */ ("private term"),
      line,
    })),
  ];
};
