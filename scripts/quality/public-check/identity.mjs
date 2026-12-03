/**
 * Who a commit names, and which addresses a public commit may carry. The one
 * implementation that the identity check of `pnpm public:check` (the whole
 * history) and the commit identity gate of CI (`change-guard.mjs identity`,
 * the commits a change adds) share. Nothing here prints an address unmasked.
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
  `set your GitHub noreply address (GitHub settings, Emails: <id>+<login>@users.noreply.github.com) with git config user.email <address>, then rewrite the commits: git commit --amend --reset-author --no-edit for the last one, or git rebase --exec 'git commit --amend --reset-author --no-edit' ${base} for several (a Co-authored-by or Signed-off-by trailer needs the same address, edited with git commit --amend); push the branch again`;

/**
 * The commits of `git rev-list --header` output that name an address outside
 * the rules: their author, committer, `Co-authored-by` and `Signed-off-by`.
 * Each record is the raw header block, then the message indented four spaces.
 * @param {ReadonlyArray<string>} records
 * @returns {ReadonlyArray<string>}
 */
export const changeIdentityProblems = (records) =>
  records.flatMap((record) => {
    const sha = record.split("\n", 1)[0] ?? "";
    const { identities } = splitObject(
      record.slice(sha.length + 1).replaceAll(/^ {4}/gmu, ""),
    );
    return identities
      .filter(
        ({ address, role }) =>
          identityClass(role, address, { anyAccount: true }) === "",
      )
      .map(
        ({ address, role }) =>
          `${sha.slice(0, 8)} ${role} ${maskAddress(address)} is not a GitHub noreply address`,
      );
  });
