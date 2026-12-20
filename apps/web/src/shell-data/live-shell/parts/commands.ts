import { useMemo, useState } from "react";

import { Effect, Fiber } from "effect";

import { useCommand, useHost } from "../../../host";
import type { Fork } from "../../control";
import type { StartedState } from "../source";

type Runtime = ReturnType<typeof useHost>["runtime"];

/** A fork that runs each never-failing program in `runtime`, one fiber each, so no read drops another's answer; its stop interrupts that fiber. */
export const forkIn =
  (runtime: Pick<Runtime, "runFork">): Fork =>
  (program, onDone) => {
    const fiber = runtime.runFork(
      program.pipe(
        Effect.flatMap((value) =>
          Effect.sync(() => {
            onDone(value);
          }),
        ),
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  };

/** The page's command, and a fork in the page's runtime (`forkIn`). */
export const useCommands = () => {
  const command = useCommand<unknown>();
  const host = useHost();
  const { runtime } = host;
  const fork = useMemo(() => forkIn(runtime), [runtime]);
  return { command, fork, host };
};

/** The last background start over its state: `clear` forgets it, and `set` keeps the next one. */
export const startedOf = (
  value: StartedState["value"],
  setValue: (next: StartedState["value"]) => void,
): StartedState => ({
  clear: () => {
    setValue(undefined);
  },
  set: setValue,
  ...(value === undefined ? {} : { value }),
});

/** The last Session a background start opened, kept for the page's "Started … · Open". */
export const useStarted = (): StartedState => {
  const [value, setValue] = useState<StartedState["value"]>();
  return startedOf(value, setValue);
};
