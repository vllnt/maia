/** Waits `ms` milliseconds. */
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Runs `step` again and again while `more` holds: a loop that waits on each step. */
export const whilst = async (
  more: () => boolean,
  step: () => Promise<void>,
): Promise<void> => {
  if (!more()) return;
  await step();
  await whilst(more, step);
};

/** Runs `step(0)`, `step(1)` and so on up to `count - 1`, each after the one before it ends. */
export const times = (
  count: number,
  step: (round: number) => Promise<void>,
): Promise<void> => {
  const rounds = Array.from({ length: count }, (_, round) => round);
  return rounds.reduce(
    (previous, round) => previous.then(() => step(round)),
    Promise.resolve(),
  );
};

/** A door a test holds shut: work that awaits `opened` waits until the test calls `open`. */
export type Gate = {
  readonly open: () => void;
  readonly opened: Promise<boolean>;
};

export const makeGate = (): Gate => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  return {
    open: () => {
      resolve(true);
    },
    opened: promise,
  };
};
