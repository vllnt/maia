const pairing = () => import("../index.js");

/** One-time codes that pair a client to this Node with one role, and the credentials they become. These `node pair` rows join `NODE_TREE`, which owns the `node` root command. */
export const PAIRING_TREE = {
  groups: [],
  leaves: [
    [
      "node pair (--role <operator|reader> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.pairing.preview", "node.pairing.confirm"],
      "Mint a one-time code that pairs one client, after a preview.",
      { kind: "two-phase", run: [pairing, "runPair"] },
    ],
    [
      "node pair list",
      1,
      "node.pairing.show",
      "List the pairings, never a code or a credential.",
      { run: [pairing, "runPairList"] },
    ],
    [
      "node pair revoke (<pairing-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.pairing.preview", "node.pairing.confirm"],
      "Revoke one pairing by its ID after a preview.",
      { kind: "two-phase", run: [pairing, "runPairRevoke"] },
    ],
    [
      "node pair redeem <origin> --client <id> --credential-file <path> --code-stdin [--command-id <id>]",
      1,
      "node.pairing.redeem",
      "Redeem a code from standard input into a new credential file.",
      { remote: false, run: [pairing, "runPairRedeem"] },
    ],
  ],
} as const;
