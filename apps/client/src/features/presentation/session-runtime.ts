import type { PresentationSessionListResult } from "@maiaos/client-core/presentation";

type Observation =
  PresentationSessionListResult["observations"]["items"][number];
type Runtime = NonNullable<Observation["runtime"]>;
type SessionState =
  PresentationSessionListResult["resources"]["items"][number]["state"];

export type SessionBadgeTone = "danger" | "neutral" | "positive" | "warning";

/** What one Session row shows; every value comes from the Node projection. */
export type SessionRuntimeRow = {
  readonly detail: string;
  readonly health?: {
    readonly label: Runtime["health"];
    readonly tone: SessionBadgeTone;
  };
  readonly runtime?: string;
  readonly state: {
    readonly label: SessionState;
    readonly tone: SessionBadgeTone;
  };
};

const runtimeLabel = (runtime: Runtime["runtime"]): string => {
  switch (runtime) {
    case "claude-code":
      return "Claude Code";
    case "codex-cli":
      return "Codex";
    case "pi":
      return "Pi";
  }
};

const HEALTH_TONES: Record<Runtime["health"], SessionBadgeTone> = {
  idle: "neutral",
  stalled: "warning",
  working: "positive",
};

const stateTone = (state: SessionState): SessionBadgeTone => {
  switch (state) {
    case "failed":
      return "danger";
    case "interrupted":
    case "recovering":
    case "waiting-approval":
      return "warning";
    case "running":
      return "positive";
    case "idle":
    case "starting":
    case "stopped":
    case "stopping":
      return "neutral";
  }
};

/** 850ms, 12s, 3m04s, 1h02m. */
export const formatDuration = (milliseconds: number): string => {
  if (milliseconds < 1000) return `${String(Math.max(0, milliseconds))}ms`;
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return `${String(minutes)}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${String(Math.floor(minutes / 60))}h${String(minutes % 60).padStart(2, "0")}m`;
};

const runtimeDetail = (runtime: Runtime): string =>
  [
    runtime.turn === undefined
      ? "no turn"
      : `turn ${formatDuration(runtime.turn.elapsedMilliseconds)}`,
    `idle ${formatDuration(runtime.activity.idleMilliseconds)}`,
    `${String(runtime.activity.eventCount)} records`,
    ...(runtime.activity.lastEventKind === undefined
      ? []
      : [`last ${runtime.activity.lastEventKind}`]),
    ...(runtime.process?.rssBytes === undefined
      ? []
      : [`${String(Math.round(runtime.process.rssBytes / 1_048_576))} MiB`]),
  ].join(" · ");

export const describeSessionRuntime = (
  state: SessionState,
  observation?: Observation,
): SessionRuntimeRow => {
  const runtime = observation?.runtime;
  const row = {
    state: { label: state, tone: stateTone(state) },
  };
  if (runtime === undefined) return { ...row, detail: "No live runtime" };
  return {
    ...row,
    detail: runtimeDetail(runtime),
    health: { label: runtime.health, tone: HEALTH_TONES[runtime.health] },
    runtime: runtimeLabel(runtime.runtime),
  };
};
