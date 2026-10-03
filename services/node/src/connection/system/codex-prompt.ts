import type { DetectedExecutor } from "@maiaos/protocol";
import { Option } from "effect";

export type WorkerPromptCheck = NonNullable<DetectedExecutor["workerPrompt"]>;

/** A Skill no home holds but the check's own, so its name in a render proves the Skills list. */
export const SENTINEL_SKILL_NAME = "maia-prompt-sentinel";

export const SENTINEL_SKILL = [
  "---",
  `name: ${SENTINEL_SKILL_NAME}`,
  "description: Marks the Skills list in Maia's worker prompt check.",
  "---",
  "",
  "Maia renders this Skill to check its worker prompt keys.",
  "",
].join("\n");

/** Renders the model-visible input: no model, network or sign-in. */
export const PROMPT_INPUT_ARGUMENTS = ["debug", "prompt-input"] as const;

/** The Skills list, its instructions and the multi-agent role text. */
const MARKERS = [
  SENTINEL_SKILL_NAME,
  "<skills_instructions>",
  "<multi_agent_role>",
] as const;

type Render = { readonly exitCode: number; readonly stdout: string };

/**
 * The control render (no keys) must show every marker, or the check cannot
 * tell; the worker render (Maia's keys) must exit 0 and show none.
 */
export const judgeWorkerPrompt = (
  control: Option.Option<Render>,
  worker: Option.Option<Render>,
): WorkerPromptCheck => {
  const controlShowsAll = Option.exists(
    control,
    (render) =>
      render.exitCode === 0 &&
      MARKERS.every((marker) => render.stdout.includes(marker)),
  );
  if (!controlShowsAll || Option.isNone(worker)) return "inconclusive";
  return worker.value.exitCode === 0 &&
    MARKERS.every((marker) => !worker.value.stdout.includes(marker))
    ? "ok"
    : "failed";
};
