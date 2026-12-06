const sourceControl = () => import("../index.js");

/** The source-control providers the Node reads through the person's own CLI. */
export const SOURCE_CONTROL_TREE = {
  groups: [
    [
      "source-control",
      "Source-control providers the Node reads through your own CLI.",
    ],
  ],
  leaves: [
    [
      "source-control status",
      1,
      "source-control.status",
      "Show each provider's CLI, sign-in and the command that fixes it.",
      {
        example: "maia --json source-control status",
        run: [sourceControl, "runSourceControlStatus"],
      },
    ],
  ],
} as const;
