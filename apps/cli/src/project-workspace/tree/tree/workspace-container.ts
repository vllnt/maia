import type { TreeFragment } from "../../../command-tree/row/index.js";

const project = () => import("../../index.js");
const container = () => import("../../../container/index.js");

/** The Workspace and container leaves of the Project tree, in command order. */
export const WORKSPACE_CONTAINER_LEAVES: TreeFragment["leaves"] = [
  [
    "workspace list --project <project-id> [--limit <1..100>] [--after <cursor>]",
    0,
    "workspace.list",
    "List a Project's Workspaces.",
    { route: "--project", run: [project, "runWorkspaceList"] },
  ],
  [
    "workspace show <workspace-id>",
    0,
    "workspace.show",
    "Show one Workspace.",
    { route: "<workspace-id>", run: [project, "runWorkspaceShow"] },
  ],
  [
    "workspace branches list --workspace <workspace-id> [--kind <local|remote|all>] [--query <text>] [--limit <1..100>] [--after <cursor>]",
    1,
    "workspace.branches.list",
    "List branches as of the last fetch.",
    {
      example:
        "maia --json workspace branches list --workspace workspace_1 --kind local",
      route: "--workspace",
      run: [project, "runWorkspaceBranchesList"],
    },
  ],
  [
    "workspace code-host show <workspace-id>",
    1,
    "workspace.code-host.show",
    "Show the repository's code host.",
    {
      route: "<workspace-id>",
      run: [project, "runWorkspaceCodeHostShow"],
    },
  ],
  [
    "workspace code-host access show <workspace-id> [--refresh]",
    1,
    "workspace.code-host.access.show",
    "Show whether Maia may read the repository.",
    {
      route: "<workspace-id>",
      run: [project, "runWorkspaceCodeHostAccessShow"],
    },
  ],
  [
    "workspace code-host pull-requests list --workspace <workspace-id> [--state <open|closed>] [--mine] [--draft <true|false>] [--limit <1..50>] [--after <cursor>] [--refresh]",
    1,
    "workspace.code-host.pull-requests.list",
    "List the repository's pull requests.",
    {
      route: "--workspace",
      run: [project, "runWorkspaceCodeHostPullRequestsList"],
    },
  ],
  [
    "workspace code-host issues list --workspace <workspace-id> [--state <open|closed>] [--mine] [--limit <1..50>] [--after <cursor>] [--refresh]",
    1,
    "workspace.code-host.issues.list",
    "List the repository's issues.",
    {
      route: "--workspace",
      run: [project, "runWorkspaceCodeHostIssuesList"],
    },
  ],
  [
    "workspace select <workspace-id> --project <project-id> --repository <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
    1,
    "workspace.select",
    "Select the active Workspace.",
    { route: "<workspace-id>", run: [project, "runWorkspaceSelect"] },
  ],
  [
    "workspace context show",
    1,
    "workspace.context.show",
    "Show the active Workspace context.",
    { run: [project, "runWorkspaceContextShow"] },
  ],
  [
    "workspace execution show <workspace-id>",
    1,
    "workspace.execution.show",
    "Show a Workspace's execution settings.",
    { route: "<workspace-id>", run: [project, "runWorkspaceExecutionShow"] },
  ],
  [
    "workspace execution set <workspace-id> (--execution-profile <profile-id> | --policy <policy-id>) --expected-revision <revision> [--command-id <id>]",
    1,
    "workspace.execution.configure",
    "Set the execution profile or policy.",
    {
      kind: "discriminant",
      route: "<workspace-id>",
      run: [project, "runWorkspaceExecutionSet"],
    },
  ],
  [
    "workspace execution clear <workspace-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "workspace.execution.configure",
    "Clear a Workspace's execution settings.",
    {
      kind: "discriminant",
      route: "<workspace-id>",
      run: [project, "runWorkspaceExecutionClear"],
    },
  ],
  [
    "workspace membership attach <workspace-id> --project <project-id> --repository <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
    1,
    "workspace.membership.attach",
    "Attach a Project repository to a Workspace.",
    {
      route: "<workspace-id>",
      run: [project, "runWorkspaceMembershipAttach"],
    },
  ],
  [
    "workspace repository attach <path> --workspace <workspace-id> --expected-revision <revision> [--name <name>] [--command-id <id>]",
    0,
    "workspace.repository.attach",
    "Attach a repository to a Workspace.",
    { run: [project, "runWorkspaceRepositoryAttach"] },
  ],
  [
    "container list [--limit <1..100>] [--after <cursor>]",
    1,
    "container.list",
    "List containers.",
    { run: [container, "runContainerList"] },
  ],
  [
    "container show <container-id> [--limit <1..100>] [--after <cursor>]",
    1,
    "container.show",
    "Show one container and its Projects.",
    { run: [container, "runContainerShow"] },
  ],
  [
    "container index list [--limit <1..500>] [--after <cursor>]",
    1,
    "container.index.list",
    "List every container with its Projects and their paths.",
    {
      example: "maia --json container index list --limit 500",
      run: [container, "runContainerIndexList"],
    },
  ],
  [
    "container create (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
    1,
    ["container.create.preview", "container.create.confirm"],
    "Create a container.",
    { kind: "two-phase", run: [container, "runContainerCreate"] },
  ],
  [
    "container rename (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
    1,
    ["container.rename.preview", "container.rename.confirm"],
    "Rename a container.",
    { kind: "two-phase", run: [container, "runContainerRename"] },
  ],
];
