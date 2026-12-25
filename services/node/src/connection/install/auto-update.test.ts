import { it } from "@effect/vitest";
import type { ConnectionExecutor } from "@maiaos/protocol";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { ACTOR } from "../testing/setup-services.js";

import { autoUpdatePass } from "./auto-update.js";
import { confirmChange } from "./change.js";
import {
  change,
  CLAUDE,
  CODEX,
  confirm,
  machine,
  npmLayout,
  preview,
  userPrefix,
} from "./testing/install-fixture.js";

describe("harness install and update", () => {
  it.effect(
    "updates on its own only under the auto policy, once per release",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0");
        const policy = yield* Ref.make("notify");
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Ref.get(policy).pipe(
                Effect.map((value) =>
                  executor === CODEX ? { policy: value } : undefined,
                ),
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "not-auto",
        ]);
        yield* Ref.set(policy, "auto");
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "unchanged",
        ]);
        expect(yield* Ref.get(target.installs)).toEqual([
          {
            ignoreScripts: true,
            package: "@openai/codex",
            prefix: userPrefix(target.fakes),
            version: "0.160.0",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "runs no install script unattended: a CLI that needs one keeps its update for a person, whose install runs it",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0", CLAUDE);
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Effect.succeed(
                executor === CLAUDE ? { policy: "auto" } : undefined,
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "notified",
          "not-auto",
        ]);
        expect(yield* Ref.get(target.installs)).toEqual([]);
        const previewed = yield* preview(target, "update", {
          commandId: "command_person_update",
          executor: CLAUDE,
        });
        if (previewed.state !== "ready")
          return yield* Effect.die(`blocked: ${previewed.reason}`);
        expect(previewed.plan.command).not.toContain("--ignore-scripts");
        yield* confirmChange(target.services, ACTOR, {
          kind: "update",
          parameters: {
            commandId: "command_person_update",
            executor: CLAUDE,
            inputDigest: previewed.inputDigest,
            proof: previewed.proof,
          },
        });
        expect(yield* Ref.get(target.installs)).toEqual([
          {
            package: "@anthropic-ai/claude-code",
            prefix: userPrefix(target.fakes),
            version: "0.160.0",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "updates again under a fresh command after the CLI went back to an older release",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0");
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Effect.succeed(
                executor === CODEX ? { policy: "auto" } : undefined,
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        yield* npmLayout(target.fakes, "0.150.0");
        yield* TestClock.adjust("6 hours");
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        expect(yield* Ref.get(target.installs)).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect("leaves automatic updates off until the person turns them on", () =>
    Effect.gen(function* () {
      const target = yield* machine();
      const { parameters } = yield* change(target, "install", "command_on");
      yield* confirm(target, "install", parameters);
      yield* npmLayout(target.fakes, "0.150.0");
      expect(yield* target.setup.database.upkeep.state(CODEX)).toMatchObject({
        policy: "notify",
      });
      expect(
        yield* autoUpdatePass({
          ...target.services,
          upkeep: target.setup.database.upkeep,
        }),
      ).toEqual(["not-auto", "not-auto"]);
      expect(yield* Ref.get(target.installs)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );
});
