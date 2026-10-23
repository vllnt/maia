import type {
  ReceiptGetResult,
  TeamWorkspaceBootstrapApplyParameters,
  TeamWorkspaceBootstrapApplyResult,
  TeamWorkspaceBootstrapPreviewParameters,
  TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import { makeCliDependencies } from "../../cli/index.js";
import type { CliDependencies, CliIo } from "../../index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import type { BootstrapNode, StartBootstrapNode } from "../launcher.js";
import { BootstrapNodeError } from "../launcher.js";
import type { TerminalAnswer, TerminalRequest } from "../terminal.js";

const AT = "2026-10-01T00:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;

export const preview: TeamWorkspaceBootstrapPreviewResult = {
  authoritySource: "local-os-profile-owner",
  clientId: "client_a",
  commandId: "command_boot",
  deviceId: "device_a",
  expectedBootstrapRevision: "0",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "team-workspace.bootstrap.preview",
  nodeEpoch: "epoch_a",
  nodeId: "node_a",
  previewId: "preview_a",
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
  teamWorkspaceId: "team_workspace_a",
  userId: "user_a",
};

export const applied: TeamWorkspaceBootstrapApplyResult = {
  authoritySource: "local-os-profile-owner",
  bootstrapRevision: "1",
  clientId: "client_a",
  commandId: "command_boot",
  delivery: "new",
  deviceId: "device_a",
  inputDigest: DIGEST,
  method: "team-workspace.bootstrap.apply",
  nodeId: "node_a",
  previewId: "preview_a",
  receipt: {
    actorId: "user_a",
    aggregateRevision: "1",
    commandId: "command_boot",
    createdAt: AT,
    eventCursor: "1",
    method: "team-workspace.bootstrap.apply",
    receiptId: "receipt_a",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "node_a", type: "control-node-bootstrap" },
    updatedAt: AT,
  },
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
  teamWorkspaceId: "team_workspace_a",
  userId: "user_a",
};

export const { receipt: storedReceipt, ...storedResult } = applied;

export const storedReceiptResult: CliNodeResult<ReceiptGetResult> = {
  ok: true,
  value: {
    method: "receipt.get",
    receipt: storedReceipt,
    result: storedResult,
  },
};

export const receiptHolding = (
  result: unknown,
): CliNodeResult<ReceiptGetResult> => ({
  ok: true,
  value: { method: "receipt.get", receipt: storedReceipt, result },
});

export const failure = <TValue>(
  code: string,
  recovery?: { readonly commandId: string },
): CliNodeResult<TValue> => ({
  error: { code, message: `The Node said ${code}.`, retryable: false },
  ok: false,
  ...(recovery === undefined ? {} : { recovery }),
});

export const unknownOutcome = failure<TeamWorkspaceBootstrapApplyResult>(
  "outcome_unknown",
  { commandId: "command_boot" },
);

export const exitedWith = (message: string) =>
  Effect.fail(new BootstrapNodeError({ message }));

type Step<TInput, TValue> =
  | ((input: TInput) => CliNodeResult<TValue>)
  | CliNodeResult<TValue>
  | Effect.Effect<CliNodeResult<TValue>>;

type Steps<TInput, TValue> = readonly [
  Step<TInput, TValue>,
  ...Step<TInput, TValue>[],
];

export type Script = {
  readonly applies?: Steps<
    TeamWorkspaceBootstrapApplyParameters,
    TeamWorkspaceBootstrapApplyResult
  >;
  readonly ask?: Effect.Effect<TerminalAnswer>;
  readonly exitAfterFrame?: string;
  readonly exited?: Effect.Effect<never, BootstrapNodeError>;
  readonly previews?: Steps<
    TeamWorkspaceBootstrapPreviewParameters,
    TeamWorkspaceBootstrapPreviewResult
  >;
  readonly receipt?: CliNodeResult<ReceiptGetResult>;
  readonly send?: Effect.Effect<void, BootstrapNodeError>;
};

