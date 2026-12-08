import { MAX_PR_CHECK_LOG_TAIL_BYTES } from "@maiaos/protocol";

import {
  sanitizeStreamText,
  utf8ByteLength,
  utf8Suffix,
} from "../../session/stream/index.js";

/**
 * The credential formats the pre-commit guard refuses
 * (`scripts/hooks/staged-guard.mjs`), each matched anywhere in a log; a
 * parity test keeps both lists alike. GitHub's own `***` mask passes
 * unchanged.
 */
export const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})\b/gu,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/gu,
  /\bsk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{40,}/gu,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}/gu,
  /\bnpm_[A-Za-z0-9]{36}\b/gu,
  /\b[rs]k_live_[A-Za-z0-9]{20,}/gu,
  /\bAIza[0-9A-Za-z_-]{35}\b/gu,
];

/** The mask a matched credential becomes, as GitHub masks its own secrets. */
export const CREDENTIAL_MASK = "***";

/** Each known credential format in the text, masked. */
export const maskCredentials = (text: string): string =>
  CREDENTIAL_PATTERNS.reduce(
    (masked, pattern) => masked.replaceAll(pattern, CREDENTIAL_MASK),
    text,
  );

/**
 * What a log's raw end becomes before it leaves the Node: control
 * characters and terminal sequences stripped first, so no escape splits a
 * credential, then each known credential masked, then the last 16 KiB.
 * `cut` reports whether the tail dropped text.
 */
export const cleanLogTail = (
  raw: string,
): { readonly cut: boolean; readonly text: string } => {
  const masked = maskCredentials(sanitizeStreamText(raw));
  const text = utf8Suffix(masked, MAX_PR_CHECK_LOG_TAIL_BYTES);
  return { cut: utf8ByteLength(text) < utf8ByteLength(masked), text };
};
