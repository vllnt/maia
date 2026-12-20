const connection = () => import("../index.js");
const login = () => import("../../login/index.js");
const github = () => import("../../github/index.js");

const loginRunner = [login, "runLogin"] as const;

/** Setup, executors and the sign-ins that add worker accounts. */
const ACCOUNT_LEAVES = [
  [
    "setup [--config <path> | --max-sessions <1..64>] [--no-project] [--non-interactive] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
    1,
    ["connection.system.preview", "connection.system.confirm"],
    "Use installed vendor CLIs as accounts; grant them this repository.",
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
] as const;

/** Worker account Connections: their sign-in, usage, capacity, grants, pools and GitHub Apps. */
const CONNECTION_LEAVES = [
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
    "connection update-policy set <claude-code|codex-cli> <auto|notify|off> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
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
    "connection install <claude-code|codex-cli> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
    1,
    ["harness.install.preview", "harness.install.confirm"],
    "Install a vendor CLI for this user with npm, then approve it.",
    {
      example: "maia connection install codex-cli",
      kind: "two-phase",
      run: [connection, "runConnectionInstall"],
    },
  ],
  [
    "connection update <claude-code|codex-cli> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
    1,
    ["harness.update.preview", "harness.update.confirm"],
    "Update a vendor CLI npm installed for this user, then approve it.",
    {
      example: "maia connection update claude-code --dry-run",
      kind: "two-phase",
      run: [connection, "runConnectionUpdate"],
    },
  ],
  [
    "connection login start <connection> [--device-code | --pasted-code] [--command-id <id>]",
    1,
    "connection.login.start",
    "Start a Node-side sign-in.",
    { run: [connection, "runConnectionLoginStart"] },
  ],
  [
    "connection login complete <connection> --login <id> --expected-revision <revision> --code-stdin [--command-id <id>]",
    1,
    "connection.login.complete",
    "Finish a pasted-code sign-in with the code on stdin.",
    {
      example:
        "maia connection login complete <connection> --login <id> --expected-revision <revision> --code-stdin",
      run: [connection, "runConnectionLoginComplete"],
    },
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
] as const;

/** Sign-in, worker accounts, their grants and pools, and executors. */
export const CONNECTION_TREE = {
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
  ],
  leaves: [...ACCOUNT_LEAVES, ...CONNECTION_LEAVES],
} as const;
