import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import process from "node:process";

import { gitFixtureLocalEnvironmentVariables } from "../../lib/git-fixture-environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";

/**
 * The one pass over the repository's history: every object every ref
 * reaches, read once with `git cat-file --batch-all-objects`. It collects
 * what the identity, address and private-term checks judge: identities, the
 * address hits outside placeholder domains and the term hits, each named by
 * its object and, for a blob or tree, a path that holds it. No term leaves
 * this module.
 */

/** A ref the scan leaves out: the stash is local work, never pushed. */
const localReferences = new Set(["refs/stash"]);

/** Commit trailers that name a person; the identity check owns them. */
const trailerPattern = /^(co-authored-by|signed-off-by):[^<\n]*<([^>\n]*)>/gimu;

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
 * An address as a log may show it: `j***@e***.com`.
 * @param {string} address
 */
export const maskAddress = (address) => {
  const [local = "", domain = ""] = address.split("@");
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  return `${local.slice(0, 1)}***@${domain.slice(0, 1)}***.${tld}`;
};

/**
 * @param {string} gitDirectory @param {ReadonlyArray<string>} arguments_
 * @param {string} [input]
 */
export const gitText = (gitDirectory, arguments_, input) => {
  const run = runRepositoryGit({
    arguments: arguments_,
    cwd: gitDirectory,
    input,
    maximumBufferBytes: 256 * 1024 * 1024,
  });
  if (run.status !== 0) {
    throw new Error(`git ${arguments_[0] ?? ""} failed: ${run.stderr.trim()}`);
  }
  return run.stdout;
};

/** Every ref of the repository but local ones. @param {string} gitDirectory */
export const listReferences = (gitDirectory) =>
  gitText(gitDirectory, ["for-each-ref", "--format=%(refname)"])
    .split("\n")
    .filter((name) => name !== "" && !localReferences.has(name));

/**
 * Every object the refs reach, with a path that holds it for a blob or tree.
 * @param {string} gitDirectory @param {ReadonlyArray<string>} references
 * @returns {Map<string, string>}
 */
const reachableObjects = (gitDirectory, references) => {
  if (references.length === 0) return new Map();
  const listing = gitText(
    gitDirectory,
    ["rev-list", "--objects", "--stdin"],
    `${references.join("\n")}\n`,
  );
  return new Map(
    listing
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const space = line.indexOf(" ");
        if (space === -1) return [line, ""];
        return [line.slice(0, space), line.slice(space + 1)];
      }),
  );
};

/**
 * @typedef {Readonly<{ body: Buffer; id: string; type: string }>} GitObject
 * @typedef {{
 *   buffered: number;
 *   chunks: Array<Buffer>;
 *   header: { id: string; size: number; type: string } | undefined;
 * }} StreamState
 */

/** The buffered bytes as one buffer; chunks join once per object. @param {StreamState} state */
const joined = (state) => {
  const whole =
    state.chunks.length === 1
      ? state.chunks[0]
      : Buffer.concat(state.chunks, state.buffered);
  state.chunks = whole === undefined ? [] : [whole];
  return whole ?? Buffer.alloc(0);
};

/** @param {StreamState} state @param {Buffer} whole @param {number} start */
const keepFrom = (state, whole, start) => {
  const rest = whole.subarray(start);
  state.chunks = [rest];
  state.buffered = rest.length;
};

/**
 * Hands every whole object in the buffer to `visit`, header then body.
 * @param {StreamState} state @param {(object: GitObject) => void} visit
 */
const drain = (state, visit) => {
  if (state.header === undefined) {
    const whole = joined(state);
    const end = whole.indexOf(10);
    if (end === -1) return;
    const [id = "", type = "", size = "0"] = whole
      .subarray(0, end)
      .toString("latin1")
      .split(" ");
    state.header = { id, size: Number(size), type };
    keepFrom(state, whole, end + 1);
  }
  const { buffered, header } = state;
  if (buffered < header.size + 1) return;
  const whole = joined(state);
  visit({
    body: whole.subarray(0, header.size),
    id: header.id,
    type: header.type,
  });
  keepFrom(state, whole, header.size + 1);
  state.header = undefined;
  drain(state, visit);
};

/**
 * `git cat-file` on every object, in the repository at `gitDirectory`
 * whatever Git variables the caller holds.
 * @param {string} gitDirectory
 */
const spawnCatFile = (gitDirectory) =>
  spawn("git", ["cat-file", "--batch-all-objects", "--batch", "--unordered"], {
    cwd: gitDirectory,
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !gitFixtureLocalEnvironmentVariables.includes(name),
      ),
    ),
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * Streams every object of `git cat-file --batch-all-objects --batch` to
 * `visit`, in pack order.
 * @param {string} gitDirectory @param {(object: GitObject) => void} visit
 * @returns {Promise<void>}
 */
const streamObjects = (gitDirectory, visit) =>
  new Promise((resolve, reject) => {
    const child = spawnCatFile(gitDirectory);
    /** @type {StreamState} */
    const state = { buffered: 0, chunks: [], header: undefined };
    /** @type {Array<string>} */
    const errors = [];
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      state.chunks.push(chunk);
      state.buffered += chunk.length;
      drain(state, visit);
    });
    child.stderr.on("data", (/** @type {Buffer} */ chunk) => {
      errors.push(chunk.toString("utf8"));
    });
    child.on("error", reject);
    child.on("close", (status) => {
      if (status === 0) resolve();
      else reject(new Error(`git cat-file failed: ${errors.join("").trim()}`));
    });
  });

