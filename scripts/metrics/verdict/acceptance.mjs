import {
  descriptionTrailerValues,
  trailerValues,
} from "../../lib/github/commit-message.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";

/**
 * A developer accepts a regression in Git, not by raising a threshold: a
 * commit in the compared range carries a trailer that names the metric and
 * the reason, or a pull request's description does in its last paragraph,
 * which the merge queue's squash message keeps.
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
 * paragraph of a message or wherever a squash merge put them, and in the last
 * paragraph of `description`. The commits give none when the base is not in
 * the fetched history.
 * @param {string} root @param {string} base @param {string} [description]
 * @returns {ReadonlyMap<string, string>}
 */
export const readAcceptances = (root, base, description = "") => {
  const result = runRepositoryGit({
    arguments: ["log", "-z", "--format=%B", `${base}..HEAD`],
    cwd: root,
    maximumBufferBytes: 16 * 1024 * 1024,
  });
  return parseAcceptances(
    [
      ...trailerValues(
        result.status === 0 ? result.stdout : "",
        acceptanceTrailer,
      ),
      ...descriptionTrailerValues(description, acceptanceTrailer),
    ].join("\n"),
  );
};

/**
 * Throws in a shallow checkout. It can hide the shared ancestry of an old
 * branch, which would pull older commits (and their trailers) into the
 * commits after `since`, so a reader of one change's trailers fails instead.
 * @param {string} root @param {string} since
 */
export const assertFullHistory = (root, since) => {
  const shallow = runRepositoryGit({
    arguments: ["rev-parse", "--is-shallow-repository"],
    cwd: root,
  });
  if (shallow.status !== 0 || shallow.stdout.trim() !== "false") {
    throw new Error(
      `Cannot tell which commits belong to this change in a shallow checkout; fetch the full history to count trailers after ${since}.`,
    );
  }
};

/**
 * The acceptances in the commits after `since`, up to HEAD: the commits of
 * one change, read in a full checkout.
 * @param {string} root @param {string} since @param {string} [description]
 * @returns {ReadonlyMap<string, string>}
 */
export const readOwnAcceptances = (root, since, description = "") => {
  assertFullHistory(root, since);
  return readAcceptances(root, since, description);
};
