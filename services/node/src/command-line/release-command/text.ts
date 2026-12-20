import type { PruneReport } from "../../release/index.js";

import type { NodeReleaseResult } from "./result.js";

const formatStatus = (
  result: Extract<NodeReleaseResult, { command: "release.status" }>,
): string => {
  const selected =
    result.selected === undefined
      ? "Selected: none."
      : `Selected: ${result.selected.version} for profile ${result.selected.profile}${result.selected.previous === undefined ? "" : ` (previous: ${result.selected.previous})`}, run by ${result.selected.interpreter}.`;
  const installed =
    result.installed.length === 0
      ? "Installed: none."
      : `Installed: ${result.installed.join(", ")}.`;
  const incomplete =
    result.incomplete.length === 0
      ? ""
      : `Interrupted installs to clear by running 'release install' again: ${result.incomplete.join(", ")}.\n`;
  const unfinished = (result.unfinished ?? [])
    .map(
      ({ id, to }) =>
        `Unfinished update ${id} to ${to}: run 'release update ${to} --profile ${result.selected?.profile ?? "<name>"} --yes' to finish it.\n`,
    )
    .join("");
  return `${selected}\n${installed}\n${incomplete}${unfinished}This reports the selected version, not whether a Node is running or ready.\n`;
};

/** The line that names the installed versions a command removed, or nothing. */
const prunedLine = (pruned: PruneReport | undefined): string =>
  pruned === undefined
    ? ""
    : [
        pruned.removed.length === 0
          ? ""
          : `Removed installed versions: ${pruned.removed.join(", ")}.\n`,
        ...pruned.failed.map(
          ({ error, version }) => `Could not remove ${version}: ${error}\n`,
        ),
        pruned.skipped === undefined ? "" : `${pruned.skipped}\n`,
      ].join("");

/** The end of a line that says the command changed nothing, unless the clean-up removed or moved aside versions, which the next lines list. */
const unchangedEnd = (pruned: PruneReport | undefined): string =>
  pruned === undefined ||
  (pruned.removed.length === 0 && pruned.failed.length === 0)
    ? "; nothing was changed."
    : ".";

const formatUse = (
  result: Extract<NodeReleaseResult, { command: "release.use" }>,
): string => {
  const { applied, plan, pruned, restored } = result;
  if (plan.unchanged) {
    return `${plan.to} is already selected for profile ${plan.profile}${unchangedEnd(pruned)}\n`;
  }
  if (applied) {
    return `${restored === undefined ? "" : `${restored}\n`}Selected ${plan.to} for profile ${plan.profile} (was ${plan.from ?? "none"}). Start the Node again through the launcher in bin/.\n`;
  }
  const schema =
    plan.state.schemaVersion === undefined
      ? ""
      : ` (schema ${String(plan.state.schemaVersion)})`;
  const restore =
    plan.restore === undefined
      ? ""
      : `\n  restore      migration-backups/${plan.restore.backup} (schema ${String(plan.restore.schemaVersion)}), before the switch`;
  return `Preview, nothing was changed.
  profile      ${plan.profile}
  from         ${plan.from ?? "none"}
  to           ${plan.to}
  interpreter  ${plan.interpreter}
  data         ${plan.state.verdict}${schema}${restore}
  digest       ${plan.digest}
Apply it with '--yes', pipe this preview (with '--json') to '--confirm-stdin', or confirm this exact plan:
  maia-node release use ${plan.to} --profile ${plan.profile} --confirm-digest ${plan.digest}
`;
};

const RESTART_NOTE =
  "Restart the Node through the launcher in bin/; a running Node keeps the old version until then.";

type UpdateOutcome = Extract<NodeReleaseResult, { command: "release.update" }>;

const formatPreview = (
  result: UpdateOutcome,
): string => `Preview: ${result.to} is installed and nothing is selected yet.
  profile      ${result.profile}
  from         ${result.plan?.from ?? "none"}
  to           ${result.to}
  data         ${result.plan?.state.verdict ?? "unknown"}
  expires      ${result.expiresAt ?? "unknown"}
Apply it with '--yes', pipe this preview (with '--json') to '--confirm-stdin', or confirm this exact preview:
  maia-node release update ${result.to} --profile ${result.profile} --confirm-digest ${result.confirmation ?? ""}
`;

const formatUpdate = (result: UpdateOutcome): string => {
  const { applied, profile, pruned, resumed, state, to } = result;
  if (state === "unchanged") {
    return `${to} is already selected for profile ${profile}${unchangedEnd(pruned)}\n`;
  }
  if (state === "planned") return formatPreview(result);
  if (state === "superseded") {
    return `The update to ${to} for profile ${profile} finished earlier, and the selection has changed since${unchangedEnd(pruned)} See 'maia-node release status'.\n`;
  }
  const done = applied
    ? `Selected ${to} for profile ${profile}${resumed ? " (finished an earlier update)" : ""}.`
    : `The update to ${to} for profile ${profile} is already selected; nothing more to do.`;
  return `${done} ${RESTART_NOTE} To go back: 'maia-node release use previous --profile ${profile}'.\n`;
};

const formatOutcome = (result: NodeReleaseResult): string => {
  if (result.command === "release.status") return formatStatus(result);
  if (result.command === "release.use") return formatUse(result);
  if (result.command === "release.update") return formatUpdate(result);
  return result.alreadyInstalled
    ? `${result.version} is already installed${unchangedEnd(result.pruned)}\n`
    : `Installed ${result.version}. Select it with 'maia-node release use ${result.version} --profile <name>'.\n`;
};

/** The text a person reads for a release command's result. */
export const formatRelease = (result: NodeReleaseResult): string =>
  `${formatOutcome(result)}${"pruned" in result ? prunedLine(result.pruned) : ""}`;
