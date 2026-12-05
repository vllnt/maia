/**
 * TEST INFRASTRUCTURE. What the list benchmark (`lists.bench.ts`) measures in
 * one open page: when the list's target row first appears, the long tasks,
 * every Node operation the page sends (its method, timing and bytes), the
 * renderer's script, layout and style time, the heap, the DOM, and the
 * frames of a fast scroll through the list.
 */
import type { CDPSession, Page, Request } from "@playwright/test";

/** What the in-page probe waits for: an element `selector` finds, among the last five, whose text holds `text`. */
export type Probe = { readonly selector: string; readonly text: string };

/** One Node operation the page sent: epoch ms, or ms from a navigation once `since` places it. */
export type Operation = {
  readonly bytes: number;
  readonly end: number;
  readonly method: string;
  readonly start: number;
  readonly status: number;
};

/** A long task: its start and duration, in ms from navigation start. */
export type LongTask = readonly [number, number];

/** Where the probe keeps its stamp and the long tasks, on the page's window. */
const SEEN = "benchSeen";
const LONG_TASKS = "benchLongTasks";

/**
 * Installed before the page's own scripts: keeps every long task and stamps
 * the time the target first appears. It reads the last five matches alone,
 * so a long list costs it little.
 */
const installProbe = ({ selector, text }: Probe) => {
  const tasks: [number, number][] = [];
  Reflect.set(window, "benchLongTasks", tasks);
  new PerformanceObserver((list) => {
    list.getEntries().forEach(({ duration, startTime }) => {
      tasks.push([startTime, duration]);
    });
  }).observe({ buffered: true, type: "longtask" });
  const found = () =>
    [...document.querySelectorAll(selector)]
      .slice(-5)
      .some((element) => (element.textContent ?? "").includes(text));
  const observer = new MutationObserver(() => {
    if (!found()) return;
    Reflect.set(window, "benchSeen", performance.now());
    observer.disconnect();
  });
  observer.observe(document, {
    characterData: true,
    childList: true,
    subtree: true,
  });
};

/** Starts the probe for every later navigation of the page. */
export const probeOn = async (page: Page, probe: Probe) => {
  await page.addInitScript(installProbe, probe);
};

/** Whether the probe has seen its target. */
export const seenOn = (page: Page) =>
  page.evaluate((name) => typeof Reflect.get(window, name) === "number", SEEN);

const OPERATIONS = "/panel/api/operations";

const methodOf = (body: null | string) =>
  /"method":"(?<method>[^"]+)"/u.exec(body ?? "")?.groups?.method ?? "unknown";

/** A request's answer: its status and body size, or nothing when the page closed first. */
const answerOf = async (request: Request) => {
  try {
    const response = await request.response();
    const body = await response?.body();
    return { bytes: body?.byteLength ?? 0, status: response?.status() ?? 0 };
  } catch {
    return { bytes: 0, status: 0 };
  }
};

/** Every Node operation the page sends from now on, read back with `since`. */
export const recordOperations = (page: Page) => {
  const operations: Operation[] = [];
  const pending: Promise<void>[] = [];
  page.on("requestfinished", (request) => {
    if (!request.url().endsWith(OPERATIONS)) return;
    const { requestStart, responseEnd, startTime } = request.timing();
    const read = async () => {
      operations.push({
        ...(await answerOf(request)),
        end: startTime + responseEnd,
        method: methodOf(request.postData()),
        start: startTime + requestStart,
      });
    };
    pending.push(read());
  });
  return { operations, pending };
};

/** The operations recorded that started after `origin` (epoch ms), in ms from it. */
export const since = async (
  { operations, pending }: ReturnType<typeof recordOperations>,
  origin: number,
): Promise<readonly Operation[]> => {
  await Promise.all(pending);
  return operations
    .map((operation) => ({
      ...operation,
      end: operation.end - origin,
      start: operation.start - origin,
    }))
    .filter(({ start }) => start >= 0);
};

/** The renderer's counters: durations in seconds, sizes in bytes or counts. */
export const metricsOf = async (cdp: CDPSession) => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
};

/** The page's DOM: every element, the rows `row` finds, and those inside the viewport. */
export const domOf = (page: Page, row: string) =>
  page.evaluate((selector) => {
    const rows = [...document.querySelectorAll(selector)];
    return {
      elements: document.querySelectorAll("*").length,
      rows: rows.length,
      visibleRows: rows.filter((element) => {
        const box = element.getBoundingClientRect();
        return box.height > 0 && box.bottom > 0 && box.top < innerHeight;
      }).length,
    };
  }, row);

