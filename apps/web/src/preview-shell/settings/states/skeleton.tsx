import { AsciiSpinner } from "../../ascii";

const BAR = "rounded-md border border-[oklch(var(--shell-divider))]";

const range = (length: number): readonly number[] =>
  Array.from({ length }, (_unused, index) => index);

/**
 * The one loading state: one line of text motion, then still outlines at the
 * height of the final rows, so nothing moves when the data arrives. It stays
 * hidden for 150 ms, so a quick answer never flashes it.
 */
export const LoadingState = ({
  blocks = 3,
  label,
  rows = 3,
}: {
  readonly blocks?: number;
  readonly label: string;
  readonly rows?: number;
}) => (
  <div
    aria-busy="true"
    className="animate-in fade-in-0 duration-200 delay-150 fill-mode-backwards motion-reduce:animate-none"
    role="status"
  >
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">
      <p className="flex items-center gap-x-2 font-mono text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        <AsciiSpinner label={label} motion="load" />
        {label}
      </p>
      <div className={`mt-4 h-5 w-40 ${BAR}`} />
      <div className={`mt-2 h-3 w-72 max-w-full ${BAR}`} />
      <div className="mt-6 space-y-6">
        {range(blocks).map((block) => (
          <div className="space-y-2" key={block}>
            <div className={`h-3 w-24 ${BAR}`} />
            <div className="divide-y divide-[oklch(var(--shell-divider))] overflow-hidden rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))]">
              {range(rows).map((row) => (
                <div className="flex h-14 items-center px-4" key={row}>
                  <div className={`h-3 w-48 max-w-full ${BAR}`} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  </div>
);
