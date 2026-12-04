import type { CodeHostAccess } from "@maiaos/protocol";

import { BlockedNote } from "../onboarding";
import { ActionButton } from "../settings";

type Refused = Exclude<CodeHostAccess, { readonly state: "connected" }>;

const TITLES: Readonly<Record<Refused["state"], string>> = {
  gh_missing: "GitHub CLI not found",
  gh_signed_out: "Not signed in to GitHub",
  host_authority_off: "GitHub reads are off on this Node",
  no_access: "No access to the repository",
  no_remote: "No remote to read",
  not_supported: "Not a GitHub repository",
  rate_limited: "GitHub is rate limiting the Node",
  unavailable: "GitHub did not answer",
};

/**
 * Why the Node cannot read the repository, in place of the lists: the
 * reason, the command that fixes it as copyable text when there is one, and
 * "Check again", which asks GitHub now.
 */
export const AccessRefused = ({
  access,
  onCheckAgain,
}: {
  readonly access: Refused;
  readonly onCheckAgain: () => void;
}) => (
  <div className="pb-3">
    <BlockedNote
      blocked={{
        reason: access.reason,
        ...("command" in access && access.command !== undefined
          ? { command: access.command }
          : {}),
      }}
      title={TITLES[access.state]}
    />
    <div className="px-4">
      <ActionButton onClick={onCheckAgain}>Check again</ActionButton>
    </div>
  </div>
);
