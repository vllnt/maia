import { scriptedReads } from "./scripted-reads.js";
import type { Reply } from "./scripted-transport.js";

const ROUTINE = {
  commandId: "command_fixture",
  name: "Fixture routine",
  schedule: { expression: "0 9 * * *", timezone: "UTC" },
  template: {
    executor: "codex-cli",
    projectId: "project_fixture",
    prompt: "Triage the open issues.",
  },
} as const;

/** A reply that fails the request: a refusal, or no answer at all. */
type FailingReply = Exclude<Reply, { readonly result: object }>;

/**
 * What a command's SDK call rejects with when the scripted Node answers it
 * with `reply`: the SDK's own error, as a `CommandRun` returns it, raised by
 * the real client over the scripted transport.
 */
export const sdkFailure = (reply: FailingReply): Promise<never> =>
  scriptedReads(() => reply)
    .client.previewRoutineCreate(ROUTINE, { messageId: "request_fixture" })
    .then(() => {
      throw new Error("The scripted Node did not fail the request.");
    });
