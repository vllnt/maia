import {
  WEBHOOK_SECRET_ENV_PREFIX,
  type WebhookChange,
  type WebhooksDeliveriesParameters,
  type WebhooksListParameters,
  webhookSpecSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../command-line/two-phase/index.js";
import { commandIdentifier } from "../local-node/index.js";

const targetOptions = ["--command-id", "--expected-revision"];

/** The options each action takes; `--event`, `--label` repeat and join with a comma. */
export const WEBHOOK_OPTIONS = {
  add: {
    allowed: new Set([
      "--command-id",
      "--event",
      "--label",
      "--node-id",
      "--project",
      "--secret-env",
      "--url",
    ]),
    allowedFlags: new Set([...TWO_PHASE_FLAGS, "--allow-private"]),
    repeatable: new Set(["--event", "--label"]),
  },
  deliveries: {
    allowed: new Set(["--after", "--limit", "--webhook"]),
    allowedFlags: new Set(["--failed"]),
    repeatable: new Set(),
  },
  list: {
    allowed: new Set(["--after", "--limit"]),
    allowedFlags: new Set(),
    repeatable: new Set(),
  },
  redeliver: {
    allowed: new Set(targetOptions),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set(),
  },
  remove: {
    allowed: new Set(targetOptions),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set(),
  },
  test: {
    allowed: new Set(targetOptions),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set(),
  },
} satisfies Record<string, OptionSpec>;

const required = (options: ReadonlyMap<string, string>, name: string) => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const INVALID_SPEC = `The webhook is invalid: check '--url' (http or https, no credentials), '--secret-env' (${WEBHOOK_SECRET_ENV_PREFIX} then 1 to 43 of A-Z, 0-9 and _), '--event' (a hook event) and '--label' (key=value, no comma).`;

const labelFilter = (label: string) => {
  const [key, ...rest] = label.split("=");
  if (key === undefined || key === "" || rest.length === 0)
    throw new CliArgumentError("Option '--label' takes key=value.");
  return { key: `label.${key}`, value: rest.join("=") };
};

const filtersOf = (options: ReadonlyMap<string, string>) => {
  const project = options.get("--project");
  const node = options.get("--node-id");
  return [
    ...(project === undefined ? [] : [{ key: "project", value: project }]),
    ...(node === undefined ? [] : [{ key: "node", value: node }]),
    ...(options.get("--label")?.split(",").map(labelFilter) ?? []),
  ];
};

const readSpec = (parsed: ParsedOptions) => {
  const { flags, options } = parsed;
  const spec = webhookSpecSchema.safeParse({
    allowPrivate: flags.has("--allow-private"),
    events: required(options, "--event").split(","),
    filters: filtersOf(options),
    secretEnv: required(options, "--secret-env"),
    url: required(options, "--url"),
  });
  if (!spec.success) throw new CliArgumentError(INVALID_SPEC);
  return spec.data;
};

export const readWebhooksList = (
  tokens: readonly string[],
): WebhooksListParameters => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    WEBHOOK_OPTIONS.list,
  );
  requirePositionals(positionals, 0);
  const afterCursor = options.get("--after");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: readPageSize(options.get("--limit")),
  };
};

export const readWebhooksDeliveries = (
  tokens: readonly string[],
): WebhooksDeliveriesParameters => {
  const { flags, options, positionals } = parseOptionsWith(
    tokens,
    WEBHOOK_OPTIONS.deliveries,
  );
  requirePositionals(positionals, 0);
  const afterCursor = options.get("--after");
  const webhookId = options.get("--webhook");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(flags.has("--failed") ? { failedOnly: true } : {}),
    limit: readPageSize(options.get("--limit")),
    ...(webhookId === undefined ? {} : { webhookId }),
  };
};

const withCommandId = (parsed: ParsedOptions, change: WebhookChange) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ change, commandId }),
  );

export const readAddChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 0);
  return withCommandId(parsed, { kind: "add", spec: readSpec(parsed) });
};

const targetOf = (parsed: ParsedOptions, positionals: number) => {
  requirePositionals(parsed.positionals, positionals);
  return {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    webhookId: parsed.positionals[0] ?? "",
  };
};

export const readRemoveChange = (parsed: ParsedOptions) =>
  withCommandId(parsed, { ...targetOf(parsed, 1), kind: "remove" });

export const readTestChange = (parsed: ParsedOptions) =>
  withCommandId(parsed, { ...targetOf(parsed, 1), kind: "test" });

export const readRedeliverChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  return withCommandId(parsed, {
    deliveryId: parsed.positionals[0] ?? "",
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    kind: "redeliver",
  });
};
