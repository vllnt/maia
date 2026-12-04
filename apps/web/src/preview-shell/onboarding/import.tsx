import { useId } from "react";

import { Checkbox, cn } from "@vllnt/ui";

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

import type {
  ImportGroup,
  ImportPreview,
  ImportPreviewLine,
  ImportView,
  Loadable,
  ReceiptLine,
  Run,
} from "./model";
import { Receipts, RunFailure, SkeletonRows } from "./parts";

const CHECK =
  "border-[oklch(var(--shell-text-secondary))] data-[state=checked]:bg-[oklch(var(--shell-text-primary))] data-[state=checked]:text-[oklch(var(--shell-canvas))]";

const Sources = ({ view }: { readonly view: ImportView }) => (
  <Block count={view.total} title={`Found since ${view.since.slice(0, 10)}`}>
    <ItemList>
      {view.sources.map((source) => (
        <Item className="flex items-start gap-x-3" key={source.id}>
          <ExecutorIcon executorId={source.executorId} size={18} />
          <div className="min-w-0 flex-1">
            <p className={cn(ROW_TEXT, PRIMARY)}>{source.label}</p>
            <p className={cn(META_TEXT, SECONDARY)} title={source.errorDetail}>
              {source.error ??
                `${String(source.sessions)} sessions${source.truncated ? " · more than one listing holds" : ""}`}
            </p>
          </div>
        </Item>
      ))}
      {view.missing.map((missing) => (
        <Item key={missing.label}>
          <p className={cn(ROW_TEXT, MUTED)}>{missing.label}</p>
          <p className={cn(META_TEXT, MUTED)}>
            Not available · {missing.reason}
          </p>
        </Item>
      ))}
    </ItemList>
  </Block>
);

const GroupItem = ({
  checked,
  group,
  onToggle,
}: {
  readonly checked: boolean;
  readonly group: ImportGroup;
  readonly onToggle: () => void;
}) => {
  const id = useId();
  const disabled = group.importable === 0;
  const shown = checked && !disabled;
  return (
    <Item className="flex items-start gap-x-3">
      <Checkbox
        aria-describedby={`${id}-detail`}
        checked={shown}
        className={cn("mt-0.5", CHECK)}
        disabled={disabled}
        id={id}
        onCheckedChange={onToggle}
      />
      <div className="min-w-0 flex-1">
        <label className={cn("block truncate", ROW_TEXT, PRIMARY)} htmlFor={id}>
          {group.name}
        </label>
        {group.path === undefined ? null : (
          <p className={cn("truncate font-mono", META_TEXT, MUTED)}>
            {group.path}
          </p>
        )}
        <p className={cn(META_TEXT, SECONDARY)} id={`${id}-detail`}>
          {group.note ??
            `${String(group.importable)} of ${String(group.sessions)} sessions to import`}
          {group.sources.map(({ count, executorId }) => (
            <span
              className="ml-2 inline-flex items-center gap-x-1"
              key={executorId}
            >
              <ExecutorIcon decorative executorId={executorId} size={12} />
              {count}
            </span>
          ))}
        </p>
      </div>
      {group.kind === "repository" ? (
        <StatusChip tone={group.projectId === undefined ? "off" : "ok"}>
          {group.projectId === undefined ? "New Project" : "Project"}
        </StatusChip>
      ) : null}
    </Item>
  );
};

const OUTCOME: Readonly<Record<ImportPreviewLine["outcome"], string>> = {
  already: "Already imported",
  ready: "Ready",
  refused: "Refused",
};

const PreviewLines = ({
  importing,
  preview,
}: {
  /** The confirmation is on its way: ready lines read as importing until the receipts land. */
  readonly importing: boolean;
  readonly preview: ImportPreview;
}) => (
  <ItemList>
    {preview.lines.map((line) => (
      <Item className="flex items-start gap-x-3" key={line.key}>
        <ExecutorIcon executorId={line.executorId} size={16} />
        <div className="min-w-0 flex-1">
          <p className={cn("truncate", ROW_TEXT, PRIMARY)}>{line.title}</p>
          <p className={cn("break-words", META_TEXT, SECONDARY)}>{line.text}</p>
        </div>
        {importing && line.outcome === "ready" ? (
          <StatusChip tone="needs-you">Importing</StatusChip>
        ) : (
          <StatusChip
            tone={
              line.outcome === "ready"
                ? "ok"
                : line.outcome === "refused"
                  ? "broken"
                  : "off"
            }
          >
            {OUTCOME[line.outcome]}
          </StatusChip>
        )}
      </Item>
    ))}
  </ItemList>
);

export type ImportStepProps = {
  readonly attest: boolean;
  readonly confirm: Run<readonly ReceiptLine[]>;
  readonly onAttest: (attest: boolean) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onPrepare: () => void;
  readonly onToggle: (key: string) => void;
  readonly prepare: Run<ImportPreview>;
  readonly selected: ReadonlySet<string>;
  readonly view: Loadable<ImportView>;
};

