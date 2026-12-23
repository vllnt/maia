import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/protocol";

import type { Checked } from "./failures.js";

/**
 * Vendor executors a remote Node runs: the probe finds each binary without
 * changing anything, resolves its directory to the real path, checks every
 * directory and link on its way, and the plan pins the real directory. The
 * unit's PATH then holds the pinned directories, the Maia runtime and the
 * system directories, never the user's login PATH.
 */
export type ExecutorName = VendorExecutorId;

export type ExecutableOverrides = {
  readonly claude?: string;
  readonly codex?: string;
};

export type CommandName = "claude" | "codex";

export const COMMANDS: readonly (readonly [ExecutorName, CommandName])[] = [
  [EXECUTOR_IDS.codex, "codex"],
  [EXECUTOR_IDS.claudeCode, "claude"],
];

/** Directories every unit PATH ends with; the order mirrors Linux defaults. */
export const SYSTEM_PATH: readonly string[] = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

/** A file the probe validated: its PATH entry, the file it runs, its digest. */
export type ProbedFile = {
  readonly path: string;
  readonly real: string;
  readonly sha256: string;
};

export type Shebang =
  | { readonly kind: "absolute"; readonly path: string }
  | { readonly kind: "env"; readonly name: string }
  | { readonly kind: "none" }
  | { readonly kind: "other" };

/** What the probe reported for one executor, before the plan judges it. */
export type ExecutableFacts = {
  readonly binary?: Checked<
    ProbedFile & {
      readonly names: readonly string[];
      readonly shebang: Shebang;
    }
  >;
  /** An absolute shebang interpreter, checked like the binary. */
  readonly interpreter?: Checked<ProbedFile>;
  /** A `node` beside the binary's PATH entry, checked like the binary. */
  readonly node?: Checked<ProbedFile>;
  readonly source: "discovered" | "override";
};

export type ExecutorFacts = {
  readonly executables: Readonly<Record<CommandName, ExecutableFacts>>;
  /** Which of codex, claude and node each system PATH directory holds. */
  readonly systemNames: Readonly<Record<string, readonly string[]>>;
};
