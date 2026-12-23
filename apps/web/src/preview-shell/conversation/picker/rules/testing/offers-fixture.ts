import type { Machine, PickerOptions } from "../../../..";
import type { choose } from "../choice";
import type { PickerOffer } from "../offer";
import { pickerSections } from "../sections";

export const OPTIONS: PickerOptions = {
  executors: [
    {
      efforts: ["low", "medium", "high", "xhigh", "max"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["Model L", "Model M"],
    },
    {
      efforts: ["low", "medium", "high", "ultra"],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
    },
    {
      efforts: [],
      glyph: "gamma",
      id: "exec-three",
      label: "Executor Three",
      models: [],
    },
  ],
};

export const STUDIO: Machine = {
  executors: ["exec-one", "exec-two", "exec-three"],
  id: "studio",
  load: 0.25,
  name: "studio-mac",
  online: true,
};

export const BUILDER: Machine = {
  executors: ["exec-two"],
  id: "builder",
  load: 0.8,
  name: "builder-1",
  online: true,
};

export const SPARE: Machine = {
  executors: ["exec-one"],
  id: "spare",
  load: 0,
  name: "spare-box",
  online: false,
};

export const WITH_MACHINES: PickerOptions = {
  ...OPTIONS,
  machines: [STUDIO, BUILDER, SPARE],
};

export type SectionId = "effort" | "executor" | "machine" | "model";

export const section = (
  sections: ReturnType<typeof pickerSections>,
  id: SectionId,
) => sections.find((candidate) => candidate.id === id);

export const values = (
  sections: ReturnType<typeof pickerSections>,
  id: SectionId,
) => section(sections, id)?.items.map((item) => item.value);

export const OFFER: PickerOffer = {
  executors: [
    {
      connectionId: "conn-one",
      efforts: ["low", "medium", "high"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["model-a", "model-b", "other-c"],
      permissions: ["default", "plan"],
    },
    {
      efforts: ["low", "medium"],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
      unavailable: "Signed out",
    },
    {
      connectionId: "conn-gateway",
      connectionOnly: true,
      efforts: [],
      glyph: "gamma",
      id: "gateway",
      label: "AI gateway",
      models: ["gw-model"],
    },
  ],
  machines: [
    { ...STUDIO, executors: ["exec-one"], loadUnknown: true },
    {
      ...BUILDER,
      loadUnknown: true,
      reason: "The Node cannot start a Session on another machine yet",
    },
  ],
  worktrees: true,
};

export const NEW_CHOICE = {
  effort: "medium",
  executor: "exec-one",
  model: "model-a",
};

export const sectionsOf = (choice: Parameters<typeof choose>[0]) =>
  pickerSections({ choice, options: OFFER, phase: "new" });

export const permissionOf = (choice: Parameters<typeof choose>[0]) =>
  sectionsOf(choice).find(({ id }) => id === "permission");
