/**
 * Who a commit names, and which addresses a public commit may carry. The one
 * implementation that the identity check of `pnpm public:check` (the whole
 * history) and the commit identity gate of CI (`change-guard.mjs identity`,
 * the commits a change adds) share, with the address scan both run on
 * commit messages. Nothing here prints an address unmasked.
 */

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
 * The 1-based lines of a text with an address outside placeholder domains.
 * @param {string} text
 * @returns {ReadonlyArray<Readonly<{ address: string; line: number }>>}
 */
export const addressesIn = (text) => {
  if (!text.includes("@")) return [];
  return text.split("\n").flatMap((line, index) => {
    if (!line.includes("@")) return [];
    return [...line.matchAll(addressPattern)]
      .map(([address]) => address)
      .filter((address) => !isPlaceholderAddress(address))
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
 * A commit or tag object's header block, its identities (trailers included,
 * each with its message line), and its message with and without trailers.
 * @param {string} text
 */
export const splitObject = (text) => {
  const end = text.indexOf("\n\n");
  const headers = end === -1 ? text : text.slice(0, end);
  const message = end === -1 ? "" : text.slice(end + 2);
  const own = [
    ...headers.matchAll(/^(author|committer|tagger) [^<\n]*<([^>\n]*)>/gmu),
  ].map(([, role = "", address = ""]) => ({ address, line: 0, role }));
  // A trailer keeps its 1-based message line; a header's line is 0.
  const trailers = [...message.matchAll(trailerPattern)].map(
    ({ 1: role = "", 2: address = "", index }) => ({
      address,
      line: message.slice(0, index).split("\n").length,
      role: role.toLowerCase(),
    }),
  );
  return {
    headers,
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
 * The addresses outside the rules in one object (`splitObject` reads it):
 * its author, committer or tagger, `Co-authored-by` and `Signed-off-by`, and
 * any other address its message holds outside placeholder domains, as the
 * address check of `pnpm public:check` reads it (a trailer it does not own,
 * an indented or malformed one, body text). Each finding starts with `label`.
 * A draft text has no header block: pass it after a blank line.
 * @param {string} label @param {string} text
 * @returns {ReadonlyArray<string>}
 */
export const objectIdentityProblems = (label, text) => {
  const { identities, untrailed } = splitObject(text);
  return [
    ...identities
      .filter(
        ({ address, role }) =>
          identityClass(role, address, { anyAccount: true }) === "",
      )
      .map(
        ({ address, line, role }) =>
          `${label} ${role} ${maskAddress(address)} is not a GitHub noreply address${line > 0 ? ` (message line ${String(line)})` : ""}`,
      ),
    ...addressesIn(untrailed).map(
      ({ address, line }) =>
        `${label} message line ${String(line)} holds the address ${maskAddress(address)}`,
    ),
  ];
};

/**
 * One record of `git rev-list --header` output: the commit id, then the raw
 * header block and the message indented four spaces, which this undoes.
 * @param {string} record
 */
export const recordObject = (record) => {
  const sha = record.split("\n", 1)[0] ?? "";
  return {
    sha,
    text: record.slice(sha.length + 1).replaceAll(/^ {4}/gmu, ""),
  };
};

/**
 * The problems of `git rev-list --header` output's commits.
 * @param {ReadonlyArray<string>} records
 * @returns {ReadonlyArray<string>}
 */
export const changeIdentityProblems = (records) =>
  records.flatMap((record) => {
    const { sha, text } = recordObject(record);
    return objectIdentityProblems(sha.slice(0, 8), text);
  });
