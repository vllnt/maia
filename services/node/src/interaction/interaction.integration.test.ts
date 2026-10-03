import { it } from "@effect/vitest";
import {
  interactionCancelResultSchema,
  type InteractionCreateParameters,
  interactionCreateResultSchema,
  interactionListResultSchema,
  interactionRespondResultSchema,
  interactionShowResultSchema,
  MaiaClientError,
} from "@maiaos/sdk";
import {
  connectNodeApi,
  createNodeApiClient,
  type DiscoveredNodeApiConnection,
} from "@maiaos/sdk/node";
import { Effect, FileSystem, Ref } from "effect";
import { expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../testing/built-interaction.js";

const connect = (root: string) =>
  Effect.tryPromise((signal) =>
    connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    }),
  );
const prepareScope = (root: string, connection: DiscoveredNodeApiConnection) =>
  Effect.gen(function* () {
    const rootPath = yield* createInteractionTestRepository(root);
    const registered = yield* Effect.tryPromise((signal) =>
      connection.client.registerProject(
        {
          commandId: "command_register",
          expectedRevision: "0",
          name: "Interaction fixture",
          rootPath,
        },
        { messageId: "request_register", signal },
      ),
    );
    const created = yield* Effect.tryPromise((signal) =>
      connection.client.createSession(
        {
          commandId: "command_session",
          expectedRevision: "0",
          workspaceId: registered.workspace.id,
        },
        { messageId: "request_session", signal },
      ),
    );
    return {
      projectId: registered.project.id,
      session: {
        revision: created.session.revision,
        sessionId: created.session.id,
      },
    };
  });
const textAnswer =
  "PRIVATE_BUILT_INTERACTION_ANSWER\nLiteral <script>not executable</script>";

const transportChecks = (
  connection: DiscoveredNodeApiConnection,
  credential: string,
  input: InteractionCreateParameters,
) =>
  Effect.gen(function* () {
    const status = yield* Ref.make(0);
    const denied = createNodeApiClient({
      credential: "z".repeat(43),
      endpoint: connection.descriptor.endpoint,
      fetch: (url, init) =>
        Effect.runPromise(
          Effect.tryPromise(() => fetch(url, init)).pipe(
            Effect.tap((response) => Ref.set(status, response.status)),
          ),
        ),
    });
    yield* Effect.flip(
      Effect.tryPromise((signal) =>
        denied.listInteractions(
          { limit: 8, projectId: input.projectId, sessionId: input.sessionId },
          { messageId: "request_denied", signal },
        ),
      ),
    );
    expect(yield* Ref.get(status)).toBe(401);
    const calls = yield* Ref.make(0);
    const lossy = createNodeApiClient({
      credential,
      endpoint: connection.descriptor.endpoint,
      fetch: (url, init) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* Ref.update(calls, (count) => count + 1);
            const response = yield* Effect.tryPromise(() => fetch(url, init));
            expect(response.status).toBe(200);
            yield* Effect.tryPromise(() => response.arrayBuffer());
            return yield* Effect.fail(
              new Error("Fixture discarded a completed acknowledgement."),
            );
          }),
        ),
    });
    const error = yield* Effect.flip(
      Effect.tryPromise({
        catch: (error) => error,
        try: (signal) =>
          lossy.createInteraction(input, { messageId: "request_lost", signal }),
      }),
    );
    expect(error).toBeInstanceOf(MaiaClientError);
    if (!(error instanceof MaiaClientError))
      throw new Error("Expected a classified SDK error.");
    expect(error.code).toBe("outcome_unknown");
    expect(yield* Ref.get(calls)).toBe(1);
    const reconciled = yield* Effect.tryPromise((signal) =>
      connection.client.createInteraction(input, {
        messageId: "request_reconcile",
        signal,
      }),
    );
    expect(reconciled.delivery).toBe("duplicate");
    return reconciled;
  });

