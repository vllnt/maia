import type {
  DictationLocale,
  DictationState,
  TextSelection,
} from "@maiaos/client-core/dictation";

import type { IconGlyph } from "../../../ui/atoms";

const SHORT_NAMES = new Map<DictationLocale, string>([
  ["auto", "Auto"],
  ["en-US", "EN"],
  ["fr-FR", "FR"],
]);

/** The language toggle's face: Auto, EN or FR. */
export const localeShortName = (locale: DictationLocale): string =>
  SHORT_NAMES.get(locale) ?? locale;

/** The microphone glyph: idle, listening (press to stop) or transcribing. */
export const micGlyph = ({ phase }: DictationState): IconGlyph => {
  if (phase.kind === "transcribing") return "loaderCircle";
  return phase.kind === "listening" ? "micOff" : "mic";
};

/** The level ring follows the voice, or stays still under reduced motion. */
export const ringStyle = (
  level: number,
  still: boolean,
): { readonly opacity: number; readonly scale: number } =>
  still
    ? { opacity: 1, scale: 1 }
    : { opacity: 0.35 + 0.65 * level, scale: 1 + 0.12 * level };

/**
 * The field props dictation sets: the shown text, no typing while
 * dictating, a "Listening…" placeholder over an empty draft, and the caret
 * after a placed transcript until the person moves it.
 */
export const dockField = (
  { phase }: DictationState,
  shown: { readonly editable: boolean; readonly value: string },
  placed?: TextSelection,
) => ({
  readOnly: !shown.editable,
  ...(placed === undefined ? {} : { selection: placed }),
  ...(phase.kind === "listening" ? { placeholder: "Listening…" } : {}),
  value: shown.value,
});
