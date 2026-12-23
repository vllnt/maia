import type { Connection } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../../runtime/process/resource/contract/index.js";
import { executorSessionMemoryBytes } from "../../host-authority/index.js";
import { codexSessionEnvironment } from "../session-launch/index.js";
import { requireSupportedCodexVersion } from "../session-protocol/index.js";
import { acquireCodexSessionProcess } from "../transport/index.js";

import { CodexSessionChannel } from "./session-channel.js";

export type CodexReadChannelInput = {
  readonly commandId: string;
  readonly configRoot: Connection["configRoot"];
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly executable: {
    readonly executable: string;
    readonly prefixArguments: readonly string[];
  };
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  /** A private, existing directory: the process's working and temp directory. */
  readonly temporaryDirectory: string;
};

const initialize = (channel: CodexSessionChannel, maiaVersion: string) =>
  channel
    .request({
      method: "initialize",
      params: {
        clientInfo: {
          name: "maia_node",
          title: "Maia Node",
          version: maiaVersion,
        },
      },
    })
    .pipe(
      Effect.flatMap(requireSupportedCodexVersion),
      Effect.map(() => {
        channel.notify("initialized", {});
        return channel;
      }),
    );

/**
 * `codex app-server` on one account root under the `codex-probe` owner,
 * initialized and starting no thread: account probes and session discovery
 * read through it. The channel lives as long as the caller's scope. A probe
 * holds no host authority, so its tree gets a sandboxed Session's memory cap.
 */
export const openCodexReadChannel = Effect.fn("CodexReadChannel.open")(
  function* (
    input: CodexReadChannelInput,
  ): Effect.fn.Return<CodexSessionChannel, NodeRuntimeError, Scope.Scope> {
    const owned = yield* acquireCodexSessionProcess(input.manager, {
      arguments_: [
        ...input.executable.prefixArguments,
        "app-server",
        "--stdio",
      ],
      environment: codexSessionEnvironment({
        base: input.environment,
        connection: { configRoot: input.configRoot },
        temporaryDirectory: input.temporaryDirectory,
      }),
      executable: input.executable.executable,
      maximumMemoryBytes: executorSessionMemoryBytes({}),
      owner: { commandId: input.commandId, kind: "codex-probe" },
      workingDirectory: input.temporaryDirectory,
    });
    return yield* initialize(
      new CodexSessionChannel(owned.transport),
      input.maiaVersion,
    );
  },
);
