"use client";

import { createContext, type ReactNode, use, useId } from "react";

/** A Node a person can pick: its key, its name, and whether it can serve now. */
export type NodeOption = {
  readonly key: string;
  readonly label: string;
  readonly reachable: boolean;
};

/** Where the page opens after a pick: the new Node's first Workspace, its New Session step, or one of its Sessions. */
export type NodeLanding =
  | "new-session"
  | "workspace"
  | { readonly href: string }
  | { readonly sessionId: string };

/**
 * What a host that reaches more than one Node lends the frame: the Node the
 * page shows, the Nodes it may show, what the current Node says of one more
 * Session, and the pick of another. Absent where the host reaches one Node.
 */
export type NodeSwitchView = {
  /** `live` false: the Node sends no changes here, and its pages read again on a timer. */
  readonly current: NodeOption & { readonly live: boolean };
  /** Why the list did not load; the current Node stays the one choice. */
  readonly listFailure?: string;
  /** Absent until the list loads. */
  readonly nodes?: readonly NodeOption[];
  readonly onSelect: (key: string, landing: NodeLanding) => void;
  /** One line per executor from `session.placement.show` on the current Node; absent until read. */
  readonly placement?: readonly string[];
  /** Why the placement did not load. */
  readonly placementFailure?: string;
};

const NodeSwitchContext = createContext<NodeSwitchView | undefined>(undefined);

export const NodeSwitchProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value?: NodeSwitchView;
}) => <NodeSwitchContext value={value}>{children}</NodeSwitchContext>;

/** The host's Node switch; none where the host reaches one Node. */
export const useNodeSwitch = (): NodeSwitchView | undefined =>
  use(NodeSwitchContext);

/** What the page says while a Node sends no live changes. */
export const POLLED_NOTE =
  "This Node sends no live changes here: its pages read again every few seconds.";

/** Settings' native select, in the shell's look. */
const SELECT =
  "h-9 w-full max-w-full rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] dark:[color-scheme:dark] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";

const NOTE =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** The Nodes to offer: the list, or the current Node alone until it loads. */
export const optionsOf = (view: NodeSwitchView): readonly NodeOption[] =>
  view.nodes ?? [view.current];

const optionText = ({ label, reachable }: NodeOption) =>
  reachable ? label : `${label} (not ready)`;

/**
 * The Node field: a native select of the host's Nodes, and the polling note
 * while the current Node sends no live changes. Picking a Node opens the
 * page `landing` names on it.
 */
export const NodeField = ({
  landing,
  view,
}: {
  readonly landing: NodeLanding;
  readonly view: NodeSwitchView;
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className={NOTE} htmlFor={id}>
        Node
      </label>
      <select
        className={SELECT}
        id={id}
        onChange={(event) => {
          view.onSelect(event.target.value, landing);
        }}
        value={view.current.key}
      >
        {optionsOf(view).map((option) => (
          <option key={option.key} value={option.key}>
            {optionText(option)}
          </option>
        ))}
      </select>
      {view.listFailure === undefined ? null : (
        <p className={NOTE}>{view.listFailure}</p>
      )}
      {view.current.live ? null : <p className={NOTE}>{POLLED_NOTE}</p>}
    </div>
  );
};

/** The rail's Node switcher, above the Projects; nothing where the host reaches one Node. */
export const NodeSwitcher = () => {
  const view = useNodeSwitch();
  return view === undefined ? null : (
    <div className="px-1 pb-1 pt-2">
      <NodeField landing="workspace" view={view} />
    </div>
  );
};

/**
 * New Session's Node field and what that Node says of one more Session.
 * The person picks the Node: the page places nothing on its own.
 */
export const NewSessionNode = () => {
  const view = useNodeSwitch();
  if (view === undefined) return null;
  return (
    <div className="mt-4 flex max-w-md flex-col gap-2">
      <NodeField landing="new-session" view={view} />
      {view.placementFailure === undefined ? null : (
        <p className={NOTE}>{view.placementFailure}</p>
      )}
      {view.placement === undefined ? null : (
        <ul aria-label="Placement on this Node" className={NOTE}>
          {view.placement.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
