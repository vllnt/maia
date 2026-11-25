const principal = () => import("../index.js");

/** The bot principals of a Node: each holds one token and one role, and a person adds and revokes them. */
export const PRINCIPAL_TREE = {
  groups: [
    ["principal", "Manage the bot principals of a Node."],
    ["principal add", "Add a principal to a Node."],
  ],
  leaves: [
    [
      "principal add bot (<name> --role <operator|reader> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.principal.preview", "node.principal.confirm"],
      "Add a bot with one role and show its token once, after a preview.",
      { kind: "two-phase", run: [principal, "runPrincipalAdd"] },
    ],
    [
      "principal list",
      1,
      "node.principal.show",
      "List the principals, never a token.",
      { run: [principal, "runPrincipalList"] },
    ],
    [
      "principal revoke (<principal-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.principal.preview", "node.principal.confirm"],
      "Revoke one principal by its ID after a preview.",
      { kind: "two-phase", run: [principal, "runPrincipalRevoke"] },
    ],
  ],
} as const;
