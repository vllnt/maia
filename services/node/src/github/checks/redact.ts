import { MAX_PR_CHECK_LOG_TAIL_BYTES } from "@maiaos/protocol";

import {
  sanitizeStreamText,
  utf8ByteLength,
  utf8Suffix,
} from "../../session/stream/index.js";

/**
 * The credential formats the pre-commit guard refuses
 * (`scripts/hooks/staged-files/staged-guard.mjs`), each matched anywhere in a log; a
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

/**
 * The shapes a CI log prints a credential in, beyond the guard's formats, in
 * the order they apply: a whole private key block (from the start of the
 * text, or to its end, when the kept tail cut the block open), an `Authorization` value, a bearer token, a JWT,
 * a URL's user information, a cloud access key ID, a value assigned to a
 * secret-named key, a signed URL's signature or token parameter, and other
 * well-known token prefixes. Each masks the value alone, so the words around
 * it stay readable.
 */
export const LOG_CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /^(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gu,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gu,
  /(?<=\b(?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|digest|token)\s+)?[^\s"',;]+/giu,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?=@)/giu,
  /\b(?:A3T[A-Z0-9]|ABIA|ACCA|AGPA|AIDA|AIPA|AKIA|ANPA|ANVA|AROA|APKA|ASIA)[A-Z0-9]{16}\b/gu,
  /(?<=\b[A-Za-z0-9_.-]*(?:secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key|token)["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/giu,
  /(?<=[?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|sig|signature|token|access_token)=)[^&\s"'#]+/giu,
  /\b(?:glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z]{30,}|[rs]k_test_[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9_-]{20,}|pypi-AgEI[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|xapp-[A-Za-z0-9-]{20,}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})/gu,
];

/** The mask a matched credential becomes, as GitHub masks its own secrets. */
export const CREDENTIAL_MASK = "***";

/** Each known credential shape in the text, masked: the log's shapes first, then the guard's formats. */
export const maskCredentials = (text: string): string =>
  [...LOG_CREDENTIAL_PATTERNS, ...CREDENTIAL_PATTERNS].reduce(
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