it.live(
  "built CLI/SDK/ordinary Node record questions without activation and preserve scope, privacy, replay and restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-i37-",
      });
      const node = yield* startInteractionTestNode(root, "first");
      const connection = yield* connect(root);
      const credential = (yield* fs.readFileString(
        connection.descriptor.credentialPath,
      )).trim();
      const scope = yield* prepareScope(root, connection);
      const baseline = yield* Effect.tryPromise((signal) =>
        connection.client.showSession(
          { sessionId: scope.session.sessionId },
          { messageId: "request_before", signal },
        ),
      );
      const input: InteractionCreateParameters = {
        body: "Record fixture text. This does not authorize an operation.",
        commandId: "command_question",
        expectedSessionRevision: scope.session.revision,
        kind: "question",
        origin: { kind: "external-cli" },
        projectId: scope.projectId,
        sessionId: scope.session.sessionId,
        subject: "Synthetic record-only check",
      };
      const cli = (argv: readonly string[], parameters?: unknown) =>
        runInteractionTestCli(root, argv, parameters);
      const created = interactionCreateResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "create"], input),
        ),
      );
      expect(created.interaction.activationId).toBeNull();
      expect(created.interaction.wakeDisposition).toBe("record-only");
      const id = created.interaction.interactionId;
      const listed = interactionListResultSchema.parse(
        interactionCliResult(
          yield* cli([
            "session",
            "interaction",
            "list",
            "--session",
            scope.session.sessionId,
            "--project",
            scope.projectId,
            "--limit",
            "8",
          ]),
        ),
      );
      expect(listed.items.map((item) => item.interactionId)).toEqual([id]);
      const shown = interactionShowResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "show", id]),
        ),
      );
      expect(shown.interaction.lifecycleStatus).toBe("pending");
      const respond = {
        answer: { kind: "text", value: textAnswer },
        commandId: "command_answer",
        expectedRevision: "1",
        interactionId: id,
      } as const;
      const answered = interactionRespondResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "respond"], respond),
        ),
      );
      expect(answered.interaction.answer).toEqual(respond.answer);
      expect(
        interactionCliError(
          yield* cli(["session", "interaction", "respond"], {
            ...respond,
            commandId: "command_stale",
          }),
        ),
      ).toBe("storage_conflict");
      const receipt = yield* Effect.tryPromise((signal) =>
        connection.client.getReceipt(
          { commandId: respond.commandId },
          { messageId: "request_receipt", signal },
        ),
      );
      expect(
        JSON.stringify(receipt).includes("PRIVATE_BUILT_INTERACTION_ANSWER"),
      ).toBe(false);
      const page = yield* cli([
        "session",
        "interaction",
        "list",
        "--session",
        scope.session.sessionId,
        "--project",
        scope.projectId,
      ]);
      expect(page.stdout.includes("PRIVATE_BUILT_INTERACTION_ANSWER")).toBe(
        false,
      );
      const selection = interactionCreateResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "create"], {
            ...input,
            commandId: "command_selection",
            kind: "selection",
            options: [
              { label: "Yes", optionId: "yes" },
              { label: "No", optionId: "no" },
            ],
          }),
        ),
      );
      const cancelled = interactionCancelResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "cancel"], {
            commandId: "command_cancel",
            expectedRevision: "1",
            interactionId: selection.interaction.interactionId,
          }),
        ),
      );
      expect(cancelled.interaction.lifecycleStatus).toBe("cancelled");
      expect(
        interactionCliError(
          yield* cli(["session", "interaction", "create"], {
            ...input,
            commandId: "command_wrong_scope",
            projectId: "project_missing",
          }),
        ),
      ).toBe("resource_not_found");
      expect(
        interactionCliError(
          yield* cli(["session", "interaction", "create"], {
            ...input,
            activationId: "activation_forged",
            commandId: "command_bad",
          }),
        ),
      ).toBe("invalid_argument");
      yield* transportChecks(connection, credential, {
        ...input,
        commandId: "command_lost",
      });
      const firstPage = yield* Effect.tryPromise((signal) =>
        connection.client.listInteractions(
          {
            limit: 1,
            projectId: scope.projectId,
            sessionId: scope.session.sessionId,
          },
          { messageId: "request_page", signal },
        ),
      );
      expect(firstPage.nextCursor).toBeDefined();
      expect(
        yield* Effect.tryPromise((signal) =>
          connection.client.showSession(
            { sessionId: scope.session.sessionId },
            { messageId: "request_after", signal },
          ),
        ),
      ).toEqual(baseline);
      yield* stopInteractionTestNode(node, connection.client, [
        credential,
        textAnswer,
        "PRIVATE_BUILT_INTERACTION_ANSWER",
      ]);
      const restarted = yield* startInteractionTestNode(root, "second");
      const reconnected = yield* connect(root);
      const restartedCredential = (yield* fs.readFileString(
        reconnected.descriptor.credentialPath,
      )).trim();
      const duplicate = interactionCreateResultSchema.parse(
        interactionCliResult(
          yield* cli(["session", "interaction", "create"], input),
        ),
      );
      expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
      expect(
        interactionRespondResultSchema.parse(
          interactionCliResult(
            yield* cli(["session", "interaction", "respond"], respond),
          ),
        ),
      ).toEqual({ ...answered, delivery: "duplicate" });
      expect(
        interactionShowResultSchema.parse(
          interactionCliResult(
            yield* cli(["session", "interaction", "show", id]),
          ),
        ).interaction.answer,
      ).toEqual(respond.answer);
      const continued = interactionListResultSchema.parse(
        interactionCliResult(
          yield* cli([
            "session",
            "interaction",
            "list",
            "--session",
            scope.session.sessionId,
            "--project",
            scope.projectId,
            "--after",
            firstPage.nextCursor ?? "missing",
            "--limit",
            "8",
          ]),
        ),
      );
      expect(continued.items).toHaveLength(2);
      expect(continued.items.some((item) => item.interactionId === id)).toBe(
        false,
      );
      yield* stopInteractionTestNode(restarted, reconnected.client, [
        credential,
        restartedCredential,
        textAnswer,
        "PRIVATE_BUILT_INTERACTION_ANSWER",
      ]);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  { timeout: 90_000 },
);
