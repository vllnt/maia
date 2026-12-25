export const CODEX_DRIVER_DEFAULT_MODEL = "gpt-stand-in-large";

export const CODEX_DRIVER_MODEL_ENTRIES = [
  {
    defaultReasoningEffort: "medium",
    displayName: "Stand-in large",
    hidden: false,
    id: "large",
    isDefault: true,
    model: CODEX_DRIVER_DEFAULT_MODEL,
    supportedReasoningEfforts: [
      { description: "Light", reasoningEffort: "low" },
      { description: "Balanced", reasoningEffort: "medium" },
      { description: "Deep", reasoningEffort: "high" },
      { description: "Deeper", reasoningEffort: "xhigh" },
      { description: "Deepest", reasoningEffort: "max" },
      { description: "Unbounded", reasoningEffort: "ultra" },
    ],
  },
  {
    defaultReasoningEffort: "low",
    displayName: "Stand-in small",
    hidden: false,
    id: "small",
    isDefault: false,
    model: "gpt-stand-in-small",
    supportedReasoningEfforts: [
      { description: "Light", reasoningEffort: "low" },
      { description: "Balanced", reasoningEffort: "medium" },
    ],
  },
  {
    displayName: "Stand-in fixed",
    hidden: false,
    id: "fixed",
    isDefault: false,
    model: "gpt-stand-in-fixed",
    supportedReasoningEfforts: [],
  },
  {
    displayName: "Stand-in hidden",
    hidden: true,
    id: "hidden",
    isDefault: false,
    model: "gpt-stand-in-hidden",
  },
];
