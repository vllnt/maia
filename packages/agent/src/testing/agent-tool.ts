import { join } from "node:path";

import type {
  AgentSession,
  SessionManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { createMaiaAgentSession } from "../runtime/index.js";

/** One call of a registered tool, with the context the session's runner builds. */
export type ToolCall = (
  toolCallId: string,
  input: object,
) => ReturnType<ToolDefinition["execute"]>;

export type AgentToolSession = {
  readonly cwd: string;
  readonly durableSessionId?: string;
  readonly sessionManager: SessionManager;
};

/** @param session the session that registered the tool @param name the tool */
const toolCall = (session: AgentSession, name: string): ToolCall => {
  const tool = session.getToolDefinition(name);
  if (tool === undefined) throw new Error(`${name} is not registered.`);
  return (toolCallId, parameters) =>
    tool.execute(
      toolCallId,
      parameters,
      undefined,
      undefined,
      session.extensionRunner.createToolContext(
        toolCallId,
        new AbortController().signal,
      ),
    );
};

/**
 * Opens a real Maia agent session in `cwd`, with the extensions' state under
 * `<cwd>/.maia/state`, runs `run` with calls to the tool `name`, then
 * disposes of the session.
 */
export const withAgentTool = async <TResult>(
  name: string,
  input: AgentToolSession,
  run: (call: ToolCall) => Promise<TResult>,
): Promise<TResult> => {
  const { session } = await createMaiaAgentSession({
    ...input,
    agentDirectory: join(input.cwd, ".maia"),
  });
  try {
    await session.bindExtensions({});
    return await run(toolCall(session, name));
  } finally {
    session.dispose();
  }
};
