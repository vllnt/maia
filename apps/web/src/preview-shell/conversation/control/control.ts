import type {
  ControlSnapshot,
  PausePreview,
  SessionControl,
} from "../../frame";

/** A pause the Node previewed, which the person confirms or cancels. */
export type ReadyPause = Extract<PausePreview, { readonly status: "ready" }>;

/** Where the page stands with Pause and Resume: nothing on its way, a request on its way, or a pause to confirm. */
export type ControlPhase =
  | { readonly kind: "busy" }
  | { readonly kind: "confirm"; readonly preview: ReadyPause }
  | { readonly kind: "idle" }
  | {
      readonly kind: "resuming";
      readonly revision?: string;
      readonly sessionId: string;
    };

/** What the page holds for the bar: the Node's last answer, the phase, and the Node's words when it refused. */
export type ControlHeld = {
  readonly control?: SessionControl;
  readonly phase: ControlPhase;
  readonly problem?: string | undefined;
};

export type ControlLabel = "Paused" | "Running" | "Stopped";

/** The bar as it renders: the state, the one action, the confirm and the Node's refusal. */
export type ControlView = {
  readonly action?: "pause" | "resume";
  readonly busy: boolean;
  /** The open turns a confirmed pause stops, while the person confirms it. */
  readonly confirm?: number;
  readonly label?: ControlLabel;
  readonly problem?: string;
  readonly resuming?: true;
  readonly stopping?: true;
};

export const IDLE: ControlHeld = { phase: { kind: "idle" } };

/** Release Send when its page snapshot has caught up and the Node has finished starting. */
export const phaseAt = (
  phase: ControlPhase,
  snapshot: ControlSnapshot | undefined,
): ControlPhase => {
  if (phase.kind !== "resuming") return phase;
  if (snapshot?.sessionId !== phase.sessionId) return IDLE.phase;
  return phase.revision !== undefined &&
    !snapshot.starting &&
    BigInt(snapshot.revision) >= BigInt(phase.revision)
    ? IDLE.phase
    : phase;
};

const labelOf = (
  control: SessionControl | undefined,
  running: boolean,
): ControlLabel | undefined => {
  if (control?.stopped === true) return "Stopped";
  if (control?.goal === "paused") return "Paused";
  return running ? "Running" : undefined;
};

const actionOf = (control: SessionControl | undefined) => {
  if (control === undefined) return;
  if (control.stopped || control.goal === "paused") return "resume";
  return control.goal === undefined ? undefined : "pause";
};

/**
 * The bar of a Session: Stopped before Paused before Running, Resume for a
 * stopped or paused Session, Pause for one with an open goal (a pause holds
 * the goal, so a Session without one has none). Undefined when the bar has
 * nothing to show.
 */
export const controlViewOf = (
  { control, phase, problem }: ControlHeld,
  running: boolean,
): ControlView | undefined => {
  const label = labelOf(control, running);
  const action = actionOf(control);
  const confirm = phase.kind === "confirm" ? phase.preview.turns : undefined;
  if (
    label === undefined &&
    action === undefined &&
    confirm === undefined &&
    problem === undefined &&
    control?.stopping !== true &&
    phase.kind !== "resuming"
  )
    return undefined;
  return {
    ...(action === undefined ? {} : { action }),
    busy: phase.kind === "busy" || phase.kind === "resuming",
    ...(confirm === undefined ? {} : { confirm }),
    ...(label === undefined ? {} : { label }),
    ...(problem === undefined ? {} : { problem }),
    ...(phase.kind === "resuming" ? { resuming: true } : {}),
    ...(control?.stopping === true ? { stopping: true } : {}),
  };
};

/** The confirm's line: what a pause stops and what still runs. */
export const pauseLineOf = (turns: number) => {
  const stops =
    turns === 0
      ? "Nothing runs now."
      : `${String(turns)} open ${turns === 1 ? "turn stops" : "turns stop"}.`;
  return `Pause this Session and the agents under it? ${stops} Your own messages still run.`;
};
