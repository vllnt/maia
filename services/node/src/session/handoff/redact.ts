import { Buffer } from "node:buffer";

export const SWITCH_PROMPT_CAP_BYTES = 48 * 1024;
const CLIP = "\n… [truncated to fit prompt budget]";
const PEM = /-----BEGIN ([A-Z0-9 ]{0,40}PRIVATE KEY)-----/gu;
const PREFIXED =
  /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[abposr]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{12,}|[rs]k_live_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,})\b/gu;
const BEARER =
  /\b(bearer)([ \t]+)(?:"[^"\r\n]+"?|'[^'\r\n]+'?|[^\s"',;}\]]{4,})/giu;
const ASSIGN =
  /((?:["'])?[A-Za-z0-9_.-]{0,32}(?:api[_-]?key|private[_-]?key|secret(?:[_-]?key)?|password|passwd|token|bearer)(?:["'])?[ \t]*[:=][ \t]*)("(?:[^"\\\r\n]|\\.)+"?|'(?:[^'\\\r\n]|\\.)+'?|[^\r\n,;}\]]+)/giu;
const ENV_LINE = /^([ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]{2,}=)([^\r\n]+)$/gmu;
const CTRL = /[^\t\n\r\u0020-\u007E\u00A0-\uFFFF]/gu;

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const redactPem = (s: string) => {
  const { out, pos } = [...s.matchAll(PEM)].reduce(
    (a, m) => {
      if (m.index < a.pos) return a;
      const close = `-----END ${m[1] ?? ""}-----`;
      const end = s.indexOf(close, m.index + m[0].length);
      return {
        out: `${a.out}${s.slice(a.pos, m.index)}[REDACTED]`,
        pos: end === -1 ? s.length : end + close.length,
      };
    },
    { out: "", pos: 0 },
  );
  return out + s.slice(pos);
};

export const redactMemorySecrets = (text: string): string =>
  redactPem(text)
    .replaceAll(ASSIGN, (_, p: string, v: string) => {
      const q = /^['"]/u.exec(v)?.[0] ?? "";
      return `${p}${q}[REDACTED]${q}`;
    })
    .replaceAll(BEARER, "$1$2[REDACTED]")
    .replaceAll(PREFIXED, "[REDACTED]");

export const neutralizeMaiaTags = (text: string): string =>
  text.replaceAll(/<(\/?)maia-/giu, "&lt;$1maia-");

export const sanitizeSwitchText = (text: string): string =>
  neutralizeMaiaTags(
    redactMemorySecrets(text)
      .replaceAll(ENV_LINE, "$1[REDACTED]")
      .replaceAll(CTRL, ""),
  );

export const clipUtf8 = (text: string, max: number): string => {
  if (max <= 0) return "";
  const raw = Buffer.from(text, "utf8");
  if (raw.length <= max) return text;
  const cut = [0, 1, 2, 3].find((k) => ((raw[max - k] ?? 0) & 192) !== 128);
  return raw.subarray(0, Math.max(0, max - (cut ?? 0))).toString("utf8");
};

const fitBlock = (block: string, room: number): string => {
  if (bytes(block) <= room) return block;
  const tag = /^<(maia-[a-z-]+)\b/u.exec(block)?.[1];
  const close = tag ? `\n</${tag}>` : "";
  const inner = room - bytes(CLIP) - bytes(close);
  return inner <= 0 ? "" : `${clipUtf8(block, inner)}${CLIP}${close}`;
};

export type FittedPrompt = {
  readonly deliveredIndexes: readonly number[];
  readonly message: string;
};

const foldFit = (
  blocks: readonly string[],
  rem: number,
): {
  readonly deliveredIndexes: readonly number[];
  readonly kept: readonly string[];
} =>
  blocks.reduceRight(
    (s, block, index) => {
      const fit = fitBlock(block, s.rem - 2);
      if (!fit) return s;
      return {
        deliveredIndexes:
          fit === block ? [index, ...s.deliveredIndexes] : s.deliveredIndexes,
        kept: [fit, ...s.kept],
        rem: s.rem - bytes(fit) - 2,
      };
    },
    {
      deliveredIndexes: [] as readonly number[],
      kept: [] as readonly string[],
      rem,
    },
  );

/** Fits context blocks ahead of `text` within `maxPromptBytes`; reports intact block indices. */
export const fitComposedPromptWithDelivery = (
  blocks: readonly string[],
  text: string,
  maxPromptBytes: number,
): FittedPrompt | undefined => {
  const tb = bytes(text);
  if (tb > maxPromptBytes) return undefined;
  const full = [...blocks, text].join("\n\n");
  if (bytes(full) <= maxPromptBytes)
    return { deliveredIndexes: blocks.map((_, index) => index), message: full };
  const { deliveredIndexes, kept } = foldFit(blocks, maxPromptBytes - tb);
  return { deliveredIndexes, message: [...kept, text].join("\n\n") };
};

/** Fits context blocks ahead of `text` within `maxPromptBytes`; never truncates `text`. */
export const fitComposedPrompt = (
  blocks: readonly string[],
  text: string,
  maxPromptBytes: number,
): string | undefined =>
  fitComposedPromptWithDelivery(blocks, text, maxPromptBytes)?.message;
