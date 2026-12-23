const MAX_REASON_LENGTH = 512;

/**
 * Why a probed file failed, as the closed IDs the probe prints. Maia words
 * each locally; `{path}` is the offending path when it validates. Nothing
 * else the probe prints reaches a reason.
 */
const FAILURES = {
  notAbsolute: "not an absolute path",
  notExecutable: "{path} is not an executable file",
  notFound: "not found",
  notProbed: "not probed",
  tooManyLinks: "more than 8 symbolic links",
  unplain: "{path} has characters a unit cannot hold",
  unreadableLink: "{path} is an unreadable link",
  unrecognized: "the probe reported a failure Maia does not recognize",
  unresolvableLink: "{path} is missing, not a directory or cannot be resolved",
  unsafeDirectory:
    "{path} is writable by a shared group or others, or changed during the check",
  unsafeFile: "{path} is writable by others or owned by another user",
} as const;

export type FailureId = keyof typeof FAILURES;

type Failure = { readonly at?: string; readonly id: FailureId };

export const failureText = ({ at, id }: Failure): string =>
  FAILURES[id].replace("{path}", () => at ?? "A path it needs");

export const failureIdOf = (text: string): FailureId =>
  Object.keys(FAILURES).find((id): id is FailureId => id === text) ??
  "unrecognized";

export type Refused = {
  readonly cause: Failure;
  readonly ok: false;
  readonly path?: string;
};

export type Checked<TValue> = Refused | ({ readonly ok: true } & TValue);

export const reason = (text: string): string =>
  text.length > MAX_REASON_LENGTH
    ? `${text.slice(0, MAX_REASON_LENGTH - 1)}…`
    : text;
