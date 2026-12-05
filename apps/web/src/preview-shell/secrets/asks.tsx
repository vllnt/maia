"use client";

import { SecretAnswer } from "./answer";

const BAR =
  "shrink-0 border-b border-[oklch(var(--shell-divider))] px-3 py-1.5 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] md:px-[var(--shell-header-pad-x)]";

/**
 * The secrets a Session asked for that no one set yet, under its header:
 * each opens to the same answer the Inbox offers. Nothing renders when it
 * asked for none.
 */
export const SecretAsks = ({
  names,
}: {
  readonly names?: readonly string[];
}) =>
  names === undefined || names.length === 0 ? null : (
    <section aria-label="Secrets this Session asks for" className={BAR}>
      {names.map((name) => (
        <details key={name}>
          <summary className="cursor-pointer select-none text-[oklch(var(--shell-text-primary))]">
            Asks for the secret <span className="font-mono">{name}</span>
          </summary>
          <div className="max-w-md pb-1.5 pt-2">
            <SecretAnswer name={name} />
          </div>
        </details>
      ))}
    </section>
  );
