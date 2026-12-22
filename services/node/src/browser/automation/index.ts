export type {
  BrowserAutomation,
  BrowserAutomationTarget,
} from "./automation.js";
export {
  detectBrowserAutomation,
  nodeSearchPath,
  openAutomationDriver,
} from "./automation.js";
export type { BrowserActionInput, PageDriver } from "./driver.js";
export { actionFailed, builtInDriver, errorMessage, step } from "./driver.js";
