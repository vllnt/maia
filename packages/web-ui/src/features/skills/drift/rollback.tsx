import type { SkillsSyncPreviewResult } from "@maiaos/sdk";

import { Meta, Moment } from "../../../screens/index.js";

import { ACTION_TEXT, conflictText, shortDigest, skillCount } from "./drift.js";
import { failureText, type RollbackState } from "./operations.js";

type Plan = SkillsSyncPreviewResult["plan"];

/** Ref callback: moves the keyboard to the preview as it appears. */
const focusOnMount = (node: null | { readonly focus: () => void }): void => {
  node?.focus();
};

/** The preview the command holds: after a preview, during its confirmation, and after a confirmation the Node did not answer. */
export const heldPreview = (
  state: RollbackState,
): SkillsSyncPreviewResult | undefined =>
  state.status === "previewed" ||
  state.status === "confirming" ||
  state.status === "failed"
    ? state.preview
    : undefined;

/** The one polite status line that words each state of the command. */
export const statusText = (state: RollbackState): string => {
  switch (state.status) {
    case "confirming":
      return "Restoring the earlier set…";
    case "done":
      return `Restored ${shortDigest(state.receipt.digest)} as revision ${state.receipt.revision}. Receipt ${state.receipt.receiptId}.`;
    case "failed":
      return failureText(state);
    case "idle":
      return "";
    case "previewed":
      return "Preview ready. Review it before you confirm.";
    case "previewing":
      return "Asking the Node for a preview…";
  }
};

/** Whether the Node would refuse to confirm: a local edit is in the way, and the Node never overwrites one. */
export const blocked = ({ conflicts }: Plan): boolean => conflicts.length > 0;

/** The changes a rollback would make; with none, it says so unless a local edit is the reason: then the conflicts say it. */
const Changes = ({
  changes,
  conflicts,
}: Pick<Plan, "changes" | "conflicts">) => {
  if (changes.length === 0)
    return conflicts.length > 0 ? null : (
      <p className="empty">
        No skill changes: this Node&apos;s folder already holds the earlier set.
      </p>
    );
  return (
    <ul aria-label="Changes" className="skills-changes">
      {changes.map(({ action, name }) => (
        <li key={name}>
          {ACTION_TEXT[action]} <strong>{name}</strong>
        </li>
      ))}
    </ul>
  );
};

const Conflicts = ({ conflicts }: Pick<Plan, "conflicts">) =>
  conflicts.length === 0 ? null : (
    <div className="notice" data-state="blocked">
      <p className="notice-title">
        Local edits block this rollback ({skillCount(conflicts.length)})
      </p>
      <p>
        The Node never overwrites a local edit: it refuses to confirm while any
        remain, and restores nothing. Put each folder back in line on this Node,
        then preview again.
      </p>
      <ul aria-label="Local edits" className="skills-conflicts">
        {conflicts.map((conflict) => (
          <li data-reason={conflict.reason} key={conflict.name}>
            <strong>{conflict.name}</strong>: {conflictText(conflict)}
          </li>
        ))}
      </ul>
    </div>
  );

type Actions = {
  readonly onClose: () => void;
  readonly onConfirm: () => void;
  readonly onPreview: () => void;
  readonly onRetry: () => void;
};

/** The one primary button of a held preview: retry after a lost answer, preview again when a local edit blocks, else confirm. */
const PrimaryAction = ({
  onConfirm,
  onPreview,
  onRetry,
  plan,
  state,
}: Pick<Actions, "onConfirm" | "onPreview" | "onRetry"> & {
  readonly plan: Plan;
  readonly state: RollbackState;
}) => {
  if (state.status === "failed")
    return (
      <button onClick={onRetry} type="button">
        Try again
      </button>
    );
  const busy = state.status === "confirming";
  return blocked(plan) ? (
    <button disabled={busy} onClick={onPreview} type="button">
      Preview again
    </button>
  ) : (
    <button disabled={busy} onClick={onConfirm} type="button">
      Confirm rollback
    </button>
  );
};

const PreviewPanel = ({
  onClose,
  preview,
  state,
  ...actions
}: Pick<Actions, "onClose" | "onConfirm" | "onPreview" | "onRetry"> & {
  readonly preview: SkillsSyncPreviewResult;
  readonly state: RollbackState;
}) => (
  <section aria-labelledby="skills-preview-title" className="skills-preview">
    <h3 id="skills-preview-title" ref={focusOnMount} tabIndex={-1}>
      Rollback preview
    </h3>
    <Meta
      items={[
        ["Restores", shortDigest(preview.digest)],
        ["Revision", preview.revision],
        ["Expires", <Moment iso={preview.validUntil} key="expires" />],
      ]}
    />
    <Conflicts conflicts={preview.plan.conflicts} />
    <Changes
      changes={preview.plan.changes}
      conflicts={preview.plan.conflicts}
    />
    <div className="skills-actions">
      <PrimaryAction plan={preview.plan} state={state} {...actions} />
      <button
        disabled={state.status === "confirming"}
        onClick={onClose}
        type="button"
      >
        Close preview
      </button>
    </div>
  </section>
);

/** What the rollback section needs to draw the state of its command. */
export type RollbackViewProps = Actions & {
  /** The set a rollback would restore, as the pin names it; absent when the Workspace has none. */
  readonly previousDigest?: string;
  readonly state: RollbackState;
};

const Body = ({
  onPreview,
  previousDigest,
  state,
  ...actions
}: RollbackViewProps) => {
  const preview = heldPreview(state);
  if (previousDigest === undefined)
    return (
      <p className="empty">This Workspace has no earlier set to restore.</p>
    );
  if (preview !== undefined)
    return (
      <PreviewPanel
        onPreview={onPreview}
        preview={preview}
        state={state}
        {...actions}
      />
    );
  return (
    <>
      <p>
        Restores the set this Workspace pinned before its current one (
        {shortDigest(previousDigest)}).
      </p>
      <div className="skills-actions">
        <button
          disabled={state.status === "previewing"}
          onClick={onPreview}
          type="button"
        >
          Preview rollback
        </button>
      </div>
    </>
  );
};

/**
 * The rollback of a Workspace to the set it pinned before its current one:
 * the Node's preview with every local edit that blocks it, then an explicit
 * confirmation, then the receipt. It renders and nothing else; the caller
 * holds the command.
 */
export const RollbackView = (props: RollbackViewProps) => (
  <section aria-labelledby="skills-rollback-title" className="skills-rollback">
    <h2 id="skills-rollback-title">Roll back</h2>
    <Body {...props} />
    <p
      aria-live="polite"
      className="skills-status"
      data-status={props.state.status}
      role="status"
    >
      {statusText(props.state)}
    </p>
  </section>
);
