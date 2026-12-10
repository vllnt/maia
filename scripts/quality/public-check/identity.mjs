/**
 * Who a commit names, and which addresses a public commit may carry. The one
 * implementation that the identity check of `pnpm public:check` (the whole
 * history) and the commit identity gate of CI (`change-guard.mjs identity`,
 * the commits a change adds) share, with the address scan both run on
 * commit messages. Nothing here prints an address unmasked.
 */

import { readFileSync } from "node:fs";
import { URL } from "node:url";

/** Commit trailers that name a person; the identity check owns them. */
export const trailerPattern =
  /^(co-authored-by|signed-off-by):[^<\n]*<([^>\n]*)>/gimu;

/**
 * The address the dependency bot signs off with, built from its parts so the
 * tree holds no address outside placeholder domains.
 */
export const dependencyBotSignOff = ["support", "github.com"].join("@");

/** A GitHub account's noreply address: `<id>+<login>@users.noreply.github.com`. */
const accountNoreply = /^\d+\+[\w-]+@users\.noreply\.github\.com$/u;

/** An address as text holds one: a local part, `@`, a dotted domain. */
const addressPattern = /[\w%+.-]+@(?:[a-z\d-]+\.)+[a-z]{2,}(?![\w-])/giu;

/**
 * Whether an address may stay: a placeholder domain (RFC 2606 names,
 * `example.<tld>`, and the special-use `internal`, `local`, `lan` and
 * `home.arpa`), a noreply form, or text that names no mailbox.
 * @param {string} address
 */
export const isPlaceholderAddress = (address) => {
  const [local = "", domain = ""] = address.toLowerCase().split("@");
  // Text shaped like an address that names no mailbox: an SSH remote
  // (`git@host`), a systemd unit instance, an image at a pixel density, a
  // patch, diff or tarball file name (`query-string@7.1.3.patch`).
  const noMailbox =
    local === "git" ||
    /\.(?:diff|gif|jpe?g|mount|patch|png|service|slice|socket|svg|target|tgz|timer|webp)$/u.test(
      domain,
    );
  return (
    noMailbox ||
    /(?:^|\.)(?:example|home\.arpa|internal|invalid|lan|local|localhost|test)$/u.test(
      domain,
    ) ||
    /(?:^|\.)example\.[a-z]+$/u.test(domain) ||
    domain === "users.noreply.github.com" ||
    // GitHub's own service addresses, which the identity check allows.
    ["noreply@github.com", "support@github.com"].includes(
      `${local}@${domain}`,
    ) ||
    /^no-?reply$/u.test(local)
  );
};

/**
 * The root zone's top-level domains, lower case: `top-level-domains.txt` is
 * the list IANA publishes at `data.iana.org/TLD/tlds-alpha-by-domain.txt`,
 * a version line then one name per line. Refresh it from there.
 */
const topLevelDomains = new Set(
  readFileSync(new URL("top-level-domains.txt", import.meta.url), "utf8")
    .toLowerCase()
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#")),
);

/** A domain label as a host name writes it: letters, digits and inner hyphens, at most 63. */
const hostLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u;

/**
 * Whether a match of the address pattern in a binary file names a mailbox:
 * the compressed bytes of an image fit the pattern by chance. A hit there is
 * a mailbox when its top-level domain exists (the root zone), each label of
 * its domain is a host name label, and its local part (without the
 * punctuation that the pattern drags in from the bytes before it) and the
 * label left of the top-level domain are each two characters or more.
 * @param {string} address
 */
const namesMailbox = (address) => {
  const [local = "", domain = ""] = address.toLowerCase().split("@");
  const labels = domain.split(".");
  return (
    topLevelDomains.has(labels.at(-1) ?? "") &&
    labels.every((label) => hostLabel.test(label)) &&
    (labels.at(-2) ?? "").length >= 2 &&
    local.replace(/^[^a-z\d]+/u, "").length >= 2
  );
};

/**
 * The 1-based lines of a text with an address outside placeholder domains. A
 * text file keeps every match; in a binary blob (`binary`: it holds a NUL
 * byte) a match counts when it names a mailbox.
 * @param {string} text
 * @param {Readonly<{ binary?: boolean }>} [options]
 * @returns {ReadonlyArray<Readonly<{ address: string; line: number }>>}
 */
