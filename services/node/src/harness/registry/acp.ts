import { type Approval, EXECUTOR_IDS } from "@maiaos/protocol";

import type { ProcessResourceOwner } from "../../runtime/process/resource/index.js";
import type { VendorIntegration } from "../../runtime/process/resource/integration-authorization/index.js";

/**
 * One agent CLI that serves the Agent Client Protocol (ACP) over stdio. An
 * entry is data: the generic adapter in `harness/acp/` runs every entry, so a
 * new ACP CLI adds an entry here and changes no adapter file (H4).
 *
 * - `id`: the executor id, from `EXECUTOR_IDS`, and the integration a person
 *   approves its executable through; it joins `APPROVAL_EXECUTOR_IDS`, since
 *   the CLI's permission requests go to a person.
 * - `label`: what a person reads in messages.
 * - `command`: the binary a person approves through `maia integration apply`.
 * - `serverArguments`: what starts the CLI's ACP server on stdio.
 * - `ownerKind`: the process owner kind its launches run under (D-447).
 * - `authentication`: the `authenticate` call the CLI wants after
 *   `initialize`, when it reads cached credentials on request. The adapter
 *   never holds a credential: it names the method and the CLI reads its own.
 * - `signInStep`: what a person runs once the CLI answers that it has no
 *   sign-in.
 * - `readMode`: how the CLI keeps a reading Session from changing anything
 *   behind a person's back, since its own shell, edit and network tools never
 *   pass through ACP. `{ modeId }` names the ACP session mode in which the
 *   agent changes nothing, or asks a person before every change: the agent
 *   must offer it, the adapter selects it with `session/set_mode` unless the
 *   agent already holds it, and a Session whose agent does not confirm it,
 *   or later leaves it, fails closed. `"unenforced"` declares a CLI with no
 *   such mode; its entry refuses every reading Session.
 * - `resume`: the CLI loads a recorded session (`session/load`).
 * - `steer`: the CLI's extension method that takes input into the running
 *   turn, called with `{ sessionId, text }`. Without it a steer takes the
 *   registry's interrupt-and-restart path, which sends the input as the next
 *   prompt.
 */
export type AcpEntry = {
  readonly authentication?: {
    readonly meta?: Readonly<Record<string, unknown>>;
    readonly methodId: string;
  };
  readonly command: string;
  readonly configOptions?: {
    readonly effortId?: string;
    readonly modeId?: string;
    readonly modelId?: string;
  };
  /** Apple Developer Team ID pinned for macOS code signature verification (B3). */
  readonly darwinTeamId?: string;
  readonly id: Approval["executor"] & VendorIntegration;
  readonly label: string;
  readonly ownerKind: ProcessResourceOwner["kind"];
  readonly readMode:
    | "unenforced"
    | {
        readonly enforcedPlatforms: readonly NodeJS.Platform[];
        readonly modeId: string;
      };
  readonly resume: boolean;
  readonly serverArguments: readonly string[];
  readonly signInStep: string;
  readonly steer?: { readonly method: string };
};

/**
 * Antigravity serves ACP over stdio with pinned official flags. Its read
 * mode is `plan`, in which it still asks to edit and run commands, so it
 * runs where the OS keeps the worktree unchanged alongside it (F1): macOS,
 * under the Seatbelt profile of `harness/acp/seatbelt.ts` (ACP-2). Linux
 * stays refused until Landlock does the same.
 */
export const ANTIGRAVITY_ACP_ENTRY: AcpEntry = Object.freeze({
  command: "agy",
  configOptions: Object.freeze({
    effortId: "thought_level",
    modeId: "mode",
    modelId: "model",
  }),
  darwinTeamId: "EQHXZ8M8AV",
  id: EXECUTOR_IDS.antigravity,
  label: "Antigravity",
  ownerKind: "antigravity-session",
  readMode: Object.freeze({
    enforcedPlatforms: Object.freeze<NodeJS.Platform[]>(["darwin"]),
    modeId: "plan",
  }),
  resume: true,
  serverArguments: Object.freeze([
    "acp",
    "--stdio",
    "--include-default-customizations=false",
  ]),
  signInStep:
    "run 'agy acp --login' in a terminal on the Node's machine and sign in",
});

/**
 * grok-cli serves ACP as `grok agent --no-leader stdio`, never with an
 * auto-approve flag, so its permission requests reach a person. After
 * `initialize` it reads its own cached sign-in when asked to authenticate
 * with `cached_token`, headless. It takes input into a running turn through
 * its `_x.ai/interject` extension. No signed-in host has shown a session
 * mode that keeps it from changing anything yet, so it declares none and
 * runs no Session until a recorded run names one.
 */
export const GROK_CLI_ACP_ENTRY: AcpEntry = Object.freeze({
  authentication: Object.freeze({
    meta: Object.freeze({ headless: true }),
    methodId: "cached_token",
  }),
  command: "grok",
  id: EXECUTOR_IDS.grokCli,
  label: "Grok",
  ownerKind: "grok-cli-session",
  readMode: "unenforced",
  resume: true,
  serverArguments: Object.freeze(["agent", "--no-leader", "stdio"]),
  signInStep: "run 'grok login' in a terminal on the Node's machine",
  steer: Object.freeze({ method: "_x.ai/interject" }),
});

/** The ACP CLIs this Node runs; each one is a registered executor. */
export const ACP_ENTRIES: readonly AcpEntry[] = Object.freeze([
  ANTIGRAVITY_ACP_ENTRY,
  GROK_CLI_ACP_ENTRY,
]);
