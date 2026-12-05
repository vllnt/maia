const secret = () => import("../index.js");

/** Secrets a Session asks for by name and a person sets on the Node. */
export const SECRET_TREE = {
  groups: [
    ["secret", "Secrets a Session asks for by name; a person sets them."],
  ],
  leaves: [
    [
      "secret set (<name> [--origin <https origin> [--header <name>] [--workspace <id> --project <id>]] [--value-stdin] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["secret.set.preview", "secret.set.confirm"],
      "Set a named secret on this Node; the value stays off the command line.",
      { kind: "two-phase", run: [secret, "runSecretSet"] },
    ],
  ],
} as const;
