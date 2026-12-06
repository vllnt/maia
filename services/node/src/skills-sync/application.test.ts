import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { skillsSyncShowResultSchema } from "@maiaos/protocol";
import { Effect, FileSystem, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database.js";
import { setOf, skillFolder } from "../testing/skills-sync.js";

import {
  executeSkillsSyncRequest,
  makeSkillsSync,
  type SkillsSyncRequestServices,
} from "./application.js";
import { makeSkillsSyncDatabaseOperations } from "./database-operations.js";

const PROFILE = "test";
const ATTACHMENT = new Uint8Array([1]);
const SET = setOf({ review: skillFolder("# review\n") });
const CHANGE = { kind: "apply", set: SET } as const;
const SHOW = {
  method: "skills.sync.show",
  parameters: { workspace: "team" },
} as const;
const PREVIEW = {
  method: "skills.sync.preview",
  parameters: {
    change: CHANGE,
    commandId: "command_skills",
    workspace: "team",
  },
} as const;

const withServices = (
  use: (
    services: Required<SkillsSyncRequestServices>,
  ) => Effect.Effect<unknown, unknown>,
  withHarnessFolders = false,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "maia-skills-requests-",
        });
        const database = makeSessionTestDatabase();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            database.close();
          }),
        );
        const skillsSync = yield* makeSkillsSync({
          database: makeSkillsSyncDatabaseOperations(
            database,
            yield* Semaphore.make(1),
          ),
          fileSystem,
          ...(withHarnessFolders
            ? {
                maiaSkillFolders: {
                  "claude-code": [join(root, "home/.claude/skills")],
                  "codex-cli": [join(root, "home/.codex/skills")],
                },
              }
            : {}),
          root,
        });
        yield* use({ profile: PROFILE, skillsSync });
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

const confirmationOf = (services: Required<SkillsSyncRequestServices>) =>
  Effect.gen(function* () {
    const preview = yield* executeSkillsSyncRequest(services, PREVIEW);
    if (preview.method !== "skills.sync.preview")
      return yield* Effect.die(new Error("A preview was expected."));
    const {
      digest: _digest,
      kind: _kind,
      method: _method,
      plan: _plan,
      ...rest
    } = preview;
    return {
      method: "skills.sync.confirm",
      parameters: { ...rest, change: CHANGE },
    } as const;
  });

describe("skills sync requests", () => {
  it("serves the operator a show, a preview and the confirmation of a set", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        expect(yield* executeSkillsSyncRequest(services, SHOW)).toEqual({
          method: "skills.sync.show",
          revision: "0",
          skills: [],
          state: "unpinned",
          tampered: false,
          workspace: "team",
        });
        const confirmation = yield* confirmationOf(services);
        expect(confirmation.parameters).toMatchObject({
          commandId: "command_skills",
          revision: "0",
          workspace: "team",
        });
        expect(
          yield* executeSkillsSyncRequest(services, confirmation),
        ).toMatchObject({
          digest: SET.digest,
          kind: "apply",
          method: "skills.sync.confirm",
          replayed: false,
          revision: "1",
        });
        expect(yield* executeSkillsSyncRequest(services, SHOW)).toMatchObject({
          pin: { digest: SET.digest },
          state: "in_sync",
        });
      }),
    );
  });

  it("shows each Maia skill per harness when the Node knows the harness folders", async () => {
    await withServices(
      (services) =>
        Effect.gen(function* () {
          const shown = yield* executeSkillsSyncRequest(services, SHOW);
          expect(skillsSyncShowResultSchema.parse(shown)).toEqual(shown);
          expect(
            shown.method === "skills.sync.show" ? shown.maiaSkills : undefined,
          ).toMatchObject([
            {
              harnesses: [
                { id: "claude-code", state: "missing" },
                { id: "codex-cli", state: "missing" },
              ],
              name: "maia-orchestration",
            },
            { name: "maia-worker" },
          ]);
        }),
      true,
    );
  });

  it("refuses a request that carries an Invocation attachment and changes nothing", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const refusals = yield* Effect.forEach(
          [SHOW, PREVIEW, yield* confirmationOf(services)] as const,
          (request) =>
            executeSkillsSyncRequest(services, request, ATTACHMENT).pipe(
              Effect.flip,
            ),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "authentication_failed",
          "authentication_failed",
          "authentication_failed",
        ]);
        expect(yield* executeSkillsSyncRequest(services, SHOW)).toMatchObject({
          revision: "0",
          state: "unpinned",
        });
      }),
    );
  });

  it("answers command_not_implemented where the Node composes no skills sync", async () => {
    await Effect.runPromise(
      executeSkillsSyncRequest({ profile: PROFILE }, SHOW).pipe(
        Effect.flip,
        Effect.tap((error) => {
          expect(error).toMatchObject({ code: "command_not_implemented" });
          return Effect.void;
        }),
      ),
    );
  });
});
