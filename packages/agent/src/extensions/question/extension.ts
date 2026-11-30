import { Type } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

const parameters = Type.Object({
  question: Type.String({ maxLength: 1024, minLength: 1 }),
});

type ExecuteQuestion = ToolDefinition<typeof parameters>["execute"];

const textResult = (text: string) => ({
  content: [{ text, type: "text" as const }],
  details: undefined,
});

/**
 * Asks the person through the session's UI and waits for the answer. Under
 * `maia agent --rpc` the request reaches Maia Node as an
 * `extension_ui_request`, and the Node holds it for a person.
 */
const askPerson: ExecuteQuestion = async (...call) => {
  const [, input] = call;
  const context = call[4];
  const answer = await context.ui.input(input.question);
  return textResult(answer ?? "The person gave no answer.");
};

/** The question tool a Node-run Maia agent asks a person with. */
export const questionExtension = (pi: ExtensionAPI): void => {
  pi.registerTool({
    description:
      "Ask the person one question and wait for the answer. Use it when you need a decision you cannot make yourself.",
    execute: askPerson,
    executionMode: "sequential",
    label: "Question",
    name: "question",
    parameters,
    promptSnippet: "Ask the person one question and wait for the answer",
  });
};
