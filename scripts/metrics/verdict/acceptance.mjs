import { trailerValues } from "../../lib/commit-message.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";

/**
 * A developer accepts a regression in Git, not by raising a threshold: a
 * commit in the compared range carries a trailer that names the metric and
 * the reason.
 *
 *     Metrics-Accepted: cli.standalone.bytes The hold command adds 2 KiB (S20)
 *     Metrics-Accepted: dependencies.production[@maiaos/cli] The owner approved it (D-064)
 *
 * A metric with subjects (a package, an export) needs its exact
 * `metric[subject]` key; a key without the subject accepts nothing.
 */

export const acceptanceTrailer = "Metrics-Accepted";

const acceptancePattern =
  /^([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+(?:\[[^\]\s]+\])?)\s+(\S.*)$/u;

/**
 * Accepted metric keys and their reasons; a line without a reason accepts
 * nothing.
 * @param {string} trailers trailer values, one per line
 * @returns {ReadonlyMap<string, string>}
 */
export const parseAcceptances = (trailers) =>
  new Map(
    trailers
      .split("\n")
      .map((line) => acceptancePattern.exec(line.trim()))
      .flatMap((match) =>
        match?.[1] === undefined || match[2] === undefined
          ? []
          : [/** @type {const} */ ([match[1], match[2].trim()])],
      ),
  );

/**
 * The acceptances in the commits after `base`, up to HEAD, in the last
 * paragraph of a message or wherever a squash merge put them. None when the base is not in the fetched
 * history.
 * @param {string} root @param {string} base
 * @returns {ReadonlyMap<string, string>}
 */
export const readAcceptances = (root, base) => {
  const result = runRepositoryGit({
    arguments: ["log", "-z", "--format=%B", `${base}..HEAD`],
    cwd: root,
    maximumBufferBytes: 16 * 1024 * 1024,
  });
  return result.status === 0
    ? parseAcceptances(
        trailerValues(result.stdout, acceptanceTrailer).join("\n"),
      )
    : new Map();
};

/**
 * The acceptances in the commits after `since`, up to HEAD: the commits of
 * one change. A shallow checkout can hide the shared ancestry of an old
 * branch, which would pull older commits (and their trailers) into the
 * range, so this fails instead of reading one.
 * @param {string} root @param {string} since
 * @returns {ReadonlyMap<string, string>}
 */
export const readOwnAcceptances = (root, since) => {
  const shallow = runRepositoryGit({
    arguments: ["rev-parse", "--is-shallow-repository"],
    cwd: root,
  });
  if (shallow.status !== 0 || shallow.stdout.trim() !== "false") {
    throw new Error(
      `Cannot tell which commits belong to this change in a shallow checkout; fetch the full history to count trailers after ${since}.`,
    );
  }
  return readAcceptances(root, since);
};
