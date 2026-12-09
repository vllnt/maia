const github = () => import("../index.js");

/** A Session's pull request: linked, read, watched and unlinked through the host's signed-in `gh` CLI, or a GitHub App Connection (D-461). */
export const PR_TREE = {
  groups: [
    ["pr", "Pull requests a Session works on."],
    ["pr checks", "A linked pull request's failed checks."],
    ["pr checks log", "The end of the failed checks' logs."],
  ],
  leaves: [
    [
      "pr checks log read <link-id> [--check-run <check-run-id>]",
      1,
      "pr.checks.log.read",
      "Show the end of the head commit's failed check logs, or one check's.",
      { run: [github, "runPrChecksLogs"] },
    ],
    [
      "pr checks rerun (<link-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["pr.checks.rerun.preview", "pr.checks.rerun.confirm"],
      "Rerun the head commit's failed Actions jobs after a preview.",
      { kind: "two-phase", run: [github, "runPrChecksRerun"] },
    ],
    [
      "pr link <session-id> [<url>] [--repository <owner/name> --number <1..1000000000>] [--connection <github-id>] [--command-id <id>]",
      1,
      "pr.link",
      "Link a Session to a pull request by address, or repository and number.",
      { route: "<session-id>", run: [github, "runPrLink"] },
    ],
    [
      "pr merge ((<url> | --repository <owner/name> --number <1..1000000000>) [--method <squash|merge|rebase>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["pr.merge.preview", "pr.merge.confirm"],
      "Merge an open pull request at the head you read, after a preview.",
      {
        example:
          "maia --json pr merge https://github.com/acme/app/pull/7 --dry-run",
        kind: "two-phase",
        run: [github, "runPrMerge"],
      },
    ],
    [
      "pr status <session-id>",
      1,
      "pr.status",
      "Show a Session's pull requests, their state and checks.",
      { route: "<session-id>", run: [github, "runPrStatus"] },
    ],
    [
      "pr unlink <link-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "pr.unlink",
      "Unlink a pull request from its Session; the Node stops watching it.",
      { run: [github, "runPrUnlink"] },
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