export type Recorder = {
  readonly applies: TeamWorkspaceBootstrapApplyParameters[];
  readonly events: string[];
  readonly frames: string[];
  readonly previews: TeamWorkspaceBootstrapPreviewParameters[];
  readonly receipts: string[];
  readonly requests: TerminalRequest[];
};

export const makeRecorder = (): Recorder => ({
  applies: [],
  events: [],
  frames: [],
  previews: [],
  receipts: [],
  requests: [],
});

const sequence = <TInput, TValue>(steps: Steps<TInput, TValue>) => {
  const state = { index: 0 };
  return (input: TInput): Effect.Effect<CliNodeResult<TValue>> => {
    const step = steps[Math.min(state.index, steps.length - 1)] ?? steps[0];
    state.index += 1;
    if (typeof step === "function") return Effect.succeed(step(input));
    return Effect.isEffect(step) ? step : Effect.succeed(step);
  };
};

const exitAfter = (message: string, frameSent: Deferred.Deferred<string>) =>
  Deferred.await(frameSent).pipe(
    Effect.andThen(Effect.fail(new BootstrapNodeError({ message }))),
  );

const nodeFor = (recorder: Recorder, script: Script) =>
  Effect.gen(function* () {
    const frameSent = yield* Deferred.make<string>();
    const node: BootstrapNode = {
      exited:
        script.exitAfterFrame === undefined
          ? (script.exited ?? Effect.never)
          : exitAfter(script.exitAfterFrame, frameSent),
      sendConfirmation: (frame) =>
        Effect.sync(() => {
          recorder.events.push("frame");
          recorder.frames.push(frame);
        }).pipe(
          Effect.andThen(script.send ?? Effect.void),
          Effect.andThen(Deferred.succeed(frameSent, frame)),
          Effect.asVoid,
        ),
    };
    return node;
  });

const startFor =
  (recorder: Recorder, script: Script): StartBootstrapNode =>
  (profile) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        recorder.events.push(`start:${profile}`);
      }).pipe(Effect.andThen(nodeFor(recorder, script))),
      () =>
        Effect.sync(() => {
          recorder.events.push("release");
        }),
    );

const record = <TValue>(
  recorder: Recorder,
  event: string,
  next: () => Effect.Effect<CliNodeResult<TValue>>,
) =>
  Effect.suspend(() => {
    recorder.events.push(event);
    return next();
  });

const nodeOperationsFor = (
  recorder: Recorder,
  script: Script,
): Pick<
  CliDependencies,
  "applyBootstrap" | "getReceipt" | "previewBootstrap"
> => {
  const nextPreview = sequence(
    script.previews ?? [{ ok: true, value: preview }],
  );
  const nextApply = sequence(script.applies ?? [{ ok: true, value: applied }]);
  return {
    applyBootstrap: (input) =>
      record(recorder, "apply", () => {
        recorder.applies.push(input);
        return nextApply(input);
      }),
    getReceipt: (commandId) =>
      record(recorder, "receipt", () => {
        recorder.receipts.push(commandId);
        return Effect.succeed(script.receipt ?? failure("resource_not_found"));
      }),
    previewBootstrap: (input) =>
      record(recorder, "preview", () => {
        recorder.previews.push(input);
        return nextPreview(input);
      }),
  };
};

const overridesFor = (
  recorder: Recorder,
  script: Script,
): Partial<CliDependencies> => ({
  ...nodeOperationsFor(recorder, script),
  confirmOnTerminal: (request) =>
    Effect.suspend(() => {
      recorder.events.push("ask");
      recorder.requests.push(request);
      return script.ask ?? Effect.succeed("confirmed" as const);
    }),
  startBootstrapNode: startFor(recorder, script),
});

export const dependenciesFor =
  (recorder: Recorder, script: Script = {}) =>
  (profile: string | undefined): CliDependencies => ({
    ...makeCliDependencies()(profile),
    ...overridesFor(recorder, script),
  });

export type Output = {
  readonly io: CliIo;
  readonly stderr: string[];
  readonly stdout: string[];
};

export const captureOutput = (interactive = true): Output => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  return {
    io: {
      interactive,
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: (text) => {
        stdout.push(text);
      },
    },
    stderr,
    stdout,
  };
};
