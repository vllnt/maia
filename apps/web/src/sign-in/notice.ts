import type { SignInState } from "@maiaos/sdk/browser/effect";

/** The sign-in states that show the notice: every one but a signed-in page. */
export type Unsigned = Exclude<SignInState, "signed-in">;

/** What the notice of a page without a session says. */
export type NoticeText = {
  readonly heading: string;
  readonly reason: string;
  /** True when the Node refused a link: the reason is an alert beside the field. */
  readonly refused: boolean;
  /** False while the page signs in: it takes no second link then. */
  readonly takesLink: boolean;
};

const REFUSED: NoticeText = {
  heading: "Sign in again",
  reason:
    "The Node did not accept this sign-in link. A link works once, and only for a short time.",
  refused: true,
  takesLink: true,
};

const SIGNED_OUT: NoticeText = {
  heading: "Sign in again",
  reason: "This page has no session with the Node, or its session ended.",
  refused: false,
  takesLink: true,
};

const STARTING: NoticeText = {
  heading: "Signing in",
  reason: "Signing in to this Node…",
  refused: false,
  takesLink: false,
};

/** The words of the notice for a page that has no session. */
export const noticeText = (state: Unsigned): NoticeText => {
  if (state === "refused") return REFUSED;
  return state === "starting" ? STARTING : SIGNED_OUT;
};
