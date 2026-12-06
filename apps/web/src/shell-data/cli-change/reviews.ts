import type {
  HarnessChangeBlockedReason,
  HarnessChangePreview,
} from "@maiaos/sdk";

import { executorNameOf } from "../../preview-shell/executor-icon";
import type { Review } from "../../preview-shell/skills";

import type { CliChangeConfirmed } from "./commands";

/** Why the Node offers nothing to confirm, after the CLI's name. */
const BLOCKED: Readonly<Record<HarnessChangeBlockedReason, string>> = {
  ["already-installed"]: "is already installed on this machine.",
  ["installed-another-way"]:
    "was installed another way: update it the way it was installed.",
  ["no-eligible-version"]: "has no newer release that is at least 7 days old.",
  ["not-installed"]: "is not installed on this machine: install it first.",
  ["not-on-node-path"]:
    "cannot be installed: the Node's PATH holds no per-user bin folder (~/.local/bin or ~/.npm-global/bin).",
  ["npm-missing"]:
    "cannot be installed: the Node finds no npm on this machine.",
};

/**
 * What a person confirms for a CLI install or update, in the Node's preview's
 * words: the exact release, its date and the folder, or why there is none.
 */
export const cliChangeReview = (preview: HarnessChangePreview): Review => {
  const name = executorNameOf(preview.executor);
  const install = preview.method === "harness.install.preview";
  if (preview.state === "blocked")
    return {
      blocked: `${name} ${BLOCKED[preview.reason]}${preview.hint === undefined ? "" : ` ${preview.hint}`}`,
      confirm: install ? "Install" : "Update",
      description: "",
      title: `${install ? "Install" : "Update"} ${name}`,
    };
  const { plan } = preview;
  const release = `${plan.version}, released ${plan.publishedAt.slice(0, 10)}`;
  return {
    confirm: install ? "Install" : "Update",
    description: `${
      plan.from === undefined
        ? `The Node installs ${name} ${release}`
        : `The Node updates ${name} from ${plan.from} to ${release}`
    }, for this user into ${plan.prefix}, with no admin rights (${plan.command}). It then approves the new binary for Sessions. Nothing changes until you confirm.`,
    title: `${install ? "Install" : "Update"} ${name} ${plan.version}?`,
  };
};

/** The Node's receipts for a confirmed install or update, in words. */
export const cliChangeReceipt = ({
  delivery,
  executor,
  installed,
  receipt,
}: Pick<CliChangeConfirmed, "delivery" | "executor" | "installed"> & {
  readonly receipt: Pick<CliChangeConfirmed["receipt"], "receiptId">;
}): string =>
  `${delivery === "duplicate" ? "Already done" : "Installed"}: ${executorNameOf(executor)} ${installed.version}, approved for Sessions. Receipt ${receipt.receiptId}.`;
