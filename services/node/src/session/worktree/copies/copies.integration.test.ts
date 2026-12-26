import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Session, SessionCreateParameters } from "@maiaos/protocol";
import { Deferred, Effect, FileSystem } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type ActivationPreparation,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../../../harness/conversation/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { readSessionSkills } from "../../../skills-sync/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import { vendorExecutorRegistry } from "../../../testing/fake-runtimes/index.js";
import {
  skillDigestOfFolder,
  skillFolder,
  writeSyncedSkill,
} from "../../../testing/skills-sync.js";
import { executeSessionRequest } from "../../application/index.js";
import {
  actorId,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
  runGit,
} from "../testing/fixture.js";

// Each test runs real Git processes in a fixture repository.
vi.setConfig({ testTimeout: 20_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const committed: RepositoryFiles = [
  [".gitignore", "node_modules/\n"],
  ["README.md", "fixture\n"],
];
const NOTES_TEXT =
  "---\nname: team-notes\ndescription: Writes team notes.\n---\n# notes\n";
const NOTES = skillFolder(NOTES_TEXT, ["refs/guide.md", "guide\n"]);
const OTHER = skillFolder("# other notes\n");

/** A coding fixture whose Node holds two synced sets naming the same Skill. */
const fixtureWith = async (files: RepositoryFiles = committed) => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: files,
    ignored: [],
    root,
  });
  releases.push(fixture.release);
  const syncRoot = join(root, "state", "skills-sync");
  await writeSyncedSkill(syncRoot, ["team", "team-notes"], NOTES);
  await writeSyncedSkill(syncRoot, ["zeta", "team-notes"], OTHER);
  return { ...fixture, root, syncRoot };
};
type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

const syncedSkills = (fixture: Fixture) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    readSessionSkills(fileSystem, fixture.syncRoot),
  ).pipe(Effect.provide(NodeFileSystem.layer));

const servicesOf = (fixture: Fixture) => ({
  adoptionGuard: () => Effect.void,
  database: fixture.database,
  hostAuthority: "enabled" as const,
  inspector: fixture.inspector,
  runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
  syncedSkills: syncedSkills(fixture),
  worktrees: fixture.service,
});

const create = async (
  fixture: Fixture,
  parameters: Partial<SessionCreateParameters>,
) => {
  const result = await Effect.runPromise(
    executeSessionRequest(servicesOf(fixture), {
      method: "session.create",
      parameters: {
        commandId: "command_create_synced",
        connectionId: fixture.connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
        ...parameters,
      },
    }),
  );
  if (result.method !== "session.create") throw new Error("Not a create.");
  return result.session;
};

type Opened = {
  readonly activation: ExecutorSessionActivationInput;
  readonly preparation?: ActivationPreparation;
};

/** A runtime that hands its launch input to `seen` and opens no conversation. */
const recordingRuntime = (seen: Deferred.Deferred<Opened>) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "fixture",
      openConversation: ({ activation, preparation }) =>
        Deferred.succeed(seen, {
          activation,
          ...(preparation === undefined ? {} : { preparation }),
        }).pipe(
          Effect.andThen(
            Effect.fail(
              makeNodeRuntimeError(
                "command_not_implemented",
                "The fixture runtime opens no conversation.",
              ),
            ),
          ),
        ),
      runtimeName: "fixture",
    },
    { requestIdFor: (turnId) => turnId },
  );

/** Starts the Session on a runtime that keeps its launch input and opens nothing. */
const start = (fixture: Fixture, session: Session) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const seen = yield* Deferred.make<Opened>();
        const runtime = yield* recordingRuntime(seen);
        yield* executeSessionRequest(
          {
            ...servicesOf(fixture),
            executors: vendorExecutorRegistry(runtime),
          },
          {
            method: "session.start",
            parameters: {
              commandId: "command_start_synced",
              expectedRevision: session.revision,
              sessionId: session.id,
            },
          },
        );
        return yield* Deferred.await(seen);
      }),
    ),
  );

