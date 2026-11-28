/** Which live state the text animation shows. */
export type AsciiMotion = "load" | "run" | "wait";

export type AsciiSpinnerProps = {
  readonly className?: string;
  /** Read by screen readers instead of the frames, such as "Running". */
  readonly label: string;
  readonly motion?: AsciiMotion;
};

/** A terminal-style text animation for a live state; the frames live in `theme.css`. */
export const AsciiSpinner = ({
  className,
  label,
  motion = "run",
}: AsciiSpinnerProps) => (
  <span
    aria-label={label}
    className={`ascii ascii-${motion}${className === undefined ? "" : ` ${className}`}`}
    role="img"
  />
);
