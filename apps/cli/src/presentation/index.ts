export type { PresentationCliDependencies } from "./client.js";
export { makePresentationClient } from "./client.js";
export { runPresentationCommand } from "./commands.js";
export type {
  CliPresentationResult,
  PresentationResult,
} from "./output/index.js";
export {
  formatPresentationResult,
  isPresentationResult,
} from "./output/index.js";
