import type { TreeFragment } from "../../command-tree/index.js";

const project = () => import("../index.js");
const guard = () => import("../../project-guard/index.js");
const instructions = () => import("../../project-instructions/index.js");
const knowledge = () => import("../../project-knowledge/index.js");
const page = () => import("../../project-page/index.js");
const container = () => import("../../container/index.js");

/** Projects, their Workspaces and containers. */
export const PROJECT_TREE: TreeFragment = {
  groups: [
    ["project", "Projects: registered repositories."],
    ["project guard", "A Project's guards."],
    ["project instructions", "A Project's instructions."],
    ["project knowledge", "A Project's knowledge files."],
    ["project page", "A Project's pages."],
    ["project page history", "A page's revisions."],
    ["project context", "A Project's context notes."],
    ["workspace", "Workspaces of a Project."],
    ["workspace branches", "A Workspace's branches."],
    ["workspace code-host", "The code host of a Workspace's repository."],
    ["workspace code-host access", "Maia's read access."],
    ["workspace code-host pull-requests", "Pull requests."],
    ["workspace code-host issues", "Issues."],
    ["workspace context", "The active Workspace context."],
    ["workspace membership", "Repositories attached to a Workspace."],
    ["workspace execution", "A Workspace's execution settings."],
    ["workspace repository", "A Workspace's repositories."],
    ["container", "Workspace containers."],
    ["container index", "Every container with its Projects."],
  ],
  leaves: [
    [
      "project register <path> [--name <name>] [--command-id <id>]",
      0,
      "project.register",
      "Register a Git repository as a Project.",
      {
        example:
          "maia --json project register . --name app --command-id project-1",
        run: [project, "runProjectRegister"],
      },
    ],
    [
      "project discover [<folder>...]",
      1,
      "project.discover",
      "Find Git repositories on the Node's machine that are no Project yet.",
      {
        example: "maia --json project discover",
        run: [project, "runProjectDiscover"],
      },
    ],
    [
      "project propose [--query <text>]",
      1,
      "source-control.repositories.list",
      "Propose Projects: folders on the Node's machine and GitHub repositories.",
      {
        example: "maia --json project propose --query maia",
        run: [project, "runProjectPropose"],
      },
    ],
    [
      "project list [--limit <1..100>] [--after <cursor>]",
      0,
      "project.list",
      "List Projects.",
      {
        example: "maia --json project list --limit 20",
        run: [project, "runProjectList"],
      },
    ],
    [
      "project show <project-id>",
      0,
      "project.show",
      "Show one Project.",
      { route: "<project-id>", run: [project, "runProjectShow"] },
    ],
    [
      "project create (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["project.create.preview", "project.create.confirm"],
      "Create a Project after a preview.",
      { kind: "two-phase", run: [project, "runProjectCreate"] },
    ],
    [
      "project rename (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["project.rename.preview", "project.rename.confirm"],
      "Rename a Project after a preview.",
      { kind: "two-phase", run: [project, "runProjectRename"] },
    ],
    [
      "project guard show <project-id>",
      1,
      "project.guard.show",
      "Show a Project's guards.",
      { route: "<project-id>", run: [guard, "runProjectGuardShow"] },
    ],
    [
      "project guard set (<project-id> --expected-revision <revision> --max-depth <1..4> --max-live-children <1..64> --max-messages-per-minute <1..600> --max-leases-per-session <1..64> [--approval-coordinator <none|answer|decide>] [--browser-network <public|private>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["project.guard.preview", "project.guard.confirm"],
      "Set a Project's guards after a preview.",
      {
        kind: "two-phase",
        route: "<project-id>",
        run: [guard, "runProjectGuardSet"],
      },
    ],
    [
      "project instructions show --project <project-id>",
      1,
      "project.instructions.show",
      "Show a Project's instructions.",
      {
        route: "--project",
        run: [instructions, "runProjectInstructionsShow"],
      },
    ],
    [
      "project instructions set (--project <project-id> [--file <path>] [--expected-revision <revision>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      [
        "project.instructions.change.preview",
        "project.instructions.change.confirm",
      ],
      "Set a Project's instructions from a file or standard input.",
      {
        kind: "two-phase",
        route: "--project",
        run: [instructions, "runProjectInstructionsSet"],
      },
    ],
    [
      "project page list --project <project-id> [--state <active|all>]",
      1,
      "project.page.list",
      "List a Project's pages.",
      { route: "--project", run: [page, "runProjectPageList"] },
    ],
    [
      "project page show --project <project-id> [--page <page-id> | --slug <slug>]",
      1,
      "project.page.show",
      "Show a Project's page, the Home unless another is named.",
      { route: "--project", run: [page, "runProjectPageShow"] },
    ],
    [
      "project page history read --project <project-id> [--page <page-id>] [--before <revision>] [--limit <1..50>]",
      1,
      "project.page.history",
      "List a page's revisions, newest first.",
      { route: "--project", run: [page, "runProjectPageHistory"] },
    ],
    [
      "project knowledge list --project <project-id>",
      1,
      "project.knowledge.list",
      "List a Project's knowledge files.",
      { route: "--project", run: [knowledge, "runProjectKnowledgeList"] },
    ],
    [
      "project knowledge add <project-id> <path>... [--expected-revision <revision>] [--command-id <id>] [--dry-run | --yes | --confirm-stdin]",
      1,
      [
        "project.knowledge.list",
        "project.knowledge.add.preview",
        "project.knowledge.add.confirm",
        "project.knowledge.add.chunk",
        "project.knowledge.add.commit",
      ],
      "Add files and folders to a Project's knowledge after a preview.",
      {
        kind: "composite",
        route: "<project-id>",
        run: [knowledge, "runProjectKnowledgeAdd"],
      },
    ],
    [
      "project knowledge rm <project-id> <knowledge-path>... [--expected-revision <revision>] [--command-id <id>] [--dry-run | --yes | --confirm-stdin]",
      1,
      [
        "project.knowledge.list",
        "project.knowledge.remove.preview",
        "project.knowledge.remove.confirm",
      ],
      "Remove files from a Project's knowledge after a preview.",
      {
        kind: "composite",
        route: "<project-id>",
        run: [knowledge, "runProjectKnowledgeRemove"],
      },
    ],
    [
      "project context record --project <project-id> --body-stdin [--command-id <id>]",
      0,
      "project.context.record",
      "Record a context note for a Project.",
      { route: "--project", run: [project, "runProjectContextRecord"] },
    ],
    [
      "project context list --project <project-id> [--limit <1..100>] [--after <cursor>]",
      0,
      "project.context.list",
      "List a Project's context notes.",
      { route: "--project", run: [project, "runProjectContextList"] },
    ],
    [
      "project context show <note-id>",
      0,
      "project.context.show",
      "Show one context note.",
      { run: [project, "runProjectContextShow"] },
    ],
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
      "List a Workspace's branches, as of the last fetch.",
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
      "Show the code host of a Workspace's repository.",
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
      "Set a Workspace's execution profile or policy.",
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
      "Create a container after a preview.",
      { kind: "two-phase", run: [container, "runContainerCreate"] },
    ],
    [
      "container rename (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["container.rename.preview", "container.rename.confirm"],
      "Rename a container after a preview.",
      { kind: "two-phase", run: [container, "runContainerRename"] },
    ],
  ],
};
