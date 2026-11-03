/** What one listing saw of the host: Claude's pid records and the process table. */
export type Observation = {
  readonly claude?: {
    readonly complete: boolean;
    readonly processIds: ReadonlyMap<string, readonly number[]>;
  };
  /** Absent when the host has no readable process table. */
  readonly processes?: {
    readonly claude: ReadonlySet<number>;
    readonly codex: readonly {
      readonly afterCommand: readonly string[];
      readonly threads: ReadonlySet<string>;
    }[];
    readonly complete: boolean;
  };
};

export type Observed = "not-running" | "running" | "unknown";

/**
 * Running means a live process: the pid record of a Claude session names a
 * process that is Claude Code. A record a crash left behind names no such
 * process, so the session is not running, once Maia has read the whole
 * process table; an unread process leaves the answer unknown. This is
 * separate from liveness (D-078), which stays conservative to refuse adoption.
 */
export const observedClaude = (
  sessionId: string,
  observation?: Observation,
): Observed => {
  const processes = observation?.processes;
  if (processes === undefined) return "unknown";
  const recorded = observation?.claude?.processIds.get(sessionId);
  if (recorded?.some((processId) => processes.claude.has(processId)) === true)
    return "running";
  if (!processes.complete) return "unknown";
  if (recorded !== undefined) return "not-running";
  return observation?.claude?.complete === true ? "not-running" : "unknown";
};

const SELECTING_COMMANDS: readonly (readonly string[])[] = [
  ["resume"],
  ["exec", "resume"],
];

/** Codex options that take the next argument as their value (`--model gpt`). */
const VALUE_OPTIONS = new Set([
  "--add-dir",
  "--ask-for-approval",
  "--cd",
  "--color",
  "--config",
  "--image",
  "--model",
  "--output-last-message",
  "--output-schema",
  "--profile",
  "--sandbox",
  "-C",
  "-a",
  "-c",
  "-i",
  "-m",
  "-o",
  "-p",
  "-s",
]);

/** The first argument from `index` that is neither an option nor an option's value. */
const positional = (
  words: readonly string[],
  index: number,
): string | undefined => {
  const word = words[index];
  if (!word?.startsWith("-")) return word;
  return positional(words, index + (VALUE_OPTIONS.has(word) ? 2 : 1));
};

/** The first positional argument after `command`, which must open the arguments. */
const selected = (
  rest: readonly string[],
  command: readonly string[],
): string | undefined =>
  command.every((word, index) => rest[index] === word)
    ? positional(rest, command.length)
    : undefined;

/** Whether a Codex process began by resuming this thread: its ID is the first positional argument. */
const resumes = (rest: readonly string[], threadId: string): boolean =>
  SELECTING_COMMANDS.some((command) => selected(rest, command) === threadId);

/**
 * Codex keeps no process record. A thread is running when a Codex process
 * holds its rollout file open, a fact the kernel reports and arguments cannot
 * fake. A process that began by resuming it (`codex resume <id>`,
 * `codex exec resume <id>`) counts too, as it may not have written yet. An ID
 * elsewhere in the arguments, in prompt text for one, selects nothing.
 * Otherwise the answer is unknown: a process of another user shows no files.
 */
export const observedCodex = (
  threadId: string,
  observation?: Observation,
): Observed =>
  observation?.processes?.codex.some(
    (process) =>
      process.threads.has(threadId) || resumes(process.afterCommand, threadId),
  ) === true
    ? "running"
    : "unknown";
