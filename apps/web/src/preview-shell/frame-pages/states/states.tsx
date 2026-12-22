import type { MaiaFeatureOperationMethod } from "@maiaos/protocol/feature-registry";
import type { ReactNode } from "react";

import { ShellLink as Link } from "../../navigation";

/*
 * The route states every segment shares, one pattern each: the bodies of
 * `not-found.tsx` and `error.tsx`, the page a signed-out window shows, and
 * the page of a screen this Node does not serve. They fill the centre; the
 * frame around them stays. The loading shapes live in `skeletons.tsx`.
 */

const PANEL =
  "m-auto flex max-w-sm flex-col items-center gap-y-3 px-6 text-center";
const TITLE =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const LINE =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";
const ACTION =
  "rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-3 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

/** An id the data does not know: a quiet line and the way home. */
export const NotFoundPanel = ({ homeHref }: { readonly homeHref: string }) => (
  <div className="flex h-full bg-[oklch(var(--shell-canvas))]">
    <div className={PANEL}>
      <h1 className={TITLE}>Nothing here</h1>
      <p className={LINE}>This page does not exist, or it moved.</p>
      <Link className={ACTION} href={homeHref}>
        Back to Home
      </Link>
    </div>
  </div>
);

/** A read that failed: what happened, why when the Node said, and a retry. */
export const ErrorPanel = ({
  children,
  line = "Try again; the rest of the window keeps working.",
  onRetry,
}: {
  /** A way out besides Try again, such as picking another machine. */
  readonly children?: ReactNode;
  readonly line?: string;
  readonly onRetry: () => void;
}) => (
  <div className="flex h-full bg-[oklch(var(--shell-canvas))]" role="alert">
    <div className={PANEL}>
      <h1 className={TITLE}>This page could not load</h1>
      <p className={LINE}>{line}</p>
      <button className={ACTION} onClick={onRetry} type="button">
        Try again
      </button>
      {children}
    </div>
  </div>
);

/** Where a signed-out window goes to sign in to its Node. */
export const SIGN_IN_PATH = "/preview/sign-in";

/** No Node signed the window in: the way to sign in, and no data. */
export const SignInPrompt = () => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="sign-in-prompt"
  >
    <div className={PANEL}>
      <h1 className={TITLE}>Sign in to your Maia Node</h1>
      <p className={LINE}>
        This window shows only what your Node serves: sign in to see its
        Workspaces, Projects and Sessions.
      </p>
      <Link className={ACTION} href={SIGN_IN_PATH}>
        Sign in
      </Link>
    </div>
  </div>
);

/**
 * A screen this Node cannot serve yet: the page stays, says so, and names
 * in plain words the operation the Node would need. `ops` and `proposed`
 * are not shown; `pnpm surface:map` reads them so the surface-parity test
 * can see which operations the screen stands in for.
 */
export const NotOffered = ({
  missing,
}: {
  /** What the Node would need to offer, such as "a list of the Workspace's members". */
  readonly missing: string;
  /** Registry operations this screen would call; empty when it waits on a read the Node did not give. */
  readonly ops: readonly MaiaFeatureOperationMethod[];
  /** Operations the screen needs that the registry does not have yet, such as "audit.export". */
  readonly proposed?: readonly string[];
}) => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="not-offered"
  >
    <div className={PANEL}>
      <p className={LINE}>This Node does not offer this yet.</p>
      <p className={LINE}>It needs {missing}.</p>
    </div>
  </div>
);
