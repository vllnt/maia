"use client";

import { createContext, type ReactNode, use, useId, useState } from "react";

import { cn, Input } from "@vllnt/ui";

import type { ShellBoot } from "../frame";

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
  /** Where the host pairs: the form that pairs another Node, and the removal of the current one. */
  readonly pairing?: NonNullable<ShellBoot["pairing"]> & {
    readonly onRemove: () => void;
  };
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

const INLINE_SELECT = cn(SELECT, "h-7 w-auto max-w-[14rem] max-md:h-9");

const NOTE =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const ACTION =
  "min-h-11 self-start rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-4 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-60";

/** One labelled field of the pairing form, sized for a finger. */
const PairField = ({
  label,
  onChange,
  secret = false,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly secret?: boolean;
  readonly value: string;
}) => {
  const id = useId();
  return (
    <label className="flex flex-col gap-y-1" htmlFor={id}>
      <span className={NOTE}>{label}</span>
      <Input
        autoCapitalize="none"
        autoComplete={secret ? "one-time-code" : "off"}
        autoCorrect="off"
        className="min-h-11"
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        required
        spellCheck={false}
        {...(secret
          ? { type: "password" }
          : { inputMode: "url", placeholder: "https://node.example.ts.net" })}
        value={value}
      />
    </label>
  );
};

/**
 * The pairing form of a shell that reaches its Nodes by pairing: a Node's
 * address and a one-time code from it, on the boot screen and in the Node
 * switch. The shell keeps the credential the code redeems; this page never
 * sees it.
 */
export const PairForm = ({
  pairing: { failure, onPair, pending },
}: {
  readonly pairing: NonNullable<ShellBoot["pairing"]>;
}) => {
  const [origin, setOrigin] = useState("");
  const [code, setCode] = useState("");
  return (
    <form
      aria-busy={pending}
      className="flex flex-col gap-y-3"
      data-testid="pair-form"
      onSubmit={(event) => {
        event.preventDefault();
        onPair({ code: code.trim(), origin: origin.trim() });
      }}
    >
      <PairField label="Node address" onChange={setOrigin} value={origin} />
      <PairField label="Pairing code" onChange={setCode} secret value={code} />
      {failure === undefined ? null : (
        <p className={NOTE} role="alert">
          {failure}
        </p>
      )}
      <button className={ACTION} disabled={pending} type="submit">
        {pending ? "Pairing…" : "Pair"}
      </button>
    </form>
  );
};

/** Where the host pairs: removing the current Node, and the folded form that pairs another. */
const PairingActions = ({
  pairing,
}: {
  readonly pairing: NonNullable<NodeSwitchView["pairing"]>;
}) => {
  const { onRemove } = pairing;
  return (
    <div className="flex basis-full flex-col gap-2">
      <button
        className={cn(NOTE, "min-h-11 self-start underline md:min-h-0")}
        onClick={onRemove}
        type="button"
      >
        Remove this Node
      </button>
      <details className={NOTE}>
        <summary className="min-h-11 cursor-pointer md:min-h-0">
          Pair another Node
        </summary>
        <PairForm pairing={pairing} />
      </details>
    </div>
  );
};

/** The Nodes to offer: the list, or the current Node alone until it loads. */
export const optionsOf = (view: NodeSwitchView): readonly NodeOption[] =>
  view.nodes ?? [view.current];

const optionText = ({ label, reachable }: NodeOption) =>
  reachable ? label : `${label} (not ready)`;

/**
 * The Node field: a native select of the host's Nodes, and the polling note
 * while the current Node sends no live changes. Picking a Node opens the
 * page `landing` names on it. `inline` sets the label beside a narrow
 * select, for a page's header, which also offers the host's pairing.
 */
export const NodeField = ({
  inline = false,
  label,
  landing,
  view,
}: {
  readonly inline?: boolean;
  readonly label: string;
  readonly landing: NodeLanding;
  readonly view: NodeSwitchView;
}) => {
  const id = useId();
  return (
    <div
      className={
        inline
          ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
          : "flex flex-col gap-1"
      }
    >
      <label className={NOTE} htmlFor={id}>
        {label}
      </label>
      <select
        className={inline ? INLINE_SELECT : SELECT}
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
        <p className={cn(NOTE, inline && "basis-full")}>{view.listFailure}</p>
      )}
      {view.current.live ? null : (
        // Inline, a note takes its own line, so the header keeps its place.
        <p className={cn(NOTE, inline && "basis-full")}>{POLLED_NOTE}</p>
      )}
      {view.pairing === undefined || !inline ? null : (
        <PairingActions pairing={view.pairing} />
      )}
    </div>
  );
};

/**
 * The machine the window reads, in Workspace Home's header and on the page
 * a Node that does not answer leaves (the frame's failure panel). The
 * sidebar holds Workspace and Project navigation alone, so the choice lives
 * here; nothing where the host reaches one Node.
 */
export const PageNode = () => {
  const view = useNodeSwitch();
  return view === undefined ? null : (
    <NodeField inline label="Machine" landing="workspace" view={view} />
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
      <NodeField label="Run on" landing="new-session" view={view} />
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
