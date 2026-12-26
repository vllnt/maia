import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type AgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { createMaiaAgentSession } from "../runtime/index.js";

export type KernelFixture = {
  readonly notes: string[];
  readonly root: string;
  readonly session: AgentSession;
};

export const withKernel = async (
  options: {
    readonly durableSessionId?: string;
    readonly rpc?: boolean;
    readonly standalone?: boolean;
  },
  run: (fixture: KernelFixture) => Promise<void>,
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-kernel-"));
  try {
    const { session } = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: root,
      sessionManager: SessionManager.inMemory(root),
      ...options,
    });
    try {
      await session.bindExtensions({});
      await run({ notes: [], root, session });
    } finally {
      session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

// The session's own runner builds the command and tool contexts; a test
// swaps in the UI methods it watches and keeps Pi's defaults for the rest.
const commandContext = ({ notes, session }: KernelFixture) => {
  const runner = session.extensionRunner;
  runner.setUIContext({
    ...runner.getUIContext(),
    notify: (text: string) => {
      notes.push(text);
    },
  });
  return runner.createCommandContext();
};

export const runCommand = async (
  fixture: KernelFixture,
  name: string,
  argumentsText: string,
) => {
  const command = fixture.session.extensionRunner.getCommand(name);
  if (command === undefined) throw new Error(`/${name} is not registered.`);
  await command.handler(argumentsText, commandContext(fixture));
  return fixture.notes.at(-1);
};

export const runTool = (
  fixture: KernelFixture,
  name: string,
  input: object,
) => {
  const tool = fixture.session.getToolDefinition(name);
  if (tool === undefined) throw new Error(`${name} is not registered.`);
  return tool.execute(
    "call",
    input,
    undefined,
    undefined,
    fixture.session.extensionRunner.createToolContext(
      "call",
      new AbortController().signal,
    ),
  );
};

export const section = async (fixture: KernelFixture, name: string) => {
  const result = await fixture.session.extensionRunner.emitBeforeAgentStart(
    "Continue",
    undefined,
    { cwd: fixture.root },
  );
  return result.systemPromptOptions.sections[name];
};

export const toolCall = (
  fixture: KernelFixture,
  toolName: string,
  input: object,
) =>
  fixture.session.extensionRunner.emitToolCall({
    input,
    toolCallId: "call",
    toolName,
    type: "tool_call",
  } as Parameters<AgentSession["extensionRunner"]["emitToolCall"]>[0]);
