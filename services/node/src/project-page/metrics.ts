import type { ProjectPage, ProjectPageMetricState } from "@maiaos/protocol";

const DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/u;
const UNIT_MILLIS = [86_400_000, 3_600_000, 60_000, 1000] as const;

/** An ISO 8601 duration of days, hours, minutes and seconds, as a metric's `freshness` names it, in milliseconds. */
export const durationMillis = (duration: string): number => {
  const parts = DURATION.exec(duration)?.slice(1) ?? [];
  return UNIT_MILLIS.reduce(
    (total, millis, index) => total + Number(parts[index] ?? 0) * millis,
    0,
  );
};

/**
 * Each metric that declares `freshness`, by block id: stale when it has no
 * value yet, or when `now` is past its `measuredAt` plus its freshness.
 */
export const metricStates = (
  page: ProjectPage,
  now: string,
): Readonly<Record<string, ProjectPageMetricState>> =>
  Object.fromEntries(
    page.blocks.flatMap((block) =>
      block.type === "metric" && block.body.freshness !== undefined
        ? [
            [
              block.id,
              {
                stale:
                  block.body.measuredAt === undefined ||
                  Date.parse(now) >
                    Date.parse(block.body.measuredAt) +
                      durationMillis(block.body.freshness),
              },
            ],
          ]
        : [],
    ),
  );
