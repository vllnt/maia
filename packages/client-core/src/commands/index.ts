export type {
  CommandContext,
  CommandDefinition,
  CommandId,
  CommandSection,
  CompiledKeymap,
  KeyChord,
  Keymap,
  KeymapConflict,
  KeymapStore,
} from "./registry.js";
export {
  chordFromKey,
  commandDefinition,
  COMMANDS,
  compileKeymap,
  defaultKeymap,
  detectConflicts,
  formatChord,
  KeymapError,
  makeKeymapStore,
  parseChord,
  rebind,
} from "./registry.js";