/** The probe's stamp, the long tasks so far, the page's clock and its time origin. */
export const stampsOf = (page: Page) =>
  page.evaluate(
    ([seen, longTasks]) => {
      const stamp: unknown = Reflect.get(window, seen);
      const tasks: unknown = Reflect.get(window, longTasks);
      return {
        longTasks: (Array.isArray(tasks) ? tasks : []).map(
          (task: unknown): LongTask =>
            Array.isArray(task) ? [Number(task[0]), Number(task[1])] : [0, 0],
        ),
        now: performance.now(),
        seen: typeof stamp === "number" ? stamp : undefined,
        timeOrigin: performance.timeOrigin,
      };
    },
    [SEEN, LONG_TASKS] as const,
  );

/** How long the main thread must stay free of long tasks for the page to count as interactive. */
const QUIET_MS = 1000;

/**
 * When the page became interactive: the end of the last long task before
 * the first `QUIET_MS` with none, at or after `from`. Absent while no such
 * window has passed by `now`.
 */
export const interactiveAt = (
  longTasks: readonly LongTask[],
  from: number,
  now: number,
): number | undefined => {
  const settled = longTasks
    .map(([start, duration]) => [start, start + duration] as const)
    .filter(([, end]) => end >= from)
    .toSorted(([a], [b]) => a - b)
    .reduce(
      (state, [start, end]) =>
        state.found || start - state.at >= QUIET_MS
          ? { at: state.at, found: true }
          : { at: Math.max(state.at, end), found: false },
      { at: from, found: false },
    );
  return settled.found || now - settled.at >= QUIET_MS ? settled.at : undefined;
};

/** One scroll: the list that holds `row`, which way, and how long it takes from end to end. */
export type Scroll = {
  readonly direction: "down" | "up";
  readonly durationMs: number;
  readonly row: string;
};

/**
 * In the page: scrolls the nearest scroller around the first `row` from one
 * end to the other in `duration`, one step a frame, and gives the frames'
 * times. A reversed column (the chat) runs from 0 at its newest end to minus
 * its range.
 */
const scrollInPage = async ({ direction, durationMs, row }: Scroll) => {
  const chain = (element: Element | null): Element[] =>
    element === null ? [] : [element, ...chain(element.parentElement)];
  const target =
    chain(document.querySelector(row)).find(
      (element) =>
        element.scrollHeight > element.clientHeight + 1 &&
        /auto|scroll/u.test(getComputedStyle(element).overflowY),
    ) ?? document.scrollingElement;
  const range = target === null ? 0 : target.scrollHeight - target.clientHeight;
  if (target === null || range <= 0) return { frames: [], range };
  const reversed = getComputedStyle(target).flexDirection === "column-reverse";
  const [top, bottom] = reversed ? [-range, 0] : [0, range];
  const [from, to] = direction === "up" ? [bottom, top] : [top, bottom];
  const frames: number[] = [];
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      frames.push(now);
      const progress = Math.min(1, (now - (frames[0] ?? now)) / durationMs);
      target.scrollTop = from + (to - from) * progress;
      if (progress < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  return { frames, range };
};

/** Scrolls the list from one end to the other and gives its frames' times and its range. */
export const scrollFrames = (page: Page, scroll: Scroll) =>
  page.evaluate(scrollInPage, scroll);

/** A frame longer than one and a half 60 Hz frames: one the eye sees drop. */
const DROPPED_MS = 25;

/** Frames per second over a scroll, and its dropped and longest frames. */
export const frameRate = (frames: readonly number[]) => {
  const deltas = frames
    .slice(1)
    .map((time, index) => time - (frames[index] ?? time));
  const first = frames[0];
  const last = frames.at(-1);
  if (first === undefined || last === undefined || last === first) return;
  return {
    dropped: deltas.filter((delta) => delta > DROPPED_MS).length,
    fps: ((frames.length - 1) * 1000) / (last - first),
    longestMs: Math.max(...deltas),
  };
};

/** The value at quantile `q` (nearest rank) of `values`; 0 for none. */
export const quantile = (values: readonly number[], q: number): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0
  );
};

/** The middle value of `values`. */
export const median = (values: readonly number[]) => quantile(values, 0.5);
