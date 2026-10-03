import type {
  CockpitError,
  LifecycleAction,
} from "@maiaos/client-core/cockpit";

/** Each action's button, its question, what happens and its notices. */
export const LIFECYCLE_COPY: Readonly<
  Record<
    LifecycleAction,
    {
      readonly button: string;
      readonly done: string;
      readonly effect: string;
      readonly title: string;
    }
  >
> = {
  archive: {
    button: "Archive",
    done: "Archived.",
    effect: "stops; its work is committed to its branch, which is kept.",
    title: "Archive Session?",
  },
  resume: {
    button: "Resume",
    done: "Resumed.",
    effect: "starts again.",
    title: "Resume Session?",
  },
  stop: {
    button: "Stop",
    done: "Stopped.",
    effect: "stops. Queued messages are dropped. You can resume it later.",
    title: "Stop Session?",
  },
};

/** The Node's own explanation, else a next step. */
export const refusal = (action: LifecycleAction, error: CockpitError) =>
  `Couldn’t ${action}. ${error.detail ?? "Try again."}`;
