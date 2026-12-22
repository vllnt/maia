import type { SessionObservation, SessionObserveResult } from "@maiaos/sdk";

type RuntimeView = NonNullable<SessionObservation["runtime"]>;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MEBIBYTE = 1024 * 1024;

const pad = (value: number): string => String(value).padStart(2, "0");

/** Renders a duration as 850ms, 12s, 3m04s or 1h02m. */
export const formatDuration = (milliseconds: number): string => {
  if (milliseconds < SECOND) return `${String(milliseconds)}ms`;
  if (milliseconds < MINUTE)
    return `${String(Math.floor(milliseconds / SECOND))}s`;
  if (milliseconds < HOUR)
    return `${String(Math.floor(milliseconds / MINUTE))}m${pad(Math.floor((milliseconds % MINUTE) / SECOND))}s`;
  return `${String(Math.floor(milliseconds / HOUR))}h${pad(Math.floor((milliseconds % HOUR) / MINUTE))}m`;
};

const measured = (
  value: number | undefined,
  format: (present: number) => string,
): string => (value === undefined ? "n/a" : format(value));

const describeProcess = (runtime: RuntimeView): string => {
  const usage = runtime.process;
  if (usage === undefined) return "process=n/a";
  const cpu = measured(usage.cpuTimeMilliseconds, formatDuration);
  const rss = measured(
    usage.rssBytes,
    (bytes) => `${String(Math.round(bytes / MEBIBYTE))}MiB`,
  );
  const count = measured(usage.processCount, String);
  return `cpu=${cpu}\trss=${rss}\tprocs=${count}`;
};

const describeTurn = (runtime: RuntimeView): string =>
  runtime.turn === undefined
    ? "turn=-"
    : `turn=${runtime.turn.turnId}\telapsed=${formatDuration(runtime.turn.elapsedMilliseconds)}`;

const describeRuntime = (runtime: RuntimeView): string => {
  const { activity, health } = runtime;
  return [
    runtime.runtime,
    health,
    describeTurn(runtime),
    `idle=${formatDuration(activity.idleMilliseconds)}`,
    `events=${String(activity.eventCount)}`,
    `last=${activity.lastEventKind ?? "-"}`,
    `declined=${String(activity.declinedRequests)}`,
    describeProcess(runtime),
  ].join("\t");
};

/**
 * One line per Session: its ID, why it needs a person (or `-`), then its
 * runtime; stalled lines tell an operator where to act.
 */
export const formatSessionObservation = (
  result: SessionObserveResult,
): string => {
  const header = `observed ${result.observedAt}\tstall-after=${String(result.stallAfterSeconds)}s`;
  const lines = result.items.map(
    (item) =>
      `${item.sessionId}\t${item.attention ?? "-"}\t${item.runtime === undefined ? "not-live" : describeRuntime(item.runtime)}`,
  );
  return `${[header, ...(lines.length === 0 ? ["No live sessions."] : lines)].join("\n")}\n`;
};
