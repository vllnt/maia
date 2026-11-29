import type { TreeFragment } from "../../command-tree/index.js";

const connection = () => import("../index.js");
const login = () => import("../../login/index.js");
const integration = () => import("../../integration/index.js");
const provider = () => import("../../provider/index.js");
const github = () => import("../../github/index.js");

const loginRunner = [login, "runLogin"] as const;

/** Sign-in, worker accounts, vendor executables and model-provider pools. */
export const CONNECTION_TREE: TreeFragment = {
  groups: [
    ["executors", "Executors and the accounts they run on."],
    ["connection", "Worker account Connections."],
    ["connection login", "Sign-ins the Node starts."],
    ["connection usage", "A Connection's usage."],
    ["connection models", "Models a Connection offers."],
    ["connection capacity", "A Connection's Session limit."],
    ["connection grant", "Grants."],
    ["connection pool", "Pools."],
    [
      "connection github",
      "GitHub App Connections the Node reads pull requests with.",
    ],
    ["connection update-policy", "Vendor CLI update proposals."],
    ["integration", "Approve vendor executables."],
    ["integration plan", "Plan approving a vendor executable."],
    ["integration status", "A vendor integration's status."],
    ["integration apply", "Approve a vendor executable with a plan."],
    ["integration remove", "Remove a vendor integration."],
    ["provider", "Model providers."],
    ["provider pool", "Model-provider pools."],
  ],
  leaves: [
    [
      "setup [--config <path> | --max-sessions <1..64>] [--non-interactive] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["connection.system.preview", "connection.system.confirm"],
      "Use installed vendor CLIs as system-default accounts.",
      {
        example: "maia setup --max-sessions 4",
        kind: "two-phase",
        run: [connection, "runSetup"],
      },
    ],
    [
      "executors list [--refresh]",
      1,
      "connection.executors.list",
      "List executors with each account's sign-in state, usage and models.",
      {
        example: "maia --json executors list --refresh",
        run: [connection, "runExecutorsList"],
      },
    ],
    [
      "executors show <executor-id> [--refresh]",
      1,
      "connection.executors.show",
      "Show an executor's capabilities and its accounts.",
      {
        example: "maia --json executors show <executor-id> --refresh",
        run: [connection, "runExecutorsShow"],
      },
    ],
    [
      "executors detect",
      1,
      "harness.installed.list",
      "Detect the harness CLIs on the Node's machine.",
      { run: [connection, "runExecutorsDetect"] },
    ],
    [
      "login",
      1,
      "",
      "List worker accounts and model providers.",
      { kind: "composite", run: loginRunner },
    ],
    [
      "login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..64>]",
      1,
      "",
      "Add or re-sign a Claude Code or Codex account.",
      {
        example: "maia login codex --name codex-2 --device-code",
        kind: "composite",
        run: loginRunner,
      },
    ],
    [
      "login <model-provider> [--api-key-stdin]",
      1,
      "",
      "Sign in a model provider for Maia's agent.",
      { kind: "composite", run: loginRunner },
    ],
    [
      "login gateway --name <name> --base-url <url> (--api-key-stdin | --api-key-env <name>) [--max-sessions <1..64>] [--command-id <id>]",
      1,
      "connection.gateway.create",
      "Add a gateway Connection with its key from stdin or a Node variable.",
      {
        example:
          "maia login gateway --name gw --base-url https://gateway.example.com --api-key-env MAIA_GATEWAY_API_KEY",
        run: [login, "runLoginGateway"],
      },
    ],
    [
      "connection create --name <name> --harness <executor-id> --root <maia-managed|system-default> [--max-sessions <1..64>] [--command-id <id>]",
      1,
      "connection.create",
      "Create a worker account Connection.",
      { run: [connection, "runConnectionCreate"] },
    ],
    [
      "connection list [--limit <1..100>] [--after <cursor>]",
      1,
      "connection.list",
      "List Connections.",
      {
        example: "maia --json connection list",
        run: [connection, "runConnectionList"],
      },
    ],
    [
      "connection show <connection>",
      1,
      "connection.show",
      "Show one Connection by name or ID.",
      { run: [connection, "runConnectionShow"] },
    ],
    [
      "connection detect [--refresh]",
      1,
      ["connection.detect", "connection.upkeep.refresh"],
      "Detect installed vendor CLIs and newer versions.",
      {
        example: "maia --json connection detect --refresh",
        kind: "composite",
        run: [connection, "runConnectionDetect"],
      },
    ],
    [
      "connection update-policy set <claude-code|codex-cli> <off|notify> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["connection.upkeep.preview", "connection.upkeep.confirm"],
      "Set a vendor CLI's update policy.",
      {
        example: "maia connection update-policy set codex-cli off",
        kind: "two-phase",
        run: [connection, "runConnectionUpdatePolicySet"],
      },
    ],
    [
      "connection login start <connection> [--device-code] [--command-id <id>]",
      1,
      "connection.login.start",
      "Start a Node-side sign-in.",
      { run: [connection, "runConnectionLoginStart"] },
    ],
    [
      "connection usage show <connection> [--refresh]",
      1,
      "connection.usage.show",
      "Show a Connection's usage.",
      { run: [connection, "runConnectionUsageShow"] },
    ],
    [
      "connection models list --connection <connection>",
      1,
      "connection.models.list",
      "List a Connection's models.",
      { run: [connection, "runConnectionModelsList"] },
    ],
    [
      "connection capacity set <connection> --max-sessions <1..64> --expected-revision <revision> [--command-id <id>]",
      1,
      "connection.capacity.set",
      "Set a Connection's Session limit.",
      { run: [connection, "runConnectionCapacitySet"] },
    ],
    [
      "connection grant list [--connection <connection>] [--project <project-id> | --container <container-id>] [--state <active|revoked>] [--limit <1..100>] [--after <cursor>]",
      1,
      "connection.grant.list",
      "List grants.",
      { run: [connection, "runConnectionGrantList"] },
    ],
    [
      "connection grant set <connection> (--project <project-id> | --container <container-id> | --confirm-stdin) [--revoke] [--command-id <id>] [--dry-run | --yes]",
      1,
      ["connection.grant.set.preview", "connection.grant.set.confirm"],
      "Grant or revoke a Connection.",
      {
        example: "maia connection grant set claude-a --project maiaos",
        kind: "two-phase",
        run: [connection, "runConnectionGrantSet"],
      },
    ],
    [
      "connection pool list [--project <project-id> | --container <container-id>] [--limit <1..100>] [--after <cursor>]",
      1,
      "connection.pool.list",
      "List pools.",
      { run: [connection, "runConnectionPoolList"] },
    ],
    [
      "connection pool set (--project <project-id> | --container <container-id> | --confirm-stdin) --mode <off|rotate|single> [<connection>...] [--command-id <id>] [--dry-run | --yes]",
      1,
      ["connection.pool.set.preview", "connection.pool.set.confirm"],
      "Pin, rotate or clear a pool.",
      {
        example:
          "maia connection pool set --project maiaos --mode rotate claude-a claude-b",
        kind: "two-phase",
        run: [connection, "runConnectionPoolSet"],
      },
    ],
    [
      "connection enable <connection> --expected-revision <revision> [--command-id <id>]",
      1,
      "connection.state.set",
      "Enable a Connection.",
      { kind: "discriminant", run: [connection, "runConnectionEnable"] },
    ],
    [
      "connection disable <connection> --expected-revision <revision> [--command-id <id>]",
      1,
      "connection.state.set",
      "Disable a Connection.",
      { kind: "discriminant", run: [connection, "runConnectionDisable"] },
    ],
    [
      "connection github create --name <name> --app-id <1..9007199254740991> --installation-id <1..9007199254740991> --private-key-stdin [--command-id <id>]",
      1,
      "connection.github.create",
      "Add a GitHub App Connection; the App's key comes on stdin.",
      { run: [github, "runGithubConnectionCreate"] },
    ],
    [
      "connection github show [<github-id>]",
      1,
      "connection.github.show",
      "Show GitHub App Connections.",
      { run: [github, "runGithubConnectionShow"] },
    ],
    [
      "connection github revoke <github-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "connection.github.revoke",
      "Revoke a GitHub App Connection.",
      { run: [github, "runGithubConnectionRevoke"] },
    ],
    [
      "integration plan codex",
      1,
      "integration.plan.codex",
      "Plan approving the Codex executable.",
      {
        example: "maia integration plan codex",
        run: [integration, "runPlanCodex"],
      },
    ],
    [
      "integration plan claude-code",
      1,
      "integration.plan.claude-code",
      "Plan approving the Claude Code executable.",
      { run: [integration, "runPlanClaudeCode"] },
    ],
    [
      "integration status codex",
      1,
      "integration.status.codex",
      "Show the Codex integration status.",
      { run: [integration, "runStatusCodex"] },
    ],
    [
      "integration status claude-code",
      1,
      "integration.status.claude-code",
      "Show the Claude Code integration status.",
      { run: [integration, "runStatusClaudeCode"] },
    ],
    [
      "integration apply codex --plan <plan-id> [--command-id <id>]",
      1,
      "integration.apply.codex",
      "Approve the Codex executable with a plan.",
      { run: [integration, "runApplyCodex"] },
    ],
    [
      "integration apply claude-code --plan <plan-id> [--command-id <id>]",
      1,
      "integration.apply.claude-code",
      "Approve the Claude Code executable with a plan.",
      { run: [integration, "runApplyClaudeCode"] },
    ],
    [
      "integration remove codex [--command-id <id>]",
      1,
      "integration.remove.codex",
      "Remove the Codex integration.",
      { run: [integration, "runRemoveCodex"] },
    ],
    [
      "integration remove claude-code [--command-id <id>]",
      1,
      "integration.remove.claude-code",
      "Remove the Claude Code integration.",
      { run: [integration, "runRemoveClaudeCode"] },
    ],
    [
      "provider pool list",
      1,
      "provider.pool.list",
      "List model-provider pools.",
      { run: [provider, "runProviderPoolList"] },
    ],
  ],
};
