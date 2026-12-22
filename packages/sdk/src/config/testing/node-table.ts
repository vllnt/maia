import type { NodeSettings } from "../schema.js";

export const NODE_DEFAULTS: NodeSettings = {
  autoResumeLimit: 3,
  compileCache: true,
  defaultAccountSessions: 2,
  eventRetention: "keep",
  headlessApprovals: "on",
  headroomEnabled: true,
  hostAuthority: "disabled",
  maxActiveSessions: 8,
  maxLoadPerCpu: 1,
  minDiskFreeGib: 10,
  minDiskFreePercent: 10,
  minMemoryAvailablePercent: 10,
  portRange: "41000-41999",
  turnAttachmentMaxBytes: 524_288,
  turnAttachmentTypes:
    "image/gif,image/jpeg,image/png,image/svg+xml,image/webp,text/html",
  warnMemoryAvailablePercent: 20,
};

/** One `[node]` key, in the file's spelling, with a value the key accepts and the ones it refuses. */
export const NODE_KEYS: readonly {
  readonly accepted: readonly [string, unknown];
  readonly key: string;
  readonly property: keyof NodeSettings;
  readonly refused: readonly string[];
}[] = [
  {
    accepted: ["0", 0],
    key: "auto_resume_limit",
    property: "autoResumeLimit",
    refused: ["-1", "101", "2.5", '"3"'],
  },
  {
    accepted: ["false", false],
    key: "compile_cache",
    property: "compileCache",
    refused: ['"no"', "0"],
  },
  {
    accepted: ["64", 64],
    key: "default_account_sessions",
    property: "defaultAccountSessions",
    refused: ["0", "65", "1.5", '"2"'],
  },
  {
    accepted: ['"--goto {path}:{line}"', "--goto {path}:{line}"],
    key: "editor_arguments",
    property: "editorArguments",
    refused: ['"--goto {line}"', '""', "5"],
  },
  {
    accepted: ['"my-editor"', "my-editor"],
    key: "editor_command",
    property: "editorCommand",
    refused: ['"my editor"', '"bin/edit"', '""', "5"],
  },
  {
    accepted: ['"prune"', "prune"],
    key: "event_retention",
    property: "eventRetention",
    refused: ['"delete"', '""', "true"],
  },
  {
    accepted: ['"off"', "off"],
    key: "headless_approvals",
    property: "headlessApprovals",
    refused: ['"yes"', '""', "false"],
  },
  {
    accepted: ["false", false],
    key: "headroom_enabled",
    property: "headroomEnabled",
    refused: ['"false"', "1"],
  },
  {
    accepted: ['"enabled"', "enabled"],
    key: "host_authority",
    property: "hostAuthority",
    refused: ['"on"', "true"],
  },
  {
    accepted: ["1", 1],
    key: "max_active_sessions",
    property: "maxActiveSessions",
    refused: ["0", "65", "-1", "2.5"],
  },
  {
    accepted: ["0.75", 0.75],
    key: "max_load_per_cpu",
    property: "maxLoadPerCpu",
    refused: ["-0.5", "1000.5", '"1"'],
  },
  {
    accepted: ["25", 25],
    key: "min_disk_free_gib",
    property: "minDiskFreeGib",
    refused: ["-1", "1025", "2.5", "1e30", '"10"'],
  },
  {
    accepted: ["15", 15],
    key: "min_disk_free_percent",
    property: "minDiskFreePercent",
    refused: ["-1", "100.5", '"10"'],
  },
  {
    accepted: ["20.5", 20.5],
    key: "min_memory_available_percent",
    property: "minMemoryAvailablePercent",
    refused: ["-1", "101", "true"],
  },
  {
    accepted: [
      '"https://panel.example.internal"',
      "https://panel.example.internal",
    ],
    key: "panel_origin",
    property: "panelOrigin",
    refused: [
      '"http://panel.example.internal"',
      '"panel.example.internal"',
      '"https://panel.example.internal/panel/"',
      '"https://panel.example.internal?next=1"',
      '"https://panel.example.internal/#code"',
      '"https://owner@panel.example.internal"',
      '"https://panel.example.internal:70000"',
      '"https://"',
      '""',
      "true",
    ],
  },
  {
    accepted: ['"45000-45999"', "45000-45999"],
    key: "port_range",
    property: "portRange",
    refused: [
      '"41000"',
      '"41999-41000"',
      '"1000-1999"',
      '"41000-65536"',
      "41000",
    ],
  },
  {
    accepted: ['"managed"', "managed"],
    key: "secret_store",
    property: "secretStore",
    refused: ['"keychain"', '""', "true"],
  },
  {
    accepted: ["1024", 1024],
    key: "turn_attachment_max_bytes",
    property: "turnAttachmentMaxBytes",
    refused: ["0", "524289", "1.5", '"512"'],
  },
  {
    accepted: ["image/png,text/html", "image/png,text/html"],
    key: "turn_attachment_types",
    property: "turnAttachmentTypes",
    refused: ['"image/svg"', '"image/png,application/pdf"', '" , "', '""', "5"],
  },
  {
    accepted: ["35", 35],
    key: "warn_memory_available_percent",
    property: "warnMemoryAvailablePercent",
    refused: ["-1", "100.1", '"20"'],
  },
];
