import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { projectListResultSchema } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../binaries/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../executor-node/index.js";

import { ECHO_EXECUTOR_ID, QUIET_ECHO_EXECUTOR_ID } from "./index.js";
import {
  cli,
  createOnGateway,
  echoSession,
  gatewayWorkspace,
  linuxOrArm,
  sessionRevision,
  showTurn,
} from "./testing/echo-cli.js";

const pngBytes = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("fixture"),
]);

const sendWithFile = (
  input: {
    readonly commandId: string;
    readonly path: string;
    readonly revision: string;
    readonly sessionId: string;
  },
  root: string,
) =>
  runInteractionTestCli(
    root,
    [
      "session",
      "turn",
      "send",
      "--session",
      input.sessionId,
      "--prompt-stdin",
      "--expected-revision",
      input.revision,
      "--attach",
      input.path,
      "--command-id",
      input.commandId,
    ],
    "look at this",
  );

it.live.skipIf(linuxOrArm())(
  "the built CLI sends an image to an executor that takes files and refuses a disallowed or oversize file before it sends anything",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-attach-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const first = yield* echoSession(root, ECHO_EXECUTOR_ID, "ping");
      yield* cli(root, ["session", "turn", "wait", first, "--timeout", "5s"]);
      const { sessionId } = (yield* showTurn(root, first)).turn;
      yield* fs.writeFile(`${root}/shot.png`, pngBytes);
      yield* fs.writeFile(`${root}/notes.txt`, Buffer.from("plain text"));
      yield* fs.writeFile(
        `${root}/big.png`,
        Buffer.concat([pngBytes, Buffer.alloc(600 * 1024)]),
      );

      const revision = yield* sessionRevision(root, sessionId);
      const sent = interactionCliResult(
        yield* sendWithFile(
          {
            commandId: "attach-ok",
            path: `${root}/shot.png`,
            revision,
            sessionId,
          },
          root,
        ),
      ) as { readonly turnId: string };
      const sha256 = createHash("sha256").update(pngBytes).digest("hex");
      yield* cli(root, [
        "session",
        "turn",
        "wait",
        sent.turnId,
        "--timeout",
        "5s",
      ]);
      const { turn } = yield* showTurn(root, sent.turnId, "--include-content");
      expect(turn.attachments).toEqual([
        {
          byteLength: pngBytes.byteLength,
          mediaType: "image/png",
          name: "shot.png",
          sha256,
        },
      ]);
      expect(turn.responseText).toBe(
        `echo: look at this [attached: shot.png image/png ${sha256}]`,
      );

      const settled = yield* sessionRevision(root, sessionId);
      yield* Effect.forEach(
        [
          ["notes.txt", "attach-text"],
          ["big.png", "attach-big"],
        ] as const,
        ([name, commandId]) =>
          Effect.gen(function* () {
            const refused = yield* sendWithFile(
              {
                commandId,
                path: `${root}/${name}`,
                revision: settled,
                sessionId,
              },
              root,
            );
            expect(interactionCliError(refused)).toBe(
              "turn_attachment_refused",
            );
            expect(yield* sessionRevision(root, sessionId)).toBe(settled);
          }),
      );
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI refuses a file for an executor that declares no attachments and sends nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-attach-quiet-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const turnId = yield* echoSession(root, QUIET_ECHO_EXECUTOR_ID, "ping");
      yield* cli(root, ["session", "turn", "wait", turnId, "--timeout", "5s"]);
      const { sessionId } = (yield* showTurn(root, turnId)).turn;
      yield* fs.writeFile(`${root}/shot.png`, pngBytes);
      const revision = yield* sessionRevision(root, sessionId);

      const refused = yield* sendWithFile(
        {
          commandId: "attach-quiet",
          path: `${root}/shot.png`,
          revision,
          sessionId,
        },
        root,
      );
      expect(interactionCliError(refused)).toBe("turn_attachment_refused");
      expect(
        (
          JSON.parse(refused.stderr) as {
            readonly error: { readonly message: string };
          }
        ).error.message,
      ).toBe("This Session's executor takes no attachments.");
      expect(yield* sessionRevision(root, sessionId)).toBe(revision);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "an invalid tool rules file refuses to start a Session, naming the file and key and never the value",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tool-rules-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      yield* fs.makeDirectory(`${root}/repository/.maia`);
      yield* fs.writeFileString(
        `${root}/repository/.maia/tool-rules.json`,
        JSON.stringify({
          rules: [{ action: "deny", kind: "command", prefix: "SECRET\u0007" }],
          schemaVersion: 1,
        }),
      );
      const { connectionId, workspaceId } = yield* gatewayWorkspace(root);
      const refused = yield* createOnGateway(root, {
        connectionId,
        executor: ECHO_EXECUTOR_ID,
        message: "ping",
        workspaceId,
      });
      expect(refused.code).not.toBe(0);
      expect(`${refused.stdout}${refused.stderr}`).not.toContain("SECRET");
      expect(JSON.parse(refused.stdout)).toMatchObject({
        result: {
          result: {
            items: [
              {
                error: {
                  code: "configuration_invalid",
                  message:
                    "The Project's .maia/tool-rules.json is invalid: check rule 1's 'prefix'; it takes schemaVersion 1 and a 'rules' list of allow, ask or deny rules.",
                  operationId: "session.start",
                },
                stage: "refused",
              },
            ],
          },
        },
      });
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

it.live.skipIf(linuxOrArm())(
  "the built CLI shows a Project's tool rules: none without a file, the file's rules in order, and an invalid file's key without its value",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-tool-rules-show-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const [project] = projectListResultSchema.parse(
        yield* cli(root, ["project", "list"]),
      ).items;
      const projectId = project?.id ?? "";
      const show = ["project", "tool-rules", "show", projectId];
      expect(yield* cli(root, show)).toEqual({
        method: "project.tool-rules.show",
        projectId,
        rules: [],
        source: "none",
      });

      yield* fs.makeDirectory(`${root}/repository/.maia`);
      const rulesFile = `${root}/repository/.maia/tool-rules.json`;
      const rules = [
        { action: "deny", kind: "command", prefix: "pnpm publish" },
        { action: "allow", kind: "file_change", path: "src/**" },
      ];
      yield* fs.writeFileString(
        rulesFile,
        JSON.stringify({ rules, schemaVersion: 1 }),
      );
      expect(yield* cli(root, show)).toEqual({
        method: "project.tool-rules.show",
        projectId,
        rules,
        source: "file",
      });

      yield* fs.writeFileString(
        rulesFile,
        JSON.stringify({
          rules: [{ action: "deny", kind: "command", prefix: "SECRET\u0007" }],
          schemaVersion: 1,
        }),
      );
      const invalid = yield* runInteractionTestCli(root, show);
      expect(invalid.stderr).not.toContain("SECRET");
      expect(JSON.parse(invalid.stderr)).toMatchObject({
        error: {
          code: "configuration_invalid",
          message:
            "The Project's .maia/tool-rules.json is invalid: check rule 1's 'prefix'; it takes schemaVersion 1 and a 'rules' list of allow, ask or deny rules.",
        },
      });
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);
