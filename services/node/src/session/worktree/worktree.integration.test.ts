import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_OPERATION_PATH,
  NODE_API_PRINCIPAL_HEADER,
  type SessionShowParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { executeLocalControlRequest } from "../../application/index.js";
import { resolvePairedPersonContext } from "../../invocation-context/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { NodeApiServer } from "../../runtime/node-api/index.js";
import {
  CallerOperations,
  type LocalNodeRequestExecutor,
  makePairingCredentialRequestExecutor,
  OPERATOR_CALLER,
} from "../../runtime/node-api/request/index.js";
import { fixtureControlServices } from "../../testing/control-services.js";

import { makeRoot, removeRoot, runGit } from "./testing/fixture.js";
import {
  createCoding,
  diff,
  type Fixture,
  fixtureWith,
  releases,
  roots,
  worktreeRoot,
} from "./testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const showSession = (fixture: Fixture, parameters: SessionShowParameters) =>
  executeLocalControlRequest(
    fixtureControlServices(fixture.database, fixture.root, {
      sessionWorktrees: fixture.service,
    }),
    { method: "session.show", parameters },
    "request_worktree",
  ).pipe(Effect.provideService(RepositoryInspector, fixture.inspector));

describe("coding Session worktrees", () => {
  it("discloses a revalidated worktree path only to an authenticated operator who asks", async () => {
    const fixture = await fixtureWith();
    const coding = await createCoding(fixture);
    const reading = await createCoding(fixture, {
      commandId: "command_create_reader",
      worktree: undefined,
    });
    const identity = await Effect.runPromise(
      fixture.database.readExecutionWorktreeIdentity(coding.workspaceId),
    );
    const delegate: LocalNodeRequestExecutor = ({ messageId, payload }) => {
      if (payload.method !== "session.show")
        return Effect.die(new Error("Expected session.show."));
      return showSession(fixture, payload.parameters).pipe(
        Effect.map((result) => ({
          response: localNodeResponseEnvelopeSchema.parse({
            correlationId: messageId,
            kind: "response",
            messageId: "response_worktree",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          stop: false,
        })),
      );
    };
    const pairing = Buffer.alloc(32, 1).toString("base64url");
    const pairedOperator = Buffer.alloc(32, 2).toString("base64url");
    const localCredential = Buffer.alloc(32, 3).toString("base64url");
    await Effect.runPromise(
      Effect.gen(function* () {
        const server = yield* NodeApiServer;
        const { origin } = yield* server.acquire({
          cursorSigningKey: Buffer.alloc(32, 4),
          database: fixture.database,
          executePairingRequest: makePairingCredentialRequestExecutor({
            delegate: (request) => delegate(request, ""),
            person: resolvePairedPersonContext("Operator"),
            redeem: () => Effect.die(new Error("Unexpected redemption.")),
            resolve: (secret) =>
              secret === pairing || secret === pairedOperator
                ? Effect.succeed({
                    clientId: "client_one",
                    kind: "credential",
                    pairingId: "pairing_one",
                    role: secret === pairedOperator ? "operator" : "reader",
                  })
                : Effect.fail(
                    makeNodeRuntimeError(
                      "authentication_failed",
                      "Invalid pairing.",
                    ),
                  ),
          }),
          executeRequest: delegate,
          instanceId: "node_worktree_test",
          localCredential,
          requestForce: Effect.void,
          requestStop: Effect.void,
        });
        const show = (
          sessionId: string,
          includeWorktreePath?: true,
          extraHeaders?: readonly (readonly [string, string])[],
        ) =>
          Effect.promise((signal) =>
            fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
              body: JSON.stringify({
                kind: "request",
                messageId: "request_worktree",
                payload: {
                  method: "session.show",
                  parameters: { includeWorktreePath, sessionId },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              }),
              headers: {
                authorization: `Bearer ${localCredential}`,
                "content-type": "application/json",
                ...Object.fromEntries(extraHeaders ?? []),
              },
              method: "POST",
              signal,
            }),
          ).pipe(
            Effect.flatMap((reply) => Effect.promise(() => reply.json())),
            Effect.map((answer: unknown) => {
              const { payload } = localNodeResponseEnvelopeSchema.parse(answer);
              expect(payload.ok).toBe(true);
              if (!payload.ok) throw new Error("Expected a Session read.");
              expect(payload.result).toHaveProperty("session.id", sessionId);
              return payload.result;
            }),
          );
        const pathKey = "session.worktree.path";
        expect(yield* show(coding.id)).not.toHaveProperty(pathKey);
        expect(yield* show(coding.id, true)).toHaveProperty(
          pathKey,
          identity.rootPath,
        );
        expect(
          yield* show(coding.id, true, [
            ["authorization", `Maia-Pairing ${pairedOperator}`],
          ]),
        ).toHaveProperty(pathKey, identity.rootPath);
        expect(
          yield* show(coding.id, true, [
            ["authorization", `Maia-Pairing ${pairing}`],
          ]),
        ).not.toHaveProperty(pathKey);
        expect(
          yield* show(coding.id, true, [
            [NODE_API_PRINCIPAL_HEADER, NODE_API_COORDINATOR_PRINCIPAL],
          ]),
        ).not.toHaveProperty(pathKey);
        expect(yield* show(reading.id, true)).not.toHaveProperty(pathKey);

        const displaced = `${identity.gitDirectory}-original`;
        yield* Effect.promise(() => rename(identity.gitDirectory, displaced));
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
        yield* Effect.promise(() => mkdir(identity.gitDirectory));
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
        yield* Effect.promise(() =>
          rm(identity.gitDirectory, { recursive: true }),
        );
        yield* Effect.promise(() => rename(displaced, identity.gitDirectory));
        expect(yield* show(coding.id, true)).toHaveProperty(
          pathKey,
          identity.rootPath,
        );

        yield* Effect.promise(() =>
          writeFile(
            join(identity.rootPath, ".git"),
            "gitdir: elsewhere\n",
            "utf8",
          ),
        );
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
      }).pipe(Effect.scoped, Effect.provide(NodeApiServer.layer)),
    );
  });

  it("returns the Session when the verified path cannot be represented on the wire", async () => {
    const plain = await makeRoot();
    const root = `${plain}\u00AD`;
    await rename(plain, root);
    const fixture = await fixtureWith({ root });
    const coding = await createCoding(fixture);
    const path = await Effect.runPromise(
      fixture.service.path(coding.workspaceId),
    );
    expect(path).toContain("\u00AD");

    const shown = await Effect.runPromise(
      showSession(fixture, {
        includeWorktreePath: true,
        sessionId: coding.id,
      }).pipe(Effect.provideService(CallerOperations, OPERATOR_CALLER)),
    );
    expect(shown).toHaveProperty("session.id", coding.id);
    expect(shown).not.toHaveProperty("session.worktree.path");
  });

  it("creates a Session in its own worktree with the Project's ignored files", async () => {
    const fixture = await fixtureWith({
      config: { copy: [".env"], schemaVersion: 1 },
    });
    const session = await createCoding(fixture);
    expect(session.workspaceId).not.toBe(fixture.workspaceId);
    expect(session.worktree).toEqual({
      baseRef: "main",
      baseRevision: fixture.head,
      branch: `maia/${session.workspaceId}`,
      setup: "none",
      skills: [],
      state: "active",
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(root).toContain("/.maia-worktrees/");
    expect(await readFile(join(root, ".env"), "utf8")).toBe("TOKEN=fixture\n");
    const copied = await lstat(join(root, ".env"));
    expect(copied.mode & 0o777).toBe(0o600);
    const branches = await runGit(fixture.repository, [
      "branch",
      "--list",
      session.worktree?.branch ?? "",
    ]);
    expect(branches).toContain(session.worktree?.branch);
    const replay = await createCoding(fixture);
    expect(replay.id).toBe(session.id);
  });

  it("diffs the live worktree, untracked files included, without touching its index", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "src/app.ts"),
      "export const answer = 42;\n",
      "utf8",
    );
    await writeFile(join(root, "NEW.md"), "one\ntwo\n", "utf8");
    await runGit(root, ["rm", "--quiet", "README.md"]).catch(() => "");
    const stat = await diff(fixture, session.id, true);
    expect(stat.patch).toBeUndefined();
    expect(stat.files).toEqual(
      expect.arrayContaining([
        { deletions: 1, insertions: 1, path: "src/app.ts", status: "modified" },
        { deletions: 0, insertions: 2, path: "NEW.md", status: "added" },
      ]),
    );
    expect(stat.insertions).toBeGreaterThanOrEqual(3);
    const full = await diff(fixture, session.id);
    expect(full.patch).toContain("+export const answer = 42;");
    expect(full.patch).toContain("+++ b/NEW.md");
    expect(await runGit(root, ["status", "--porcelain"])).toContain(
      "?? NEW.md",
    );
  });

  it("bounds a large patch and marks it truncated", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "big.txt"),
      Array.from(
        { length: 4000 },
        (_, line) => `line ${String(line)} of the large file`,
      ).join("\n"),
      "utf8",
    );
    const result = await diff(fixture, session.id);
    expect(result.patchTruncated).toBe(true);
    expect(Buffer.byteLength(result.patch ?? "", "utf8")).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(result.files).toEqual([
      { deletions: 0, insertions: 4000, path: "big.txt", status: "added" },
    ]);
  });
});
