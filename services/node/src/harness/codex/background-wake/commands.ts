import { Schema } from "effect";

import type { BackgroundJobSink } from "../../conversation/background/index.js";

const commandRecordSchema = Schema.Struct({
  item: Schema.Struct({
    command: Schema.String,
    id: Schema.String,
    status: Schema.optional(Schema.String),
    type: Schema.Literal("commandExecution"),
  }),
  turnId: Schema.String,
});
const decodeCommandRecord = Schema.decodeUnknownOption(commandRecordSchema);

/** How a command ended: stopped when the Node stopped it, else as Codex reports it. */
const endOf = (status: string | undefined, stopped: boolean) => {
  if (stopped) return "stopped";
  return status === "completed" ? "completed" : "failed";
};

/** The most commands of running turns the tracker holds; a turn seldom runs more at once. */
const MAX_OPEN_COMMANDS = 64;

/** A command's harness key: the turn that started it and its item, as its wake key names them. */
export const codexCommandKey = (turnId: string, itemId: string): string =>
  `${turnId}:${itemId}`;

/**
 * The commands Codex runs, and which outlive their turn. Codex reports a
 * command's start and end with the turn that started it, and nothing marks a
 * command that will outlive the turn; a command still open when its turn ends
 * is one, so the turn's end reports it as a background job. Its late end
 * ends the job (`ended`).
 */
export class CodexBackgroundCommands {
  readonly #open = new Map<
    string,
    {
      readonly command: string;
      readonly startedAt: number;
      readonly turnId: string;
    }
  >();

  constructor(
    private readonly sink: BackgroundJobSink | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** Notes a command of a running turn starting or ending. */
  observe(record: {
    readonly method?: string;
    readonly params?: unknown;
  }): void {
    if (record.method !== "item/started" && record.method !== "item/completed")
      return;
    const decoded = decodeCommandRecord(record.params);
    if (decoded._tag === "None") return;
    const { item, turnId } = decoded.value;
    const key = codexCommandKey(turnId, item.id);
    if (record.method === "item/completed") this.#open.delete(key);
    else if (this.#open.size < MAX_OPEN_COMMANDS)
      this.#open.set(key, {
        command: item.command,
        startedAt: this.now(),
        turnId,
      });
  }

  /** Reports the commands still open when `turnId` ended as background jobs. */
  turnEnded(turnId: string): void {
    [...this.#open].forEach(([key, open]) => {
      if (open.turnId !== turnId) return;
      this.#open.delete(key);
      this.sink?.started({
        kind: "shell",
        label: open.command,
        nativeId: key,
        startedAt: open.startedAt,
      });
    });
  }

  /**
   * Ends the job a late `item/completed` names, and returns its key. Codex
   * reports `completed` or `failed`; a person's interrupt of the turn reads
   * as stopped.
   */
  ended(
    record: { readonly method?: string; readonly params?: unknown },
    stopped: boolean,
  ): string | undefined {
    if (record.method !== "item/completed") return;
    const decoded = decodeCommandRecord(record.params);
    if (decoded._tag === "None") return;
    const { item, turnId } = decoded.value;
    const key = codexCommandKey(turnId, item.id);
    this.sink?.ended(key, endOf(item.status, stopped));
    return key;
  }

  /** Says nothing waits on these jobs any more. */
  release(keys: readonly string[]): void {
    this.sink?.released(keys);
  }
}
