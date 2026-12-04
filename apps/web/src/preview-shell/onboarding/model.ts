import type {
  ExecutorReadiness,
  StatusTone,
} from "@maiaos/client-core/status-tone";

/**
 * What the onboarding screens show. Every value comes from the Node through
 * the adapter (`shell-data/onboarding`); a part the Node cannot give says so
 * with a `Blocked` reason instead of a value.
 */

/** A read in progress, refused, or answered. */
export type Loadable<TValue> =
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: TValue };

/** What the Node does not offer a browser session yet: why, and what a person can do instead. */
export type Blocked = {
  /** A CLI line that does it on the Node's machine, when one exists. */
  readonly command?: string;
  readonly reason: string;
};

/** A command's progress: idle, running, answered with receipts, or refused with the Node's words. */
export type Run<TValue> =
  | { readonly status: "done"; readonly value: TValue }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/** One thing the Node recorded for a confirmed command. */
export type ReceiptLine = { readonly id: string; readonly text: string };

export type SignIn = "custom-endpoint" | "signed-in" | "signed-out" | "unknown";

/**
 * A CLI on a custom endpoint: a Session loads neither its settings nor its
 * key, so it runs through a gateway Connection, added from the CLI today.
 */
export const CUSTOM_ENDPOINT_WORDS =
  "This CLI uses a custom endpoint; Sessions need a gateway Connection. Add one with maia login gateway";

/** A vendor CLI on the Node's machine, as `connection.detect` reports it. */
export type ExecutorRow = {
  /** The Node's account for it, when one exists. */
  readonly account?: { readonly name: string; readonly usable: boolean };
  /** The CLI line that plans approving an installed executable the Node has not approved; the plan names the next line. */
  readonly approveCommand?: string;
  readonly approved: boolean;
  readonly executorId: string;
  readonly installed: boolean;
  readonly label: string;
  /** Where the CLI stands with Maia: the status its row shows. */
  readonly readiness: ExecutorReadiness;
  readonly signIn: SignIn;
  readonly version?: string;
};

/** Another harness CLI the Node looked for (`harness.installed.list`). */
export type HarnessRow = {
  readonly id: string;
  readonly label: string;
  readonly status:
    "detected" | "indeterminate" | "not_detected" | "unsupported";
};

/** One line of the Node's account setup preview (`connection.system.preview`). */
export type AccountPlanLine = {
  readonly detail: string;
  readonly executorId: string;
  readonly label: string;
  readonly ready: boolean;
};

export type AccountPlan = {
  readonly expiresAt: string;
  readonly lines: readonly AccountPlanLine[];
};

export type ExecutorsView = {
  readonly executors: readonly ExecutorRow[];
  readonly harnesses:
    | Loadable<readonly HarnessRow[]>
    | { readonly blocked: Blocked; readonly status: "blocked" };
  readonly signIn: Blocked;
};

/** A source the Node discovers sessions in, with the count it found. */
export type ImportSource = {
  /** Why the Node could not read the source, in plain words. */
  readonly error?: string;
  /** The Node's own words for it, for the line's tooltip; never the line itself. */
  readonly errorDetail?: string;
  readonly executorId: string;
  readonly id: string;
  readonly label: string;
  readonly sessions: number;
  readonly truncated: boolean;
};

/** A source the Node cannot read; it stays listed, muted, with why. */
export type MissingSource = { readonly label: string; readonly reason: string };

/** A repository or directory the found sessions worked in. */
export type ImportGroup = {
  /** Sessions in this group the import can take now. */
  readonly importable: number;
  readonly key: string;
  readonly kind: "directory" | "orphaned" | "repository";
  readonly name: string;
  /** Why the import cannot take the group, when it cannot. */
  readonly note?: string;
  readonly path?: string;
  /** The Project it already is, when the Node registered it. */
  readonly projectId?: string;
  /** Sessions the listing names here, running ones and adopted ones included. */
  readonly sessions: number;
  readonly sources: readonly {
    readonly count: number;
    readonly executorId: string;
  }[];
};

export type ImportView = {
  readonly groups: readonly ImportGroup[];
  readonly missing: readonly MissingSource[];
  /** Sessions the import takes after the attestation alone: their executor keeps no liveness evidence. */
  readonly needsAttest: number;
  readonly since: string;
  readonly sources: readonly ImportSource[];
  readonly total: number;
};

/** One session the Node previewed for import. */
export type ImportPreviewLine = {
  readonly executorId: string;
  readonly key: string;
  readonly outcome: "already" | "ready" | "refused";
  readonly text: string;
  readonly title: string;
};

export type ImportPreview = {
  readonly lines: readonly ImportPreviewLine[];
  /** Receipts of the Projects registered to hold the import, before any confirmation. */
  readonly registered: readonly ReceiptLine[];
};

export type ProjectRow = {
  readonly id: string;
  readonly name: string;
  readonly path?: string;
  /** Shown before the Node answered the registration; it leaves if the Node refuses. */
  readonly pending?: boolean;
};

/** A repository the found sessions worked in that no Project holds yet. */
export type RepositorySuggestion = {
  readonly name: string;
  readonly path: string;
};

export type ProjectsView = {
  readonly projects: readonly ProjectRow[];
  readonly suggestions: readonly RepositorySuggestion[];
  readonly worktrees: Blocked;
};

export type MachineRow = {
  readonly executors: readonly string[];
  readonly name: string;
  readonly state: string;
  readonly tone: StatusTone;
  readonly version?: string;
};

export type MachinesView = {
  readonly install: Blocked;
  readonly machines: readonly MachineRow[];
  readonly pair: Blocked;
  readonly register: Blocked;
};
