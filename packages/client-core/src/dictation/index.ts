export type {
  DictationCommit,
  DictationEngine,
  DictationErrorReason,
  DictationEvent,
  DictationInput,
  DictationLocale,
  DictationOrigin,
  DictationPhase,
  DictationResult,
  DictationState,
  TextSelection,
} from "./dictation.js";
export {
  applyTranscript,
  boundTranscript,
  DICTATION_LOCALES,
  DictationError,
  dictationField,
  dictationLocaleName,
  dictationStatus,
  MAX_DICTATION_TEXT_BYTES,
  nextDictationLocale,
  placeResult,
  transition,
  unavailableDictationEngine,
} from "./dictation.js";
export type { Dictation } from "./service.js";
export { makeDictation } from "./service.js";
