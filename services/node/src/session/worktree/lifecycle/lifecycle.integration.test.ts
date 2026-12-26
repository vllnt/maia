import {
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { Deferred, Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../../../harness/conversation/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { vendorExecutorRegistry } from "../../../testing/fake-runtimes/index.js";
import {
  MAIA_WORKER_SKILL,
  WORKER_SKILL_WORKTREE_PATH,
} from "../../../worker-skill/index.js";
import { executeSessionRequest } from "../../application/index.js";
import { confirmSetupScript, removeRoot, runGit } from "../testing/fixture.js";
import {
  archive,
  committed,
  createCoding,
  diff,
  exists,
  fixtureWith,
  readable,
  releases,
  roots,
  worktreeRoot,
} from "../testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

/** A Project whose setup is a committed script: the form a confirmation covers. */
const scriptedSetup = {
  committed: [
    ...committed,
    ["scripts/setup.sh", "printf ready > setup-ran.txt\n"],
  ],
  config: { schemaVersion: 1, setup: ["/bin/sh", "scripts/setup.sh"] },
} as const;

describe("coding Session worktrees", () => {
  it("runs the Project setup once before the first launch", async () => {
    const fixture = await fixtureWith(scriptedSetup);
    const session = await createCoding(fixture);
    expect(session.worktree?.setup).toBe("pending");
    await confirmSetupScript(fixture.service, session.id);
    await Effect.runPromise(fixture.service.prepare(session.id));
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("ready");
    await writeFile(join(root, "setup-ran.txt"), "edited", "utf8");
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("edited");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.setup).toBe("succeeded");
  });

  it("fails setup closed on a Node whose process manager admits no Project command", async () => {
    const fixture = await fixtureWith({
      admitRequest: (request) =>
        request.owner.kind === "execution-command"
          ? Effect.fail(
              makeNodeRuntimeError(
                "transport_failed",
                "The requested executable is not admitted by the vouch policy.",
              ),
            )
          : Effect.succeed(request),
      ...scriptedSetup,
    });
    const session = await createCoding(fixture);
    await confirmSetupScript(fixture.service, session.id);
    await expect(
      Effect.runPromise(fixture.service.prepare(session.id)),
    ).rejects.toMatchObject({ code: "transport_failed" });
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.setup).toBe("failed");
  });

  it("injects the maia-worker Skill before each launch, out of Git, and prunes with it", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    expect(session.worktree?.skills).toEqual([]);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const skillPath = join(root, WORKER_SKILL_WORKTREE_PATH);
    const injected = [
      { digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" },
    ];
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: injected,
    });
    expect(await readFile(skillPath, "utf8")).toBe(MAIA_WORKER_SKILL.markdown);
    expect(await runGit(root, ["status", "--porcelain"])).toBe("");
    expect(await runGit(fixture.repository, ["status", "--porcelain"])).toBe(
      "",
    );
    await writeFile(skillPath, "a worker rewrote it\n", "utf8");
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(skillPath, "utf8")).toBe(MAIA_WORKER_SKILL.markdown);
    const exclude = await readFile(
      join(fixture.repository, ".git/info/exclude"),
      "utf8",
    );
    expect(
      exclude
        .split("\n")
        .filter((line) => line === "/.agents/skills/maia-worker/"),
    ).toHaveLength(1);
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.skills).toEqual(injected);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    expect(await runGit(root, ["status", "--porcelain"])).toBe("?? work.txt\n");
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree).toContain("work.txt");
    expect(tree).not.toContain(".agents");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
  });

  it("keeps the user's exclude lines, follows no link and respects a re-include rule", async () => {
    const fixture = await fixtureWith();
    const exclude = join(fixture.repository, ".git/info/exclude");
    await writeFile(exclude, "# mine\n*.log", "utf8");
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(exclude, "utf8")).toBe(
      "# mine\n*.log\n# Maia: the worker Skill of coding Sessions\n/.agents/skills/maia-worker/\n",
    );
    await rm(join(root, ".agents"), { force: true, recursive: true });
    const elsewhere = join(fixture.root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(root, ".agents"));
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    expect(await readdir(elsewhere)).toEqual([]);

    const linked = await fixtureWith();
    const linkedExclude = join(linked.repository, ".git/info/exclude");
    const target = join(linked.root, "exclude-target");
    await writeFile(target, "# managed elsewhere\n", "utf8");
    await rm(linkedExclude, { force: true });
    await symlink(target, linkedExclude);
    const linkedSession = await createCoding(linked);
    expect(
      await Effect.runPromise(linked.service.prepare(linkedSession.id)),
    ).toEqual({
      ...(await readable(linked, linkedSession.workspaceId)),
      skills: [],
    });
    expect(await readFile(target, "utf8")).toBe("# managed elsewhere\n");

    const reincluded = await fixtureWith({
      committed: [
        [".gitignore", ".env\n!/.agents/skills/maia-worker/\n"],
        ["README.md", "fixture\n"],
      ],
    });
    const reincludedSession = await createCoding(reincluded);
    expect(
      await Effect.runPromise(reincluded.service.prepare(reincludedSession.id)),
    ).toEqual({
      ...(await readable(reincluded, reincludedSession.workspaceId)),
      skills: [],
    });
    const reincludedRoot = await worktreeRoot(
      reincluded,
      reincludedSession.workspaceId,
    );
    expect(await exists(join(reincludedRoot, ".agents"))).toBe(false);
  });

  it("keeps the Skill off the branch and the diff even after its ignore line goes", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await Effect.runPromise(fixture.service.prepare(session.id));
    await writeFile(
      join(fixture.repository, ".git/info/exclude"),
      "# a person cleaned this up\n",
      "utf8",
    );
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const listed = await diff(fixture, session.id);
    expect(listed.files.map((file) => file.path)).toEqual(["work.txt"]);
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree).toContain("work.txt");
    expect(tree).not.toContain(".agents");
  });

  it("leaves the Skill out where the Project turned it off", async () => {
    const fixture = await fixtureWith({
      config: { schemaVersion: 1, workerSkills: false },
    });
    const session = await createCoding(fixture);
    expect(session.worktree).not.toHaveProperty("skills");
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await exists(join(root, ".agents"))).toBe(false);
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree).not.toHaveProperty("skills");
  });

  it("never overwrites a Skill the repository tracks at the same path", async () => {
    const fixture = await fixtureWith({
      committed: [
        ...committed,
        [WORKER_SKILL_WORKTREE_PATH, "the repository's own\n"],
      ],
    });
    const session = await createCoding(fixture);
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await readFile(join(root, WORKER_SKILL_WORKTREE_PATH), "utf8")).toBe(
      "the repository's own\n",
    );
    expect(await runGit(root, ["status", "--porcelain"])).toBe("");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.skills).toEqual([]);
  });

  it("launches a coding Session writable, after its setup, from its own worktree identity", async () => {
    const fixture = await fixtureWith(scriptedSetup);
    const session = await createCoding(fixture);
    await confirmSetupScript(fixture.service, session.id);
    const opened = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const seen = yield* Deferred.make<{
            readonly activation: ExecutorSessionActivationInput;
            readonly preparation?: unknown;
            readonly skillOnDisk: string;
          }>();
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "fixture",
                openConversation: ({ activation, preparation }) =>
                  Effect.promise(() =>
                    readFile(
                      join(
                        activation.workingDirectory,
                        WORKER_SKILL_WORKTREE_PATH,
                      ),
                      "utf8",
                    ),
                  ).pipe(
                    Effect.flatMap((skillOnDisk) =>
                      Deferred.succeed(seen, {
                        activation,
                        preparation,
                        skillOnDisk,
                      }),
                    ),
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
          yield* executeSessionRequest(
            {
              database: fixture.database,
              executors: vendorExecutorRegistry(runtime),
              inspector: fixture.inspector,
              runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
              worktrees: fixture.service,
            },
            {
              method: "session.start",
              parameters: {
                commandId: "command_start_coder",
                expectedRevision: session.revision,
                sessionId: session.id,
              },
            },
          );
          return yield* Deferred.await(seen);
        }),
      ),
    );
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(opened.activation).toMatchObject({
      access: "write",
      workingDirectory: root,
    });
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("ready");
    expect(opened.skillOnDisk).toBe(MAIA_WORKER_SKILL.markdown);
    expect(opened.preparation).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    });
  });
});
