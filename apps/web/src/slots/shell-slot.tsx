"use client";

import { type ComponentType, createContext, type ReactNode, use } from "react";

import type { GoalDraft } from "../preview-shell/conversation";
import type { LauncherProps } from "../preview-shell/launcher";
import type { SettingsScreen } from "../preview-shell/settings";

import type { ShellSlotId } from "./placements";

/** The props of a slot that its place hands no context. */
type NoContext = Readonly<Record<string, never>>;

/**
 * What each slot's place hands the features that fill it. A slot no
 * feature fills yet hands nothing.
 */
export type ShellSlotProps = {
  readonly ["composer.chip"]: {
    readonly draft?: GoalDraft;
    readonly sessionId: string;
  };
  readonly ["home.widget"]: NoContext;
  readonly ["navigation.page"]: NoContext;
  readonly ["page.section"]: NoContext;
  readonly ["palette.command"]: LauncherProps;
  readonly ["panel.session"]: { readonly sessionId?: string };
  readonly ["panel.task"]: {
    readonly goalId: string;
    readonly workspaceId: string;
  };
  readonly ["preview.inline"]: NoContext;
  readonly ["session.row-action"]: NoContext;
  readonly ["settings.page"]: { readonly page: SettingsScreen };
};

/** One feature in a slot: its name, unique within the slot, and what renders it. */
export type SlotOccupant<K extends ShellSlotId> = {
  readonly feature: string;
  readonly render: ComponentType<ShellSlotProps[K]>;
};

/** The features that fill each slot, in the order the slot shows them. */
export type ShellSlotRegistry = {
  readonly [K in ShellSlotId]?: readonly SlotOccupant<K>[];
};

const RegistryContext = createContext<ShellSlotRegistry>({});

/** Gives every slot below it the features that fill it. */
export const ShellSlotsProvider = ({
  children,
  registry,
}: {
  readonly children: ReactNode;
  readonly registry: ShellSlotRegistry;
}) => <RegistryContext value={registry}>{children}</RegistryContext>;

/**
 * One slot of the shell, filled from the registry with its place's props:
 * nothing while no feature fills it, else each feature in order.
 */
export const ShellSlot = <K extends ShellSlotId>({
  id,
  props,
}: {
  readonly id: K;
  readonly props: ShellSlotProps[K];
}): ReactNode => {
  const occupants = use(RegistryContext)[id] ?? [];
  return occupants.map(({ feature, render: Render }) => (
    <Render key={feature} {...props} />
  ));
};
