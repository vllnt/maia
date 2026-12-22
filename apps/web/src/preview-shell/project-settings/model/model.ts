/**
 * The Project Settings view model, as the Node holds it: instructions
 * (`project.instructions.show`), knowledge files (`project.knowledge.list`)
 * and the Session guard (`project.guard.show`).
 */

/** One knowledge file: its relative path and its length in bytes. */
export type KnowledgeFile = {
  readonly bytes: number;
  readonly path: string;
};

/** The Session guard limits, by their protocol names. */
export type GuardLimits = {
  readonly maxDepth: number;
  readonly maxLeasesPerSession: number;
  readonly maxLiveChildren: number;
  readonly maxMessagesPerMinute: number;
};

export type GuardLimitKey = keyof GuardLimits;

/** What the Project's coordinator may do with pending approvals. */
export type CoordinatorGrant = "answer" | "decide" | "none";

export type ProjectGuard = {
  readonly coordinator: CoordinatorGrant;
  readonly limits: GuardLimits;
};

export type ProjectSetup = {
  readonly guard: ProjectGuard;
  readonly instructions: string;
  readonly knowledge: readonly KnowledgeFile[];
};

/** One line of the instructions change preview. */
export type ChangeLine = {
  /** Its side and line number, such as `old-3` or `new-5`: unique in one preview. */
  readonly id: string;
  readonly kind: "added" | "kept" | "removed";
  readonly text: string;
};

/** A change the page asks the Node for; `onDone` runs with the Node's receipt. */
export type ProjectRequest = { readonly onDone?: () => void } & (
  | {
      readonly kind: "instructions";
      readonly projectId: string;
      readonly text: string;
    }
  | {
      readonly kind: "remove-file";
      readonly path: string;
      readonly projectId: string;
    }
);

/** Project Settings' read of the Node; `refresh` reads again at once. */
export type ProjectRead =
  | {
      readonly refresh: () => void;
      readonly setup: ProjectSetup;
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };

/** A machine whose Node holds links: its key among the host's Nodes and its name. */
export type LinkMachine = { readonly key: string; readonly label: string };

/** Which Node holds one link, under which ID, at which revision. */
export type LinkHolder = {
  readonly linkId: string;
  readonly node: string;
  readonly revision: string;
};

/**
 * One linked target as the page shows it: a repository with every Node
 * that links it, or a folder on one machine.
 */
export type LinkTag =
  | {
      readonly holder: LinkHolder;
      readonly key: string;
      readonly kind: "folder";
      readonly label?: string;
      readonly path: string;
    }
  | {
      readonly holders: readonly LinkHolder[];
      readonly host: string;
      readonly key: string;
      readonly kind: "repo";
      readonly repository: string;
    };

/**
 * A Project's links merged from every Node the page reaches: the machines
 * that answered (the page's own first), the links, and the machines that did
 * not answer.
 */
export type ProjectLinks = {
  readonly machines: readonly LinkMachine[];
  readonly tags: readonly LinkTag[];
  readonly unread: readonly string[];
};

/** The Project and Workspace a link belongs to. */
export type LinkScope = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/** A link change the page asks one machine's Node for; `onDone` runs with the receipt. */
export type LinkRequest = LinkScope & {
  readonly change:
    | {
        readonly expectedRevision: string;
        readonly kind: "unlink";
        readonly linkId: string;
      }
    | {
        readonly kind: "link";
        readonly target:
          | {
              readonly host: string;
              readonly kind: "repo";
              readonly repository: string;
            }
          | {
              readonly kind: "folder";
              readonly label?: string;
              readonly path: string;
            };
      };
  /** The machine whose Node takes the change: that Node checks a folder on its own disk. */
  readonly machine: LinkMachine;
  readonly onDone?: () => void;
};

/** The links read; `refresh` reads every machine again at once. */
export type LinksRead =
  | {
      readonly links: ProjectLinks;
      readonly refresh: () => void;
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };

/** How the Links section reads: the merged links, and folders a machine's Node suggests. */
export type LinksReader = {
  readonly useLinks: (scope: LinkScope) => LinksRead;
  /** Folders the Node on `node`'s machine found (`project.discover`); none while it reads or when it cannot. */
  readonly useSuggestions: (node: string) => readonly string[];
};
