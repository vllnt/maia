"use client";

import { createContext, type ReactNode, use, useState } from "react";

import type { ProjectDraft } from "./rules";

/** Where adding a Project stands: the Node's refusal keeps its own words under `detail`. */
export type AddState =
  | {
      readonly detail?: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "adding" }
  | { readonly status: "idle" };

/** A Project the Node added, and the Workspace that holds it when the Node said. */
export type AddedProject = {
  readonly projectId: string;
  readonly workspaceId?: string;
};

/** A Git repository the Node found on its machine that is no Project yet. */
export type FoundRepository = {
  readonly branch?: string;
  readonly lastActivityAt?: string;
  readonly name: string;
  readonly path: string;
  readonly remote?: { readonly host: string; readonly repository: string };
};

/** What the Node found: still looking, its answer, or nothing to show. */
export type Found =
  | {
      readonly limited: boolean;
      readonly repositories: readonly FoundRepository[];
      readonly status: "ready";
    }
  | { readonly status: "loading" }
  | { readonly status: "none" };

/** The picked repositories added in one press: the Projects the Node added, and each refusal in its words. */
export type AddedMany = {
  readonly added: readonly AddedProject[];
  readonly refused: readonly { readonly name: string; readonly text: string }[];
};

/**
 * Adding a Project through the Node, as the New Project sheet uses it.
 * `pickFolder` is the host's folder chooser for the Node this page reaches;
 * a host without one, or a page on another machine's Node, has none, and
 * the sheet offers the path field alone. `machine` names the Node's machine
 * when the host knows it.
 */
export type ProjectAdd = {
  readonly add: (
    draft: ProjectDraft,
    onAdded: (added: AddedProject) => void,
  ) => void;
  readonly machine?: string;
  readonly pickFolder?: (
    onPicked: (path: string) => void,
    onFailed: (text: string) => void,
  ) => void;
  readonly reset: () => void;
  readonly state: AddState;
};

/**
 * The repositories the Node found on its machine, and the press that adds
 * the picked ones: each its own Project with its own receipt, and `onDone`
 * gets what the Node added and refused. `machine` names the Node's machine
 * when the host knows it.
 */
export type ProjectFind = {
  readonly addMany: (
    drafts: readonly ProjectDraft[],
    onDone: (result: AddedMany) => void,
  ) => void;
  readonly found: Found;
  readonly machine?: string;
};

/** A hook that adds Projects; the live shell passes the one that asks the Node. */
type ProjectAddHook = () => ProjectAdd;

const Context = createContext<ProjectAddHook | undefined>(undefined);

const FindContext = createContext<(() => ProjectFind) | undefined>(undefined);

/** Outside the live shell: nothing found, and an add that adds nothing. */
const useNothingFound = (): ProjectFind => ({
  addMany: (_drafts, onDone) => {
    onDone({ added: [], refused: [] });
  },
  found: { status: "none" },
});

const OFFLINE =
  "This page is not connected to a Node, so it cannot add a Project.";

const IDLE: AddState = { status: "idle" };

/** Outside the live shell: adding says there is no Node to ask. */
const useOffline = (): ProjectAdd => {
  const [state, setState] = useState<AddState>(IDLE);
  return {
    add: () => {
      setState({ status: "failed", text: OFFLINE });
    },
    reset: () => {
      setState(IDLE);
    },
    state,
  };
};

/** Gives the New Project screens their way to the Node; without `hook` and `find`, the offline ones. */
export const ProjectAddProvider = ({
  children,
  find,
  hook,
}: {
  readonly children: ReactNode;
  readonly find?: () => ProjectFind;
  readonly hook?: ProjectAddHook;
}) => (
  <Context value={hook}>
    <FindContext value={find}>{children}</FindContext>
  </Context>
);

/** The nearest provider's way to add a Project; the offline one outside the live shell. */
export const useProjectAdd = (): ProjectAdd => (use(Context) ?? useOffline)();

/** The nearest provider's found repositories; none outside the live shell. */
export const useProjectFind = (): ProjectFind =>
  (use(FindContext) ?? useNothingFound)();