/** @param {Buffer} body */
const decode = (body) => body.toString(body.includes(0) ? "latin1" : "utf8");

/**
 * The 1-based lines of a text with an address outside placeholder domains.
 * @param {string} text
 * @returns {ReadonlyArray<Readonly<{ address: string; line: number }>>}
 */
const addressesIn = (text) => {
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
 * A commit or tag object's identities, its trailers included, and its
 * message without the trailers.
 * @param {string} text
 */
const splitObject = (text) => {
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
 * @typedef {Readonly<{ address: string; object: string; role: string }>} Identity
 * @typedef {Readonly<{ address: string; line: number; object: string; path: string }>} AddressHit
 * @typedef {Readonly<{
 *   branchOrTag: boolean;
 *   kind: string;
 *   lines: ReadonlyArray<number>;
 *   object: string;
 *   path: string;
 * }>} TermHit
 *   `kind` is the object type; `lines` is empty for a tree, whose file names hold the term
 * @typedef {Readonly<{ lines: ReadonlyArray<number>; term: string }>} TermMatch
 * @typedef {(text: string) => ReadonlyArray<TermMatch>} TermFinder
 * @typedef {{
 *   addressHits: Array<AddressHit>;
 *   blobs: number;
 *   commits: number;
 *   identities: Array<Identity>;
 *   referenceNames: ReadonlyArray<string>;
 *   references: number;
 *   tags: number;
 *   termHits: Array<TermHit>;
 * }} History
 * @typedef {Readonly<{
 *   branchesAndTags: ReadonlySet<string>;
 *   findTerms: TermFinder;
 *   reachable: ReadonlyMap<string, string>;
 *   skipTermsAt: string;
 * }>} Scan
 */

/** Refs a rewrite of the history moves: branches, remote branches and tags. */
const rewritable = /^refs\/(?:heads|remotes|tags)\//u;

/** The file names of a tree object, one per line. @param {Buffer} body */
const treeNames = (body) =>
  [...body.toString("latin1").matchAll(/\d+ ([^\0]*)\0[\s\S]{20}/gu)]
    .map(([, name = ""]) => name)
    .join("\n");

/**
 * Adds the term hits of one object's text to the history.
 * @param {History} history @param {Scan} scan @param {Readonly<{ id: string; kind: string; path: string; text: string }>} found
 */
const recordTerms = (
  history,
  { branchesAndTags, findTerms },
  { id, kind, path, text },
) => {
  findTerms(text).forEach(({ lines }) => {
    history.termHits.push({
      branchOrTag: branchesAndTags.has(id),
      kind,
      lines: kind === "tree" ? [] : lines,
      object: id,
      path,
    });
  });
};

/**
 * Adds what one object holds to the history.
 * @param {History} history @param {Scan} scan @param {GitObject} object
 */
const record = (history, scan, { body, id, type }) => {
  const path = scan.reachable.get(id) ?? "";
  if (type === "tree") {
    recordTerms(history, scan, { id, kind: type, path, text: treeNames(body) });
    return;
  }
  if (type !== "blob" && type !== "commit" && type !== "tag") return;
  const text = decode(body);
  const { identities, message, untrailed } =
    type === "blob"
      ? { identities: [], message: text, untrailed: text }
      : splitObject(text);
  if (type === "blob") history.blobs += 1;
  else history[type === "commit" ? "commits" : "tags"] += 1;
  identities.forEach((identity) =>
    history.identities.push({ ...identity, object: id }),
  );
  addressesIn(untrailed).forEach((hit) =>
    history.addressHits.push({ ...hit, object: id, path }),
  );
  if (path === scan.skipTermsAt && type === "blob") return;
  recordTerms(history, scan, { id, kind: type, path, text: message });
};

/**
 * Reads every object every ref reaches, once, and marks the hits that a
 * branch or tag reaches: pull request refs stay on the host after a rewrite.
 * @param {Readonly<{ findTerms: TermFinder; gitDirectory: string; skipTermsAt: string }>} input
 *   `skipTermsAt` is the path of the planted term fixture, which always matches
 * @returns {Promise<History>}
 */
export const scanHistory = async ({ findTerms, gitDirectory, skipTermsAt }) => {
  const references = listReferences(gitDirectory);
  const reachable = reachableObjects(gitDirectory, references);
  const moved = references.filter((name) => rewritable.test(name));
  const branchesAndTags = new Set(reachableObjects(gitDirectory, moved).keys());
  /** @type {History} */
  const history = {
    addressHits: [],
    blobs: 0,
    commits: 0,
    identities: [],
    referenceNames: references,
    references: references.length,
    tags: 0,
    termHits: [],
  };
  const scan = { branchesAndTags, findTerms, reachable, skipTermsAt };
  await streamObjects(gitDirectory, (object) => {
    if (reachable.has(object.id)) record(history, scan, object);
  });
  return history;
};

/**
 * A ref that reaches each commit, as `git name-rev` names it, for findings.
 * @param {string} gitDirectory @param {ReadonlyArray<string>} commits
 * @returns {ReadonlyMap<string, string>}
 */
export const nameCommits = (gitDirectory, commits) => {
  const unique = [...new Set(commits)].slice(0, 500);
  if (unique.length === 0) return new Map();
  const names = gitText(gitDirectory, [
    "name-rev",
    "--name-only",
    "--exclude=refs/stash",
    ...unique,
  ]).split("\n");
  return new Map(unique.map((commit, index) => [commit, names[index] ?? ""]));
};
