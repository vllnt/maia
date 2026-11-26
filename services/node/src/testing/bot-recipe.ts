import {
  NODE_API_MCP_PATH,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";

import { interactionTestProfile } from "./built-interaction.js";

const PROTOCOL_VERSION = "2026-07-28";
const META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", PROTOCOL_VERSION],
]);

/** One tool result: whether it failed, and its JSON text parsed. */
export type ToolResult = { readonly isError: boolean; readonly value: unknown };

type McpAnswer = {
  readonly result: {
    readonly content?: readonly { readonly text: string }[];
    readonly isError?: boolean;
    readonly tools?: readonly { readonly name: string }[];
  };
};

/** The headers of one stateless MCP call; a tool call also names its tool. */
const headersOf = (token: string, method: string, parameters: object) =>
  [
    ["accept", "application/json, text/event-stream"],
    ["authorization", `Bearer ${token}`],
    ["content-type", "application/json"],
    ["mcp-method", method],
    ["mcp-protocol-version", PROTOCOL_VERSION],
    ...("name" in parameters
      ? [["mcp-name", String(parameters.name)] as const]
      : []),
  ] satisfies (readonly [string, string])[];

/** One JSON-RPC message in one POST, with the bot's bearer token. */
const post = (
  { origin, token }: { readonly origin: string; readonly token: string },
  {
    id,
    method,
    parameters,
  }: {
    readonly id: number;
    readonly method: string;
    readonly parameters: object;
  },
) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id,
        jsonrpc: "2.0",
        method,
        params: { ...parameters, _meta: META },
      }),
      headers: headersOf(token, method, parameters).map(
        ([name, value]): [string, string] => [name, value],
      ),
      method: "POST",
      signal,
    });
    if (response.status !== 200)
      throw new Error(`The MCP endpoint answered ${String(response.status)}.`);
    return (await response.json()) as McpAnswer;
  });

/** The bot's MCP client: a stub over plain HTTP that holds the bot's token and nothing else. */
export const botClient = (origin: string, token: string) => {
  const ids = { next: 0 };
  const send = (method: string, parameters: object) =>
    post({ origin, token }, { id: (ids.next += 1), method, parameters });
  return {
    call: (name: string, values: object) =>
      Effect.map(
        send("tools/call", { arguments: values, name }),
        ({ result }): ToolResult => ({
          isError: result.isError === true,
          value: JSON.parse(result.content?.[0]?.text ?? "null") as unknown,
        }),
      ),
    listTools: Effect.map(send("tools/list", {}), ({ result }) =>
      (result.tools ?? []).map((tool) => tool.name),
    ),
  };
};

export type BotClient = ReturnType<typeof botClient>;

/** The person's own SDK client, with the Node's operator credential. */
export const personClient = (root: string, origin: string) =>
  Effect.gen(function* () {
    const { credentialPath } = resolveCurrentLocalNodeProfileLocation({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
    });
    const credential = yield* (yield* FileSystem.FileSystem).readFileString(
      credentialPath,
    );
    return createNodeApiClient({
      credential: credential.trim(),
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      },
    });
  });