const syncedFact = (fixture: Fixture, sessionId: string) =>
  Effect.runPromise(
    fixture.database
      .showSession(sessionId)
      .pipe(Effect.map(({ session }) => session.syncedSkills)),
  );

const worktreeRoot = (fixture: Fixture, workspaceId: string) =>
  Effect.runPromise(
    fixture.database
      .readExecutionWorktreeIdentity(workspaceId)
      .pipe(Effect.map(({ rootPath }) => rootPath)),
  );

/** The user's own Codex account, which a host Session binds. */
const systemAccount = async (fixture: Fixture) => {
  const result = await Effect.runPromise(
    fixture.database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: "command_system_connection",
        configRootKind: "system-default",
        executor: "codex-cli",
        maxConcurrentSessions: 2,
        name: "own-codex",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await Effect.runPromise(
    grantConnectionToProject(fixture.database, {
      actorId,
      connectionId,
      projectId: fixture.projectId,
    }),
  );
  return connectionId;
};

const CLASH = {
  key: "zeta",
  name: "team-notes",
  reason: "name_taken",
  winner: "team",
} as const;

describe("synced Skills reach a Codex Session (D-234)", () => {
  it("puts them in a coding Session's worktree, kept out of Git, and records what it got and skipped", async () => {
    const fixture = await fixtureWith();
    const session = await create(fixture, { worktree: { baseRef: "main" } });
    const opened = await start(fixture, session);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const folder = join(root, ".agents", "skills", "team-notes");
    expect(await readFile(join(folder, "SKILL.md"), "utf8")).toBe(NOTES_TEXT);
    expect(await readFile(join(folder, "refs", "guide.md"), "utf8")).toBe(
      "guide\n",
    );
    expect(await runGit(root, ["status", "--porcelain", "--ignored=no"])).toBe(
      "",
    );
    expect(
      opened.preparation?.syncedSkills?.map(({ description, name }) => [
        name,
        description,
      ]),
    ).toEqual([["team-notes", "Writes team notes."]]);
    expect(await syncedFact(fixture, session.id)).toEqual({
      delivered: [
        { digest: skillDigestOfFolder(NOTES), key: "team", name: "team-notes" },
      ],
      skipped: [CLASH],
    });
  });

  it("removes a Skill no longer synced and never replaces a folder the repository holds", async () => {
    const fixture = await fixtureWith([
      ...committed,
      [".agents/skills/team-notes/SKILL.md", "the repository's own\n"],
    ]);
    const session = await create(fixture, { worktree: { baseRef: "main" } });
    const root = await worktreeRoot(fixture, session.workspaceId);
    await start(fixture, session);
    expect(
      await readFile(join(root, ".agents/skills/team-notes/SKILL.md"), "utf8"),
    ).toBe("the repository's own\n");
    expect(await syncedFact(fixture, session.id)).toEqual({
      delivered: [],
      skipped: [
        CLASH,
        { key: "team", name: "team-notes", reason: "repository_path" },
      ],
    });
    await mkdir(join(root, ".agents/skills/gone"), { recursive: true });
    await writeFile(
      join(root, ".agents/skills/gone/.gitignore"),
      "# Maia: a synced Skill of this Session, kept out of Git\n*\n",
    );
    await Effect.runPromise(fixture.service.prepare(session.id, []));
    const kept = await readdir(join(root, ".agents/skills"));
    expect(kept.toSorted()).toEqual(["maia-worker", "team-notes"]);
  });

  it("gives a host Session none, writes nothing in its checkout and says so", async () => {
    const fixture = await fixtureWith();
    const session = await create(fixture, {
      connectionId: await systemAccount(fixture),
      hostAuthority: true,
    });
    const opened = await start(fixture, session);
    expect(opened.preparation?.syncedSkills).toBeUndefined();
    await expect(
      readdir(join(fixture.repository, ".agents")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await syncedFact(fixture, session.id)).toEqual({
      delivered: [],
      skipped: [
        CLASH,
        { key: "team", name: "team-notes", reason: "no_worktree" },
      ],
    });
  });
});