/** The attestation Codex sessions need: Codex keeps no liveness evidence. */
const Attest = ({
  attest,
  count,
  onAttest,
}: {
  readonly attest: boolean;
  readonly count: number;
  readonly onAttest: (attest: boolean) => void;
}) => {
  const id = useId();
  return (
    <div className="flex items-start gap-x-3 border-t border-[oklch(var(--shell-divider))] px-4 py-3">
      <Checkbox
        checked={attest}
        className={cn("mt-0.5", CHECK)}
        id={id}
        onCheckedChange={(next) => {
          onAttest(next === true);
        }}
      />
      <label className={cn(META_TEXT, SECONDARY)} htmlFor={id}>
        No other app has these {count} Codex sessions open. Codex keeps no
        evidence Maia can read, so they are left out until you say so.
      </label>
    </div>
  );
};

/** The groups to choose, the attestation, and the Preview action until a preview stands. */
const GroupsBlock = ({
  attest,
  onAttest,
  onPrepare,
  onToggle,
  prepare,
  selected,
  view,
}: Omit<ImportStepProps, "confirm" | "onCancel" | "onConfirm" | "view"> & {
  readonly view: ImportView;
}) => {
  const { groups, needsAttest } = view;
  const chosen = groups.filter(
    ({ importable, key }) => importable > 0 && selected.has(key),
  );
  const count = chosen.reduce((sum, { importable }) => sum + importable, 0);
  return (
    <Block count={groups.length} title="Where they worked">
      <ItemList>
        {groups.map((group) => (
          <GroupItem
            checked={selected.has(group.key)}
            group={group}
            key={group.key}
            onToggle={() => {
              onToggle(group.key);
            }}
          />
        ))}
      </ItemList>
      {needsAttest === 0 ? null : (
        <Attest attest={attest} count={needsAttest} onAttest={onAttest} />
      )}
      {prepare.status === "done" ? null : (
        <ActionRow
          detail="Registers each repository no Project holds yet, then the Node previews every import. No session is imported until you confirm."
          title={`Import ${String(count)} sessions from ${String(chosen.length)} repositories`}
        >
          <ActionButton
            disabled={count === 0 || prepare.status === "running"}
            onClick={onPrepare}
            primary
          >
            {prepare.status === "running" ? "Previewing…" : "Preview"}
          </ActionButton>
        </ActionRow>
      )}
    </Block>
  );
};

/** The Node's previews, and their confirmation until the receipts land. */
const PreviewBlock = ({
  confirm,
  onCancel,
  onConfirm,
  preview,
}: Pick<ImportStepProps, "confirm" | "onCancel" | "onConfirm"> & {
  readonly preview: ImportPreview;
}) => {
  const ready = preview.lines.filter(
    ({ outcome }) => outcome === "ready",
  ).length;
  return (
    <>
      {preview.registered.length === 0 ? null : (
        <Receipts lines={preview.registered} />
      )}
      <Block count={preview.lines.length} title="Preview">
        <PreviewLines
          importing={confirm.status === "running"}
          preview={preview}
        />
        {confirm.status === "done" ? null : (
          <ActionRow
            detail="Each imported session becomes a Maia Session that resumes the CLI's own session. The Node writes a receipt for each."
            title={`Confirm ${String(ready)} imports`}
          >
            <div className="flex gap-2">
              <ActionButton onClick={onCancel}>Cancel</ActionButton>
              <ActionButton
                disabled={ready === 0 || confirm.status === "running"}
                onClick={onConfirm}
                primary
              >
                {confirm.status === "running" ? "Importing…" : "Confirm"}
              </ActionButton>
            </div>
          </ActionRow>
        )}
      </Block>
    </>
  );
};

/**
 * Import: the sessions the Node discovered, counted per source and grouped
 * by repository with checkboxes; then the Node's preview of each import,
 * the confirmation, and the receipts.
 */
export const ImportStep = ({ view, ...props }: ImportStepProps) => {
  const { confirm, prepare } = props;
  if (view.status === "loading")
    return (
      <Block title="Found sessions">
        <SkeletonRows />
      </Block>
    );
  if (view.status === "failed") return <Notice>{view.text}</Notice>;
  return (
    <div className="space-y-6">
      <Sources view={view.value} />
      {view.value.groups.length === 0 ? (
        <Notice>
          The Node found no Claude Code or Codex sessions in this window.
        </Notice>
      ) : (
        <GroupsBlock {...props} view={view.value} />
      )}
      <RunFailure run={prepare} />
      {prepare.status === "done" ? (
        <PreviewBlock {...props} preview={prepare.value} />
      ) : null}
      <RunFailure run={confirm} />
      {confirm.status === "done" ? <Receipts lines={confirm.value} /> : null}
    </div>
  );
};
