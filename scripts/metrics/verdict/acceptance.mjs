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
 * A metric without `[subject]` accepts every subject of that metric.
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
