/**
 * Plain, deterministic text for the Settings page: instants in UTC and spans in
 * one unit, so a page renders the same on the server and in the browser.
 */

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const pad = (value: number): string => String(value).padStart(2, "0");

const utcText = (instant: string, withSeconds: boolean): string => {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return "Unknown time";
  const month = MONTHS[at.getUTCMonth()] ?? "";
  const seconds = withSeconds ? `:${pad(at.getUTCSeconds())}` : "";
  return `${String(at.getUTCDate())} ${month} ${String(at.getUTCFullYear())}, ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}${seconds} UTC`;
};

/** `25 Nov 2026, 21:34 UTC`; text for an instant the page cannot read. */
export const formatInstant = (instant: string): string =>
  utcText(instant, false);

/** `25 Nov 2026, 21:34:05 UTC`; exact UTC instant with seconds for confirmation expiry. */
export const formatExactInstant = (instant: string): string =>
  utcText(instant, true);

/** A span in its largest whole unit: `45m`, `3h`, `2d`; `now` under a minute. */
export const spanText = (milliseconds: number): string => {
  const span = Math.abs(milliseconds);
  if (span < MINUTE) return "now";
  if (span < HOUR) return `${String(Math.floor(span / MINUTE))}m`;
  if (span < DAY) return `${String(Math.floor(span / HOUR))}h`;
  return `${String(Math.floor(span / DAY))}d`;
};

/** `in 3h`, `3h ago` or `now`, from an instant and the clock; none for an unreadable instant. */
export const relativeText = (
  instant: string,
  now: number,
): string | undefined => {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return undefined;
  const span = spanText(at - now);
  if (span === "now") return span;
  return at > now ? `in ${span}` : `${span} ago`;
};

/** The Node's percentage to a tenth, the way it reports it: `42%`, `12.3%`. */
export const percentText = (percent: number): string =>
  `${String(Math.round(percent * 10) / 10)}%`;

/** A count with its noun: `1 Agent`, `4 Agents`, `0 Agents`. */
export const countText = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** The first characters of a long identifier, for a row that names it: `client_3b7e91…`. */
export const shortId = (id: string, keep = 13): string =>
  id.length <= keep ? id : `${id.slice(0, keep)}…`;

/** The first `<prefix>-<n>` no account holds, as `maia login` names one: `codex-2`, `gateway-1`. */
export const nextFreeName = (
  prefix: string,
  taken: ReadonlySet<string>,
): string => {
  const candidate = (index: number): string => {
    const name = `${prefix}-${String(index)}`;
    return taken.has(name) ? candidate(index + 1) : name;
  };
  return candidate(1);
};