export const addressesIn = (text, { binary = false } = {}) => {
  if (!text.includes("@")) return [];
  return text.split("\n").flatMap((line, index) => {
    if (!line.includes("@")) return [];
    return [...line.matchAll(addressPattern)]
      .map(([address]) => address)
      .filter((address) => !isPlaceholderAddress(address))
      .filter((address) => !binary || namesMailbox(address))
      .map((address) => ({ address, line: index + 1 }));
  });
};

/**
 * An address as a log may show it: `j***@e***.com`.
 * @param {string} address
 */
export const maskAddress = (address) => {
  const [local = "", domain = ""] = address.split("@");
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  return `${local.slice(0, 1)}***@${domain.slice(0, 1)}***.${tld}`;
};

/**
 * A commit or tag object's identities, its trailers included, and its
 * message without the trailers.
 * @param {string} text
 */
export const splitObject = (text) => {
  const end = text.indexOf("\n\n");
  const headers = end === -1 ? text : text.slice(0, end);
  const message = end === -1 ? "" : text.slice(end + 2);
  const own = [
    ...headers.matchAll(/^(author|committer|tagger) [^<\n]*<([^>\n]*)>/gmu),
  ].map(([, role = "", address = ""]) => ({ address, role }));
  const trailers = [...message.matchAll(trailerPattern)].map(
    ([, role = "", address = ""]) => ({ address, role: role.toLowerCase() }),
  );
  return {
    identities: [...own, ...trailers],
    message,
    untrailed: message.replaceAll(trailerPattern, ""),
  };
};

/**
 * The rule an address fits in a role, or "" when it fits none. A maintainer's
 * noreply address counts once `.mailmap` lists it; `anyAccount` accepts every
 * GitHub account's noreply address, as the gate on a change's commits does.
 * @param {string} role @param {string} address
 * @param {Readonly<{ anyAccount?: boolean; mailmap?: ReadonlySet<string> }>} [accepted]
 */
export const identityClass = (role, address, accepted = {}) => {
  const lower = address.toLowerCase();
  if (
    lower.endsWith("@users.noreply.github.com") &&
    accepted.mailmap?.has(lower)
  ) {
    return "mailmap";
  }
  if (/^(?:\d+\+)?[\w-]+\[bot\]@users\.noreply\.github\.com$/u.test(lower)) {
    return "bot";
  }
  if (accepted.anyAccount === true && accountNoreply.test(lower)) {
    return "noreply";
  }
  if (lower === "noreply@github.com" && role === "committer") {
    return "web merge";
  }
  if (lower === dependencyBotSignOff && role === "signed-off-by") {
    return "dependency bot sign-off";
  }
  return "";
};

/**
 * What a change's commits must fix, so the log names the way out.
 * @param {string} base the commit the change starts from
 */
export const identityFix = (base) =>
  `set your GitHub noreply address (GitHub settings, Emails: <id>+<login>@users.noreply.github.com) with git config user.email <address>, then rewrite the commits: git commit --amend --reset-author --no-edit for the last one, or git rebase --exec 'git commit --amend --reset-author --no-edit' ${base} for several (a Co-authored-by or Signed-off-by trailer needs the same address, and an address in the message comes out, both edited with git commit --amend); push the branch again`;

/**
 * The commits of `git rev-list --header` output that name an address outside
 * the rules: their author, committer, `Co-authored-by` and `Signed-off-by`,
 * and any other address their message holds outside placeholder domains, as
 * the address check of `pnpm public:check` reads it (a trailer it does not
 * own, an indented or malformed one, body text).
 * Each record is the raw header block, then the message indented four spaces.
 * @param {ReadonlyArray<string>} records
 * @returns {ReadonlyArray<string>}
 */
export const changeIdentityProblems = (records) =>
  records.flatMap((record) => {
    const sha = record.split("\n", 1)[0] ?? "";
    const commit = sha.slice(0, 8);
    const { identities, untrailed } = splitObject(
      record.slice(sha.length + 1).replaceAll(/^ {4}/gmu, ""),
    );
    return [
      ...identities
        .filter(
          ({ address, role }) =>
            identityClass(role, address, { anyAccount: true }) === "",
        )
        .map(
          ({ address, role }) =>
            `${commit} ${role} ${maskAddress(address)} is not a GitHub noreply address`,
        ),
      ...addressesIn(untrailed).map(
        ({ address, line }) =>
          `${commit} message line ${String(line)} holds the address ${maskAddress(address)}`,
      ),
    ];
  });
