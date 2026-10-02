import {
  type DictationEngine,
  unavailableDictationEngine,
} from "@maiaos/client-core/dictation";

/** Native mobile has no reviewed recognizer yet, so dictation fails closed. */
export const createPlatformDictationEngine = (): DictationEngine =>
  unavailableDictationEngine;
