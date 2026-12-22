import { cn } from "@vllnt/ui";

import { MaiaMark } from "../../maia-mark";

import { TEXT_PRIMARY } from "./styles";

/**
 * A dev build's `branch@0123456`: a long branch truncates, the commit after
 * `@` always shows (a branch name holds no `@`).
 */
const Checkout = ({ label }: { readonly label: string }) => {
  const at = label.lastIndexOf("@");
  return (
    <span
      className="ml-1.5 flex min-w-0 font-mono text-[length:var(--shell-fs-meta)] font-normal text-[oklch(var(--shell-text-secondary))] max-md:sr-only"
      data-testid="dev-checkout"
      title={label}
    >
      {at === -1 ? null : (
        <span className="max-w-40 truncate">{label.slice(0, at)}</span>
      )}
      <span className="shrink-0">{at === -1 ? label : label.slice(at)}</span>
    </span>
  );
};

/**
 * The Maia mark at the left of the bar, with the channel badge (`Nightly`,
 * `Dev`) and a dev build's checkout after it. It names the app and opens
 * nothing: the launcher (Mod+K) runs every command, and a shell's own menu
 * bar lists them.
 */
export const Brand = ({
  badge,
  checkout,
}: {
  /** The channel badge beside `Maia`; none on Stable. */
  readonly badge?: string;
  /** The checkout of a dev build (`branch@0123456`), after the badge. */
  readonly checkout?: string;
}) => (
  <span
    className={cn(
      "flex h-6 min-w-0 shrink-0 items-center px-1 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-semibold)]",
      TEXT_PRIMARY,
    )}
  >
    <MaiaMark className="shrink-0 md:mr-1.5" size={16} />
    <span className="max-md:sr-only">Maia</span>
    {badge === undefined ? null : (
      <span
        className="ml-1.5 rounded-sm border border-[oklch(var(--shell-divider))] px-1 text-[length:var(--shell-fs-meta)] font-normal uppercase tracking-wide max-md:sr-only"
        data-testid="channel-badge"
      >
        {badge}
      </span>
    )}
    {checkout === undefined ? null : <Checkout label={checkout} />}
  </span>
);
