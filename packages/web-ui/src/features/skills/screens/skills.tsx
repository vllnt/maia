import { useMemo, useState } from "react";

import { usePreviewConfirm } from "../../../command/index.js";
import { useHost } from "../../../host/index.js";
import { FaultNotice, Loading } from "../../../records/index.js";
import { Heading } from "../../../screens/index.js";
import { isWorkspaceKey } from "../drift/index.js";
import { SkillsView } from "../drift/index.js";
import { ROLLBACK, rollbackRun } from "../drift/index.js";
import { RollbackView } from "../drift/index.js";

import { UnavailableSteps } from "./steps.js";
import { useShown } from "./use-shown.js";

const KEY_RULE =
  "A Workspace key is lowercase letters, digits and hyphens, starts with a letter or digit, and holds at most 63 characters.";

/** One Workspace key to read, and the count of the person's asks: asking again reads again. */
type Target = { readonly reads: number; readonly workspace: string };

const WorkspaceForm = ({
  onShow,
}: {
  readonly onShow: (workspace: string) => void;
}) => {
  const [text, setText] = useState("");
  const [attempted, setAttempted] = useState(false);
  const workspace = text.trim();
  const invalid = attempted && !isWorkspaceKey(workspace);
  return (
    <form
      className="skills-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (isWorkspaceKey(workspace)) onShow(workspace);
      }}
    >
      <div className="skills-field">
        <label htmlFor="skills-workspace">Workspace key</label>
        <input
          aria-describedby={`skills-workspace-hint${invalid ? " skills-workspace-error" : ""}`}
          aria-invalid={invalid}
          autoComplete="off"
          id="skills-workspace"
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
          type="text"
          value={text}
        />
        <p className="skills-hint" id="skills-workspace-hint">
          The key the set was synced under. The Node lists no keys yet.
        </p>
        {invalid ? (
          <p className="skills-error" id="skills-workspace-error">
            {KEY_RULE}
          </p>
        ) : null}
      </div>
      <button type="submit">Read skills</button>
    </form>
  );
};

/** One Workspace's pinned set read live from the Node, with its rollback. A restored set reads the Workspace again. */
const SkillsWorkspace = ({ workspace }: { readonly workspace: string }) => {
  const { client } = useHost();
  const run = useMemo(
    () => rollbackRun(client, workspace),
    [client, workspace],
  );
  const { confirm, reset, retry, start, state } = usePreviewConfirm(run);
  // A landed rollback names a new round, so the list reads the Node again.
  const loaded = useShown(
    workspace,
    state.status === "done" ? state.receipt.receiptId : "",
  );
  if (loaded.status === "loading") return <Loading what="skills" />;
  if (loaded.status !== "ready")
    return (
      <FaultNotice
        fault={loaded.status}
        unavailable="The Node must serve skills.sync.show, skills.sync.preview and skills.sync.confirm."
      />
    );
  return (
    <>
      <SkillsView shown={loaded.value} />
      <RollbackView
        onClose={() => {
          reset();
        }}
        onConfirm={() => {
          confirm();
        }}
        onPreview={() => {
          start(ROLLBACK);
        }}
        onRetry={() => {
          retry();
        }}
        previousDigest={loaded.value.pin?.previousDigest}
        state={state}
      />
    </>
  );
};

/**
 * The Skills screen: the set a Workspace pins on this Node and how each skill
 * stands against it (live), a rollback after the Node's preview (live), and
 * the two steps this panel cannot run, each naming what it needs.
 */
export const SkillsScreen = () => {
  const [target, setTarget] = useState<Target | undefined>();
  return (
    <>
      <Heading
        summary="The skills set a Workspace pins on this Node, and how this Node's skill folders compare with it."
        title="Skills"
      />
      <WorkspaceForm
        onShow={(workspace) => {
          setTarget((current) => ({
            reads: (current?.reads ?? 0) + 1,
            workspace,
          }));
        }}
      />
      {target === undefined ? (
        <p className="empty">Enter a Workspace key to read its skills set.</p>
      ) : (
        <SkillsWorkspace
          key={`${target.workspace}:${String(target.reads)}`}
          workspace={target.workspace}
        />
      )}
      <UnavailableSteps />
    </>
  );
};
