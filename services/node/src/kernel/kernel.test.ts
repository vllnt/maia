import { it } from "@effect/vitest";
import {
  boardTaskCancelParametersSchema,
  type InferRuntimeSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { kernelCall, type KernelOperation } from "./kernel.js";

const INPUT = {
  commandId: "command_01",
  expectedRevision: "1",
  taskId: "task_01",
};

type Input = InferRuntimeSchema<typeof boardTaskCancelParametersSchema>;

const refuse = (step: string) =>
  Effect.fail(makeNodeRuntimeError("role_denied", `refused at ${step}`));

/** An operation that records each step it reaches; `refuseAt` fails that step, `recorded` makes the lookup find an answer. */
const recording = (
  input: {
    readonly method?: KernelOperation<string, Input, string>["method"];
    readonly recorded?: string;
    readonly refuseAt?: string;
    readonly verify?: true;
  } = {},
) => {
  const steps: string[] = [];
  const step = (name: string) =>
    input.refuseAt === name
      ? refuse(name)
      : Effect.sync(() => {
          steps.push(name);
        });
  const operation: KernelOperation<string, Input, string> = {
    authorize: () => step("authorize"),
    method: input.method ?? "board.task.cancel",
    parameters: boardTaskCancelParametersSchema,
    transact: (caller, body) =>
      Effect.map(step("transact"), () =>
        body({
          apply: () => {
            steps.push("apply");
            return `applied for ${caller}`;
          },
          replay: () => {
            steps.push("replay");
            return input.recorded;
          },
        }),
      ),
    ...(input.verify === undefined ? {} : { verify: () => step("verify") }),
  };
  const call = (value: unknown = INPUT) =>
    kernelCall(operation, {
      authenticate: Effect.as(step("authenticate"), "operator"),
      input: value,
    });
  return { call, steps };
};

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

describe("kernelCall", () => {
  it.effect(
    "authenticates, decodes, authorizes, then looks the command up and writes it in one transaction",
    () =>
      Effect.gen(function* () {
        const fresh = recording();
        expect(yield* fresh.call()).toBe("applied for operator");
        expect(fresh.steps).toEqual([
          "authenticate",
          "authorize",
          "transact",
          "replay",
          "apply",
        ]);
        const replayed = recording({ recorded: "recorded answer" });
        expect(yield* replayed.call()).toBe("recorded answer");
        expect(replayed.steps).toEqual([
          "authenticate",
          "authorize",
          "transact",
          "replay",
        ]);
      }),
  );

  it.effect("stops at the first refusal, before any transaction", () =>
    Effect.gen(function* () {
      const unauthenticated = recording({ refuseAt: "authenticate" });
      expect(yield* codeOf(unauthenticated.call())).toBe("role_denied");
      expect(unauthenticated.steps).toEqual([]);

      const excess = recording();
      expect(yield* codeOf(excess.call({ ...INPUT, extra: 1 }))).toBe(
        "frame_invalid",
      );
      expect(excess.steps).toEqual(["authenticate"]);

      const unauthorized = recording({ refuseAt: "authorize" });
      expect(yield* codeOf(unauthorized.call())).toBe("role_denied");
      expect(unauthorized.steps).toEqual(["authenticate"]);
    }),
  );

  it.effect(
    "refuses an operation that needs a confirmation without a verifier, and verifies before writing when it has one",
    () =>
      Effect.gen(function* () {
        const method = "board.task.delegate.confirm";
        const unverified = recording({ method });
        expect(yield* codeOf(unverified.call())).toBe("role_denied");
        expect(unverified.steps).toEqual(["authenticate", "authorize"]);

        const refused = recording({ method, refuseAt: "verify", verify: true });
        expect(yield* codeOf(refused.call())).toBe("role_denied");
        expect(refused.steps).toEqual(["authenticate", "authorize"]);

        const verified = recording({ method, verify: true });
        yield* verified.call();
        expect(verified.steps).toEqual([
          "authenticate",
          "authorize",
          "verify",
          "transact",
          "replay",
          "apply",
        ]);

        const unconfirmed = recording({ verify: true });
        yield* unconfirmed.call();
        expect(unconfirmed.steps).not.toContain("verify");
      }),
  );
});
