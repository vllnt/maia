const github = () => import("../index.js");

/** A Session's pull request: linked, read and watched through the host's signed-in `gh` CLI, or a GitHub App Connection (D-461). */
export const PR_TREE = {
  groups: [["pr", "Pull requests a Session works on."]],
  leaves: [
    [
      "pr link <session-id> [--connection <github-id>] --repository <owner/name> --number <1..1000000000> [--command-id <id>]",
      1,
      "pr.link",
      "Link a Session to a pull request the Node reads.",
      { route: "<session-id>", run: [github, "runPrLink"] },
    ],
    [
      "pr status <session-id>",
      1,
      "pr.status",
      "Show a Session's pull requests and what the Node last saw.",
      { route: "<session-id>", run: [github, "runPrStatus"] },
    ],
    [
      "pr watch <link-id> --expected-revision <revision> [--author <login>...] [--off] [--command-id <id>]",
      1,
      "pr.watch",
      "Watch a linked pull request; --off stops watching.",
      { run: [github, "runPrWatch"] },
    ],
  ],
} as const;
