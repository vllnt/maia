import { Stream } from "effect";

/** Stream owns listener cleanup and bounds each pending event buffer. */
export const interactionActivity = Stream.suspend(() => {
  if (typeof document === "undefined" || typeof window === "undefined")
    return Stream.succeed({ visible: false });
  return Stream.mergeAll(
    [
      Stream.succeed<unknown>(true),
      Stream.fromEventListener(document, "visibilitychange", { bufferSize: 1 }),
      Stream.fromEventListener(window, "focus", { bufferSize: 1 }),
    ],
    { bufferSize: 1, concurrency: 3 },
  ).pipe(
    Stream.debounce("100 millis"),
    Stream.map(() => ({ visible: document.visibilityState !== "hidden" })),
  );
});
