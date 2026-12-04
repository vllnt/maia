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

/** A hook that adds Projects; the live shell passes the one that asks the Node. */
type ProjectAddHook = () => ProjectAdd;

const Context = createContext<ProjectAddHook | undefined>(undefined);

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

/** Gives the New Project sheet its way to the Node; without `hook`, the offline one. */
export const ProjectAddProvider = ({
  children,
  hook,
}: {
  readonly children: ReactNode;
  readonly hook?: ProjectAddHook;
}) => <Context value={hook}>{children}</Context>;

/** The nearest provider's way to add a Project; the offline one outside the live shell. */
export const useProjectAdd = (): ProjectAdd => (use(Context) ?? useOffline)();
