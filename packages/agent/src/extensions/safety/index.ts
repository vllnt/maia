import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerSafetyGuard } from "./lifecycle.js";

export type {
  DestructiveCommandInput,
  DestructiveOperation,
  GuardDecision,
} from "./destructive-guard.js";
export { inspectDestructiveCommand } from "./destructive-guard.js";

export default function safetyExtension(pi: ExtensionAPI): void {
  registerSafetyGuard(pi);
}
