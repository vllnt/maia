import {
  type Changeable,
  executorIn,
  type PickerChoice,
  type PickerOffer,
  type PickerPhase,
  type PickerSection,
} from "../offer";

import { mcpSection, permissionSection, toolsSection } from "./access";
import { effortSection, modelSection } from "./model";
import {
  checkoutSection,
  executorSection,
  fanOutSection,
  machineSection,
} from "./placement";

/**
 * The sections the picker menu and drawer show, top to bottom: Machine (when
 * the data offers machines), Executor, Model, Effort, Permission, Checkout.
 * - An executor no new Session can start on (the machine lacks it, signed
 *   out, usage limit) stays listed, disabled with the reason.
 * - A new Session switches everything freely.
 * - A started Session keeps one executor and one model: each section lists
 *   it as fixed and offers "New Session with…" for the others, which the
 *   Node runs as a switch. Effort stays fixed with the reason "Applies
 *   to new Sessions", as a switch cannot change it. Where `changeable` says
 *   so (a Claude Code or Codex Session, `session.settings.set`), model and
 *   effort change in place with the note "Applies from the next turn", and
 *   Default is no model to pick. Permission and Checkout do not appear.
 * - A Model, Effort or Permission section with no values does not appear.
 */
export const pickerSections = (input: {
  readonly changeable?: Changeable;
  readonly choice: PickerChoice;
  readonly options: PickerOffer;
  readonly phase: PickerPhase;
}): readonly PickerSection[] => {
  const { changeable, choice, options, phase } = input;
  const executor = executorIn(options, choice.executor);
  return [
    machineSection(options, choice, phase),
    executorSection(options, choice, phase),
    modelSection(executor, {
      changeable: changeable?.model === true,
      ...(choice.model === undefined ? {} : { model: choice.model }),
      phase,
    }),
    effortSection(executor, choice, {
      changeable: changeable?.effort === true,
      phase,
    }),
    permissionSection(executor, choice, phase),
    checkoutSection(options, choice, phase),
    fanOutSection(options, choice, phase),
    toolsSection(choice, phase),
    mcpSection(options, choice, phase),
  ].filter((section) => section !== undefined);
};
