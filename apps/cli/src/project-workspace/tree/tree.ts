import type { TreeFragment } from "../../command-tree/row/index.js";

import { WORKSPACE_CONTAINER_LEAVES } from "./tree/index.js";

const project = () => import("../index.js");
const guard = () => import("../../project-guard/index.js");
const instructions = () => import("../../project-instructions/index.js");
const knowledge = () => import("../../project-knowledge/index.js");
const page = () => import("../../project-page/index.js");
const links = () => import("../../project-links/index.js");
const toolRules = () => import("../../tool-rules/index.js");

/** Projects, their Workspaces and containers. */
export const PROJECT_TREE: TreeFragment = {
  groups: [
    ["project", "Projects: registered repositories."],
    ["project guard", "A Project's guards."],
    ["project instructions", "A Project's instructions."],
    ["project knowledge", "A Project's knowledge files."],
    ["project links", "A Project's linked repositories and folders on a Node."],
    ["project page", "A Project's pages."],
    ["project page history", "A page's revisions."],
    [
      "project tool-rules",
      "A Project's allow, ask and deny rules for agent tools.",
    ],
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
      "Find unregistered Git repositories on the Node.",
      {
        example: "maia --json project discover",
        run: [project, "runProjectDiscover"],
      },
    ],
    [
      "project propose [--query <text>]",
      1,
      "source-control.repositories.list",
      "Suggest Node folders and GitHub repositories.",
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
      "Create a Project.",
      { kind: "two-phase", run: [project, "runProjectCreate"] },
    ],
    [
      "project rename (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["project.rename.preview", "project.rename.confirm"],
      "Rename a Project.",
      { kind: "two-phase", run: [project, "runProjectRename"] },
    ],
    [
      "project archive (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["project.archive.preview", "project.archive.confirm"],
      "Archive a Project and keep its history.",
      { kind: "two-phase", run: [project, "runProjectArchive"] },
    ],
    [
      "project restore (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["project.restore.preview", "project.restore.confirm"],
      "Restore a Project with the same ID.",
      { kind: "two-phase", run: [project, "runProjectRestore"] },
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
      "Set Project guards.",
      {
        kind: "two-phase",
        route: "<project-id>",
        run: [guard, "runProjectGuardSet"],
      },
    ],
    [
      "project tool-rules show <project-id>",
      1,
      "project.tool-rules.show",
      "Show the rules a Project's agent tools run under.",
      {
        route: "<project-id>",
        run: [toolRules, "runProjectToolRulesShow"],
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
      "Set instructions from a file or stdin.",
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
      "Show a page. Defaults to Home.",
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
      "project page create --project <project-id> [--file <path>] [--command-id <id>]",
      1,
      "project.page.create",
      "Create a page from a file.",
      { route: "--project", run: [page, "runProjectPageCreate"] },
    ],
    [
      "project page patch --project <project-id> [--file <path>] [--command-id <id>]",
      1,
      "project.page.patch",
      "Apply block edits from a file.",
      { route: "--project", run: [page, "runProjectPagePatch"] },
    ],
    [
      "project page move --project <project-id> [--file <path>] [--command-id <id>]",
      1,
      "project.page.move",
      "Put a page before or after another one.",
      { route: "--project", run: [page, "runProjectPageMove"] },
    ],
    [
      "project page archive --project <project-id> [--file <path>] [--command-id <id>]",
      1,
      "project.page.archive",
      "Archive a page at the revision you read.",
      { route: "--project", run: [page, "runProjectPageArchive"] },
    ],
    [
      "project page restore --project <project-id> [--file <path>] [--command-id <id>]",
      1,
      "project.page.restore",
      "Make a page equal to an earlier revision.",
      { route: "--project", run: [page, "runProjectPageRestore"] },
    ],
    [
      "project links list --project <project-id> --container <container-id>",
      1,
      "project.links.list",
      "List a Project's links on this Node.",
      { run: [links, "runProjectLinks"] },
    ],
    [
      "project link (--project <project-id> --container <container-id> (--repo <host>/<owner>/<name> | --folder <absolute-path> [--label <text>]) [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["project.links.change.preview", "project.links.change.confirm"],
      "Link a repository or Node folder.",
      { kind: "two-phase", run: [links, "runProjectLink"] },
    ],
    [
      "project unlink (--project <project-id> --container <container-id> <link-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["project.links.change.preview", "project.links.change.confirm"],
      "Remove a Project link.",
      { kind: "two-phase", run: [links, "runProjectUnlink"] },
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
      "Add files or folders to Project knowledge.",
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
      "Remove files from Project knowledge.",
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
    ...WORKSPACE_CONTAINER_LEAVES,
  ],
};
