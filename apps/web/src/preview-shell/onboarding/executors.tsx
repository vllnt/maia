import {
  EXECUTOR_READINESS,
  INSTALLED_HARNESS_TONE,
} from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";

import { ExecutorIcon } from "../executor-icon";
import {
  ActionButton,
  ActionRow,
  Block,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";
import { StatusChip } from "../settings";

import {
  type AccountPlan,
  CUSTOM_ENDPOINT_WORDS,
  type ExecutorRow,
  type ExecutorsView,
  type HarnessRow,
  type Loadable,
  type ReceiptLine,
  type Run,
} from "./model";
import { BlockedNote, Receipts, RunFailure, SkeletonRows } from "./parts";

const ExecutorItem = ({ row }: { readonly row: ExecutorRow }) => {
  const status = EXECUTOR_READINESS[row.readiness];
  return (
    <Item className="flex items-start gap-x-3">
      <ExecutorIcon executorId={row.executorId} size={20} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className={cn(ROW_TEXT, PRIMARY)}>{row.label}</p>
        <p className={cn(META_TEXT, SECONDARY)}>
          {row.installed
            ? `Installed${row.version === undefined ? "" : ` · ${row.version}`}${row.approved ? " · approved" : " · not approved yet"}`
            : "Not installed on this Node's machine"}
        </p>
        <p className={cn(META_TEXT, MUTED)}>
          {row.account === undefined
            ? "No account yet"
            : `Account ${row.account.name}${row.account.usable ? "" : " · cannot run Sessions now"}`}
        </p>
        {row.approveCommand === undefined ? null : (
          <p className={cn(META_TEXT, SECONDARY)}>
            Approve it with <code>{row.approveCommand}</code>
          </p>
        )}
        {row.installed && row.signIn === "custom-endpoint" ? (
          <p className={cn(META_TEXT, SECONDARY)}>{CUSTOM_ENDPOINT_WORDS}</p>
        ) : null}
      </div>
      <StatusChip tone={status.tone}>{status.label}</StatusChip>
    </Item>
  );
};

const HARNESS_WORDS: Readonly<Record<HarnessRow["status"], string>> = {
  detected: "Found",
  indeterminate: "Could not check",
  ["not_detected"]: "Not found",
  unsupported: "Not supported on this machine",
};

const Harnesses = ({
  harnesses,
}: {
  readonly harnesses: ExecutorsView["harnesses"];
}) => {
  if (harnesses.status === "loading") return <SkeletonRows count={2} />;
  if (harnesses.status === "failed") return <Notice>{harnesses.text}</Notice>;
  if (harnesses.status === "blocked")
    return <BlockedNote blocked={harnesses.blocked} title="Other CLIs" />;
  return (
    <Block count={harnesses.value.length} title="Other CLIs on this machine">
      <ItemList>
        {harnesses.value.map((row) => (
          <Item
            className="flex items-center justify-between gap-x-3"
            key={row.id}
          >
            <span className={cn(ROW_TEXT, PRIMARY)}>{row.label}</span>
            <StatusChip plain tone={INSTALLED_HARNESS_TONE[row.status]}>
              {HARNESS_WORDS[row.status]}
            </StatusChip>
          </Item>
        ))}
      </ItemList>
      <p className={cn("px-4 pb-3", META_TEXT, MUTED)}>
        Maia lists these but does not run Sessions on them yet.
      </p>
    </Block>
  );
};

const PlanLines = ({ plan }: { readonly plan: AccountPlan }) => (
  <ItemList>
    {plan.lines.map((line) => (
      <Item className="flex items-start gap-x-3" key={line.executorId}>
        <ExecutorIcon executorId={line.executorId} size={16} />
        <div className="min-w-0">
          <p className={cn(ROW_TEXT, line.ready ? PRIMARY : MUTED)}>
            {line.label}
          </p>
          <p className={cn(META_TEXT, SECONDARY)}>{line.detail}</p>
        </div>
      </Item>
    ))}
  </ItemList>
);

export type ExecutorsStepProps = {
  readonly confirm: Run<readonly ReceiptLine[]>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onPreview: () => void;
  readonly plan: Run<AccountPlan>;
  readonly view: Loadable<ExecutorsView>;
};

/** The Node's account setup preview, and its confirmation until the receipts land. */
const PlanBlock = ({
  confirm,
  onCancel,
  onConfirm,
  plan,
}: Pick<ExecutorsStepProps, "confirm" | "onCancel" | "onConfirm"> & {
  readonly plan: AccountPlan;
}) => (
  <Block title="Preview">
    <PlanLines plan={plan} />
    {confirm.status === "done" ? null : (
      <ActionRow
        detail={`The Node writes a receipt for each change. This preview expires at ${plan.expiresAt.slice(11, 16)} UTC.`}
        title="Confirm the account setup"
      >
        <div className="flex gap-2">
          <ActionButton onClick={onCancel}>Cancel</ActionButton>
          <ActionButton
            disabled={
              confirm.status === "running" ||
              plan.lines.every(({ ready }) => !ready)
            }
            onClick={onConfirm}
            primary
          >
            {confirm.status === "running" ? "Confirming…" : "Confirm"}
          </ActionButton>
        </div>
      </ActionRow>
    )}
  </Block>
);

/**
 * Executors: what `connection.detect` found, then the account setup from the
 * CLIs' own sign-ins as preview → confirm → receipts.
 */
export const ExecutorsStep = ({
  confirm,
  onCancel,
  onConfirm,
  onPreview,
  plan,
  view,
}: ExecutorsStepProps) => {
  if (view.status === "loading")
    return (
      <Block title="Coding CLIs">
        <SkeletonRows />
      </Block>
    );
  if (view.status === "failed") return <Notice>{view.text}</Notice>;
  const { executors, harnesses, signIn } = view.value;
  const planned = plan.status === "done" ? plan.value : undefined;
  return (
    <div className="space-y-6">
      <Block count={executors.length} title="Coding CLIs">
        <ItemList>
          {executors.map((row) => (
            <ExecutorItem key={row.executorId} row={row} />
          ))}
        </ItemList>
        {planned === undefined ? (
          <ActionRow
            detail="The Node previews the accounts it would create from the CLIs' own sign-ins. Nothing changes until you confirm."
            title="Use these sign-ins"
          >
            <ActionButton
              disabled={plan.status === "running"}
              onClick={onPreview}
              primary
            >
              {plan.status === "running" ? "Previewing…" : "Preview"}
            </ActionButton>
          </ActionRow>
        ) : null}
      </Block>
      <RunFailure run={plan} />
      {planned === undefined ? null : (
        <PlanBlock
          confirm={confirm}
          onCancel={onCancel}
          onConfirm={onConfirm}
          plan={planned}
        />
      )}
      <RunFailure run={confirm} />
      {confirm.status === "done" ? <Receipts lines={confirm.value} /> : null}
      {executors.some(({ signIn: state }) => state === "signed-out") ? (
        <Block title="Sign in">
          <BlockedNote blocked={signIn} title="Start a sign-in from here" />
        </Block>
      ) : null}
      <Harnesses harnesses={harnesses} />
    </div>
  );
};
