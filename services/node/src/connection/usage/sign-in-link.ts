import { Duration } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const LINK_HOSTS = new Set([
  "claude.ai",
  "claude.com",
  "console.anthropic.com",
  "platform.claude.com",
]);
/** Under the SDK's 15 s start deadline: the CLI prints its link at once. */
export const LINK_DEADLINE = Duration.seconds(12);
/** The code exchange and the status read stay within 20 s, under the browser's 30 s. */
export const EXIT_DEADLINE = Duration.seconds(15);
export const STATUS_DEADLINE = Duration.seconds(5);
const MAX_LINK_LENGTH = 2048;
export const MAX_STATUS_LENGTH = 64 * 1024;

const vendorUrl = (candidate: string): undefined | URL => {
  if (candidate.length > MAX_LINK_LENGTH || !URL.canParse(candidate)) return;
  const url = new URL(candidate);
  return url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    LINK_HOSTS.has(url.hostname)
    ? url
    : undefined;
};

/**
 * The manual-code sign-in link in one line the CLI printed: the OAuth
 * endpoint with `code=true` on a Claude or Anthropic `https://` host, whose
 * callback page is on such a host too, never on localhost.
 */
export const claudeSignInLink = (line: string): string | undefined =>
  [...line.matchAll(/https:\/\/\S+/gu)]
    .map(([candidate]) => vendorUrl(candidate))
    .find(
      (url) =>
        url !== undefined &&
        url.pathname.endsWith("/oauth/authorize") &&
        url.searchParams.get("code") === "true" &&
        vendorUrl(url.searchParams.get("redirect_uri") ?? "") !== undefined,
    )?.href;

export const noLink = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "Claude Code did not print a sign-in link. Start sign-in again.",
  );
export const nothingWaiting = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "No Claude Code sign-in is waiting for this code. Start sign-in again.",
  );
export const notFinished = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Claude Code could not finish sign-in. Start sign-in again.",
  );
export const unconfirmed = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "Claude Code finished, but the Node could not confirm the sign-in. Check the account before you use it.",
  );
export const replaced = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This sign-in was replaced by a newer sign-in. Use the newest link.",
  );
export const ended = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This Claude Code sign-in ended. Start sign-in again.",
  );
/** The CLI prompts again for a code without its `#state` part and never exits. */
export const partialCode = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "That is not the whole code: copy all of it, including the # in the middle. The sign-in still waits for it.",
  );
export const noPipes = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "The Claude Code sign-in process has no input to take the code.",
  );
