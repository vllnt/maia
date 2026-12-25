import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  makeStorageIncompatibleError,
} from "../../runtime/errors/index.js";
import {
  migrationEightSql,
  migrationFiveSql,
  migrationFourSql,
  migrationOneSql,
  migrationSevenSql,
  migrationSixSql,
  migrationThreeSql,
  migrationTwoSql,
} from "../migrations/v001-v008/index.js";
import {
  migrationEighteenSql,
  migrationElevenSql,
  migrationFifteenSql,
  migrationFourteenFreshSql,
  migrationFourteenSql,
  migrationNineSql,
  migrationNineteenSql,
  migrationSeventeenSql,
  migrationSixteenSql,
  migrationTenSql,
  migrationThirteenSql,
  migrationTwelveSql,
} from "../migrations/v009-v019/index.js";
import {
  migrationTwentyEightSql,
  migrationTwentyFiveSql,
  migrationTwentyFourSql,
  migrationTwentyNineSql,
  migrationTwentyOneSql,
  migrationTwentySevenSql,
  migrationTwentySixSql,
  migrationTwentySql,
  migrationTwentyThreeSql,
  migrationTwentyTwoSql,
} from "../migrations/v020-v029/index.js";
import {
  migrationThirtyEightSql,
  migrationThirtyFiveSql,
  migrationThirtyFourSql,
  migrationThirtyNineSql,
  migrationThirtyOneSql,
  migrationThirtySevenSql,
  migrationThirtySixSql,
  migrationThirtySql,
  migrationThirtyThreeSql,
  migrationThirtyTwoSql,
} from "../migrations/v030-v039/index.js";
import {
  migrationFortyEightSql,
  migrationFortyFiveSql,
  migrationFortyFourSql,
  migrationFortyNineSql,
  migrationFortyOneSql,
  migrationFortySevenSql,
  migrationFortySixSql,
  migrationFortySql,
  migrationFortyThreeSql,
  migrationFortyTwoSql,
} from "../migrations/v040-v049/index.js";
import {
  migrationFiftyEightSql,
  migrationFiftyFiveSql,
  migrationFiftyFourSql,
  migrationFiftyNineSql,
  migrationFiftyOneSql,
  migrationFiftySevenSql,
  migrationFiftySixSql,
  migrationFiftySql,
  migrationFiftyThreeSql,
  migrationFiftyTwoSql,
} from "../migrations/v050-v059/index.js";
import {
  migrationSixtyEightSql,
  migrationSixtyFiveSql,
  migrationSixtyFourSql,
  migrationSixtyNineSql,
  migrationSixtyOneSql,
  migrationSixtySevenSql,
  migrationSixtySixSql,
  migrationSixtySql,
  migrationSixtyThreeSql,
  migrationSixtyTwoSql,
  runEventJournalMigration,
} from "../migrations/v060-v069/index.js";
import {
  migrationSeventyEightSql,
  migrationSeventyFiveSql,
  migrationSeventyFourSql,
  migrationSeventyNineSql,
  migrationSeventyOneSql,
  migrationSeventySevenSql,
  migrationSeventySixSql,
  migrationSeventySql,
  migrationSeventyThreeSql,
  migrationSeventyTwoSql,
  runSessionActivityMigration,
} from "../migrations/v070-v079/index.js";
import {
  migrationEightyEightSql,
  migrationEightyFiveSql,
  migrationEightyFourSql,
  migrationEightyNineSql,
  migrationEightyOneSql,
  migrationEightySevenSql,
  migrationEightySixSql,
  migrationEightySql,
  migrationEightyThreeSql,
  migrationEightyTwoSql,
} from "../migrations/v080-v089/index.js";
import {
  migrationNinetyEightSql,
  migrationNinetyFiveSql,
  migrationNinetyFourSql,
  migrationNinetyNineSql,
  migrationNinetyOneSql,
  migrationNinetySevenSql,
  migrationNinetySixSql,
  migrationNinetySql,
  migrationNinetyThreeSql,
  migrationNinetyTwoSql,
} from "../migrations/v090-v099/index.js";
import {
  migrationOneHundredEightSql,
  migrationOneHundredFiveSql,
  migrationOneHundredFourSql,
  migrationOneHundredNineSql,
  migrationOneHundredOneSql,
  migrationOneHundredSevenSql,
  migrationOneHundredSixSql,
  migrationOneHundredSql,
  migrationOneHundredThreeSql,
  migrationOneHundredTwoSql,
} from "../migrations/v100-v109/index.js";
import {
  migrationOneHundredEighteenSql,
  migrationOneHundredElevenSql,
  migrationOneHundredFifteenSql,
  migrationOneHundredFourteenSql,
  migrationOneHundredNineteenSql,
  migrationOneHundredSeventeenSql,
  migrationOneHundredSixteenSql,
  migrationOneHundredTenSql,
  migrationOneHundredThirteenSql,
  migrationOneHundredTwelveSql,
} from "../migrations/v110-v119/index.js";
import {
  migrationOneHundredTwentyEightSql,
  migrationOneHundredTwentyFiveSql,
  migrationOneHundredTwentyFourSql,
  migrationOneHundredTwentyNineSql,
  migrationOneHundredTwentyOneSql,
  migrationOneHundredTwentySevenSql,
  migrationOneHundredTwentySixSql,
  migrationOneHundredTwentySql,
  migrationOneHundredTwentyThreeSql,
  migrationOneHundredTwentyTwoSql,
} from "../migrations/v120-v129/index.js";
import {
  migrationOneHundredThirtyEightSql,
  migrationOneHundredThirtyFiveSql,
  migrationOneHundredThirtyFourSql,
  migrationOneHundredThirtyNineSql,
  migrationOneHundredThirtyOneSql,
  migrationOneHundredThirtySevenSql,
  migrationOneHundredThirtySixSql,
  migrationOneHundredThirtySql,
  migrationOneHundredThirtyThreeSql,
  migrationOneHundredThirtyTwoSql,
} from "../migrations/v130-v139/index.js";
import {
  migrationOneHundredFortyEightSql,
  migrationOneHundredFortyFiveSql,
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySevenSql,
  migrationOneHundredFortySixSql,
  migrationOneHundredFortySql,
  migrationOneHundredFortyThreeSql,
  migrationOneHundredFortyTwoSql,
} from "../migrations/v140-v149/index.js";
import {
  migrationOneHundredFiftyEightSql,
  migrationOneHundredFiftyFiveSql,
  migrationOneHundredFiftyFourSql,
  migrationOneHundredFiftyNineSql,
  migrationOneHundredFiftyOneSql,
  migrationOneHundredFiftySevenSql,
  migrationOneHundredFiftySixSql,
  migrationOneHundredFiftySql,
  migrationOneHundredFiftyThreeSql,
  migrationOneHundredFiftyTwoSql,
} from "../migrations/v150-v159/index.js";
import { migrationOneHundredSixtySql } from "../migrations/v160-v169/index.js";

import { sqlitePolicy } from "./policy.js";

type Migration = {
  readonly checksum: string;
  readonly name: string;
  /** Applies the SQL in place of a plain exec; a throw rolls the batch back. */
  readonly run?: (
    database: DatabaseSync,
    sql: string,
    appliedAt: string,
  ) => void;
  readonly sql: string;
  readonly version: number;
};

const migrationChecksum = (sql: string): string =>
  createHash("sha256").update(sql).digest("hex");

const migrations: readonly Migration[] = [
  {
    checksum: migrationChecksum(migrationOneSql),
    name: "command-event-journal",
    sql: migrationOneSql,
    version: 1,
  },
  {
    checksum: migrationChecksum(migrationTwoSql),
    name: "configuration-snapshots",
    sql: migrationTwoSql,
    version: 2,
  },
  {
    checksum: migrationChecksum(migrationThreeSql),
    name: "project-workspace-registry",
    sql: migrationThreeSql,
    version: 3,
  },
  {
    checksum: migrationChecksum(migrationFourSql),
    name: "durable-session-ledger",
    sql: migrationFourSql,
    version: 4,
  },
  {
    checksum: migrationChecksum(migrationFiveSql),
    name: "codex-session-activation",
    sql: migrationFiveSql,
    version: 5,
  },
  {
    checksum: migrationChecksum(migrationSixSql),
    name: "durable-session-turns",
    sql: migrationSixSql,
    version: 6,
  },
  {
    checksum: migrationChecksum(migrationSevenSql),
    name: "durable-terminal-contract",
    sql: migrationSevenSql,
    version: 7,
  },
  {
    checksum: migrationChecksum(migrationEightSql),
    name: "local-v1-orchestration",
    sql: migrationEightSql,
    version: 8,
  },
  {
    checksum: migrationChecksum(migrationNineSql),
    name: "durable-live-terminal-authority",
    sql: migrationNineSql,
    version: 9,
  },
  {
    checksum: migrationChecksum(migrationTenSql),
    name: "command-receipt-recent-indexes",
    sql: migrationTenSql,
    version: 10,
  },
  {
    checksum: migrationChecksum(migrationElevenSql),
    name: "integration-authorization-and-permits",
    sql: migrationElevenSql,
    version: 11,
  },
  {
    checksum: migrationChecksum(migrationTwelveSql),
    name: "neutral-execution-selection",
    sql: migrationTwelveSql,
    version: 12,
  },
  {
    checksum: migrationChecksum(migrationThirteenSql),
    name: "pi-rpc-authorization",
    sql: migrationThirteenSql,
    version: 13,
  },
  {
    checksum: migrationChecksum(migrationFourteenSql),
    name: "pi-rpc-session-authority",
    sql: migrationFourteenSql,
    version: 14,
  },
  {
    checksum: migrationChecksum(migrationFifteenSql),
    name: "execution-instance-folder-bind",
    sql: migrationFifteenSql,
    version: 15,
  },
  {
    checksum: migrationChecksum(migrationSixteenSql),
    name: "execution-command-operation",
    sql: migrationSixteenSql,
    version: 16,
  },
  {
    checksum: migrationChecksum(migrationSeventeenSql),
    name: "execution-file-read-operation",
    sql: migrationSeventeenSql,
    version: 17,
  },
  {
    checksum: migrationChecksum(migrationEighteenSql),
    name: "invocation-session-attachment",
    sql: migrationEighteenSql,
    version: 18,
  },
  {
    checksum: migrationChecksum(migrationNineteenSql),
    name: "session-mailbox",
    sql: migrationNineteenSql,
    version: 19,
  },
  {
    checksum: migrationChecksum(migrationTwentySql),
    name: "initial-execution-placement",
    sql: migrationTwentySql,
    version: 20,
  },
  {
    checksum: migrationChecksum(migrationTwentyOneSql),
    name: "local-worktree-ledger",
    sql: migrationTwentyOneSql,
    version: 21,
  },
  {
    checksum: migrationChecksum(migrationTwentyTwoSql),
    name: "local-safe-point-relocation",
    sql: migrationTwentyTwoSql,
    version: 22,
  },
  {
    checksum: migrationChecksum(migrationTwentyThreeSql),
    name: "provider-credential-lease-authority",
    sql: migrationTwentyThreeSql,
    version: 23,
  },
  {
    checksum: migrationChecksum(migrationTwentyFourSql),
    name: "managed-pi-provider-selection",
    sql: migrationTwentyFourSql,
    version: 24,
  },
  {
    checksum: migrationChecksum(migrationTwentyFiveSql),
    name: "multi-project-workspace-context",
    sql: migrationTwentyFiveSql,
    version: 25,
  },
  {
    checksum: migrationChecksum(migrationTwentySixSql),
    name: "voice-pi-relay-lifecycle",
    sql: migrationTwentySixSql,
    version: 26,
  },
  {
    checksum: migrationChecksum(migrationTwentySevenSql),
    name: "voice-pi-relay-runtime-session-identity",
    sql: migrationTwentySevenSql,
    version: 27,
  },
  {
    checksum: migrationChecksum(migrationTwentyEightSql),
    name: "voice-pi-relay-preview-proof",
    sql: migrationTwentyEightSql,
    version: 28,
  },
  {
    checksum: migrationChecksum(migrationTwentyNineSql),
    name: "fixed-pi-session-writes",
    sql: migrationTwentyNineSql,
    version: 29,
  },
  {
    checksum: migrationChecksum(migrationThirtySql),
    name: "managed-voice-turn-preview-binding",
    sql: migrationThirtySql,
    version: 30,
  },
  {
    checksum: migrationChecksum(migrationThirtyOneSql),
    name: "immutable-session-agent-definitions",
    sql: migrationThirtyOneSql,
    version: 31,
  },
  {
    checksum: migrationChecksum(migrationThirtyTwoSql),
    name: "session-agent-permission-grants",
    sql: migrationThirtyTwoSql,
    version: 32,
  },
  {
    checksum: migrationChecksum(migrationThirtyThreeSql),
    name: "project-context-notes",
    sql: migrationThirtyThreeSql,
    version: 33,
  },
  {
    checksum: migrationChecksum(migrationThirtyFourSql),
    name: "session-spawns",
    sql: migrationThirtyFourSql,
    version: 34,
  },
  {
    checksum: migrationChecksum(migrationThirtyFiveSql),
    name: "workspace-containers",
    sql: migrationThirtyFiveSql,
    version: 35,
  },
  {
    checksum: migrationChecksum(migrationThirtySixSql),
    name: "project-metadata-previews",
    sql: migrationThirtySixSql,
    version: 36,
  },
  {
    checksum: migrationChecksum(migrationThirtySevenSql),
    name: "record-only-external-interactions",
    sql: migrationThirtySevenSql,
    version: 37,
  },
  {
    checksum: migrationChecksum(migrationThirtyEightSql),
    name: "vendor-executor-connections",
    sql: migrationThirtyEightSql,
    version: 38,
  },
  {
    checksum: migrationChecksum(migrationThirtyNineSql),
    name: "vendor-executor-session-bindings",
    sql: migrationThirtyNineSql,
    version: 39,
  },
  {
    checksum: migrationChecksum(migrationFortySql),
    name: "vendor-integration-authorizations",
    sql: migrationFortySql,
    version: 40,
  },
  {
    checksum: migrationChecksum(migrationFortyOneSql),
    name: "session-stop-resume",
    sql: migrationFortyOneSql,
    version: 41,
  },
  {
    checksum: migrationChecksum(migrationFortyTwoSql),
    name: "connection-usage",
    sql: migrationFortyTwoSql,
    version: 42,
  },
  {
    checksum: migrationChecksum(migrationFortyThreeSql),
    name: "advisory-leases",
    sql: migrationFortyThreeSql,
    version: 43,
  },
  {
    checksum: migrationChecksum(migrationFortyFourSql),
    name: "emergency-holds",
    sql: migrationFortyFourSql,
    version: 44,
  },
  {
    checksum: migrationChecksum(migrationFortyFiveSql),
    name: "gateway-connections",
    sql: migrationFortyFiveSql,
    version: 45,
  },
  {
    checksum: migrationChecksum(migrationFortySixSql),
    name: "run-ledger",
    sql: migrationFortySixSql,
    version: 46,
  },
  {
    checksum: migrationChecksum(migrationFortySevenSql),
    name: "session-credentials-and-guards",
    sql: migrationFortySevenSql,
    version: 47,
  },
  {
    checksum: migrationChecksum(migrationFortyEightSql),
    name: "session-worktrees",
    sql: migrationFortyEightSql,
    version: 48,
  },
  {
    checksum: migrationChecksum(migrationFortyNineSql),
    name: "session-adoption",
    sql: migrationFortyNineSql,
    version: 49,
  },
  {
    checksum: migrationChecksum(migrationFiftySql),
    name: "session-stream-records",
    sql: migrationFiftySql,
    version: 50,
  },
  {
    checksum: migrationChecksum(migrationFiftyOneSql),
    name: "remote-nodes",
    sql: migrationFiftyOneSql,
    version: 51,
  },
  {
    checksum: migrationChecksum(migrationFiftyTwoSql),
    name: "adoption-previews-only",
    sql: migrationFiftyTwoSql,
    version: 52,
  },
  {
    checksum: migrationChecksum(migrationFiftyThreeSql),
    name: "connection-setup-previews",
    sql: migrationFiftyThreeSql,
    version: 53,
  },
  {
    checksum: migrationChecksum(migrationFiftyFourSql),
    name: "session-approvals",
    sql: migrationFiftyFourSql,
    version: 54,
  },
  {
    checksum: migrationChecksum(migrationFiftyFiveSql),
    name: "session-worker-skills",
    sql: migrationFiftyFiveSql,
    version: 55,
  },
  {
    checksum: migrationChecksum(migrationFiftySixSql),
    name: "runtime-failure-details",
    sql: migrationFiftySixSql,
    version: 56,
  },
  {
    checksum: migrationChecksum(migrationFiftySevenSql),
    name: "permit-containment",
    sql: migrationFiftySevenSql,
    version: 57,
  },
  {
    checksum: migrationChecksum(migrationFiftyEightSql),
    name: "session-titles",
    sql: migrationFiftyEightSql,
    version: 58,
  },
  {
    checksum: migrationChecksum(migrationFiftyNineSql),
    name: "pi-rpc-interpreter-version",
    sql: migrationFiftyNineSql,
    version: 59,
  },
  {
    checksum: migrationChecksum(migrationSixtySql),
    name: "team-workspace-bootstrap",
    sql: migrationSixtySql,
    version: 60,
  },
  {
    checksum: migrationChecksum(migrationSixtyOneSql),
    name: "harness-update-policy",
    sql: migrationSixtyOneSql,
    version: 61,
  },
  {
    checksum: migrationChecksum(migrationSixtyTwoSql),
    name: "session-effort",
    sql: migrationSixtyTwoSql,
    version: 62,
  },
  {
    checksum: migrationChecksum(migrationSixtyThreeSql),
    name: "agent-definitions",
    sql: migrationSixtyThreeSql,
    version: 63,
  },
  {
    checksum: migrationChecksum(migrationSixtyFourSql),
    name: "scheduled-sessions",
    sql: migrationSixtyFourSql,
    version: 64,
  },
  {
    checksum: migrationChecksum(migrationSixtyFiveSql),
    name: "manual-routine-fires",
    sql: migrationSixtyFiveSql,
    version: 65,
  },
  {
    checksum: migrationChecksum(migrationSixtySixSql),
    name: "remote-node-register-previews",
    sql: migrationSixtySixSql,
    version: 66,
  },
  {
    checksum: migrationChecksum(migrationSixtySevenSql),
    name: "terminal-output-in-memory",
    sql: migrationSixtySevenSql,
    version: 67,
  },
  {
    checksum: migrationChecksum(migrationSixtyEightSql),
    name: "connection-access",
    sql: migrationSixtyEightSql,
    version: 68,
  },
  {
    checksum: migrationChecksum(migrationSixtyNineSql),
    name: "event-journal",
    run: runEventJournalMigration,
    sql: migrationSixtyNineSql,
    version: 69,
  },
  {
    checksum: migrationChecksum(migrationSeventySql),
    name: "session-start-directory",
    sql: migrationSeventySql,
    version: 70,
  },
  {
    checksum: migrationChecksum(migrationSeventyOneSql),
    name: "event-journal-node-id",
    sql: migrationSeventyOneSql,
    version: 71,
  },
  {
    checksum: migrationChecksum(migrationSeventyTwoSql),
    name: "receipt-aggregate-revision",
    sql: migrationSeventyTwoSql,
    version: 72,
  },
  {
    checksum: migrationChecksum(migrationSeventyThreeSql),
    name: "event-row-state-columns",
    sql: migrationSeventyThreeSql,
    version: 73,
  },
  {
    checksum: migrationChecksum(migrationSeventyFourSql),
    name: "event-journal-counters",
    sql: migrationSeventyFourSql,
    version: 74,
  },
  {
    checksum: migrationChecksum(migrationSeventyFiveSql),
    name: "connection-session-capacity",
    sql: migrationSeventyFiveSql,
    version: 75,
  },
  {
    checksum: migrationChecksum(migrationSeventySixSql),
    name: "approval-grants",
    sql: migrationSeventySixSql,
    version: 76,
  },
  {
    checksum: migrationChecksum(migrationSeventySevenSql),
    name: "session-activity",
    run: runSessionActivityMigration,
    sql: migrationSeventySevenSql,
    version: 77,
  },
  {
    checksum: migrationChecksum(migrationSeventyEightSql),
    name: "host-authority-sessions",
    sql: migrationSeventyEightSql,
    version: 78,
  },
  {
    checksum: migrationChecksum(migrationSeventyNineSql),
    name: "session-labels",
    sql: migrationSeventyNineSql,
    version: 79,
  },
  {
    checksum: migrationChecksum(migrationEightySql),
    name: "session-archived-at",
    sql: migrationEightySql,
    version: 80,
  },
  {
    checksum: migrationChecksum(migrationEightyOneSql),
    name: "session-status",
    run: runSessionActivityMigration,
    sql: migrationEightyOneSql,
    version: 81,
  },
  {
    checksum: migrationChecksum(migrationEightyTwoSql),
    name: "webhooks",
    sql: migrationEightyTwoSql,
    version: 82,
  },
  {
    checksum: migrationChecksum(migrationEightyThreeSql),
    name: "turn-signal",
    sql: migrationEightyThreeSql,
    version: 83,
  },
  {
    checksum: migrationChecksum(migrationEightyFourSql),
    name: "routine-agent",
    sql: migrationEightyFourSql,
    version: 84,
  },
  {
    checksum: migrationChecksum(migrationEightyFiveSql),
    name: "routine-continue",
    sql: migrationEightyFiveSql,
    version: 85,
  },
  {
    checksum: migrationChecksum(migrationEightySixSql),
    name: "executor-binding-id",
    sql: migrationEightySixSql,
    version: 86,
  },
  {
    checksum: migrationChecksum(migrationEightySevenSql),
    name: "agent-work-board",
    sql: migrationEightySevenSql,
    version: 87,
  },
  {
    checksum: migrationChecksum(migrationEightyEightSql),
    name: "node-pairings",
    sql: migrationEightyEightSql,
    version: 88,
  },
  {
    checksum: migrationChecksum(migrationEightyNineSql),
    name: "github-pull-requests",
    sql: migrationEightyNineSql,
    version: 89,
  },
  {
    checksum: migrationChecksum(migrationNinetySql),
    name: "session-goals",
    sql: migrationNinetySql,
    version: 90,
  },
  {
    checksum: migrationChecksum(migrationNinetyOneSql),
    name: "gateway-key-reference",
    sql: migrationNinetyOneSql,
    version: 91,
  },
  {
    checksum: migrationChecksum(migrationNinetyTwoSql),
    name: "turn-attachments",
    sql: migrationNinetyTwoSql,
    version: 92,
  },
  {
    checksum: migrationChecksum(migrationNinetyThreeSql),
    name: "routine-triggers",
    sql: migrationNinetyThreeSql,
    version: 93,
  },
  {
    checksum: migrationChecksum(migrationNinetyFourSql),
    name: "routine-event",
    sql: migrationNinetyFourSql,
    version: 94,
  },
  {
    checksum: migrationChecksum(migrationNinetyFiveSql),
    name: "person-inbox",
    sql: migrationNinetyFiveSql,
    version: 95,
  },
  {
    checksum: migrationChecksum(migrationNinetySixSql),
    name: "project-instructions",
    sql: migrationNinetySixSql,
    version: 96,
  },
  {
    checksum: migrationChecksum(migrationNinetySevenSql),
    name: "board-task-claims",
    sql: migrationNinetySevenSql,
    version: 97,
  },
  {
    checksum: migrationChecksum(migrationNinetyEightSql),
    name: "board-task-needs",
    sql: migrationNinetyEightSql,
    version: 98,
  },
  {
    checksum: migrationChecksum(migrationNinetyNineSql),
    name: "project-knowledge",
    sql: migrationNinetyNineSql,
    version: 99,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSql),
    name: "routine-schedule-kinds",
    sql: migrationOneHundredSql,
    version: 100,
  },
  {
    checksum: migrationChecksum(migrationOneHundredOneSql),
    name: "session-delegation",
    sql: migrationOneHundredOneSql,
    version: 101,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwoSql),
    name: "secret-requests",
    sql: migrationOneHundredTwoSql,
    version: 102,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThreeSql),
    name: "session-setup-approvals",
    sql: migrationOneHundredThreeSql,
    version: 103,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFourSql),
    name: "bot-principals",
    sql: migrationOneHundredFourSql,
    version: 104,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiveSql),
    name: "session-spawn-caps",
    sql: migrationOneHundredFiveSql,
    version: 105,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSixSql),
    name: "bot-confirmations",
    sql: migrationOneHundredSixSql,
    version: 106,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSevenSql),
    name: "routine-precheck",
    sql: migrationOneHundredSevenSql,
    version: 107,
  },
  {
    checksum: migrationChecksum(migrationOneHundredEightSql),
    name: "session-goal-dod",
    sql: migrationOneHundredEightSql,
    version: 108,
  },
  {
    checksum: migrationChecksum(migrationOneHundredNineSql),
    name: "session-drift-states",
    sql: migrationOneHundredNineSql,
    version: 109,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTenSql),
    name: "session-remote-children",
    sql: migrationOneHundredTenSql,
    version: 110,
  },
  {
    checksum: migrationChecksum(migrationOneHundredElevenSql),
    name: "inbox-goal-drift",
    sql: migrationOneHundredElevenSql,
    version: 111,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwelveSql),
    name: "session-pause-marker",
    sql: migrationOneHundredTwelveSql,
    version: 112,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirteenSql),
    name: "integration-permit-owner-kind-bound",
    sql: migrationOneHundredThirteenSql,
    version: 113,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFourteenSql),
    name: "drift-silent-turn-rule",
    sql: migrationOneHundredFourteenSql,
    version: 114,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFifteenSql),
    name: "routine-definition-edit",
    sql: migrationOneHundredFifteenSql,
    version: 115,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSixteenSql),
    name: "session-claim-writer-and-detachment",
    sql: migrationOneHundredSixteenSql,
    version: 116,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSeventeenSql),
    name: "integration-pi-executors",
    sql: migrationOneHundredSeventeenSql,
    version: 117,
  },
  {
    checksum: migrationChecksum(migrationOneHundredEighteenSql),
    name: "pr-links-through-the-host",
    sql: migrationOneHundredEighteenSql,
    version: 118,
  },
  {
    checksum: migrationChecksum(migrationOneHundredNineteenSql),
    name: "vendor-session-model",
    sql: migrationOneHundredNineteenSql,
    version: 119,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentySql),
    name: "integration-acp-executors",
    sql: migrationOneHundredTwentySql,
    version: 120,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyOneSql),
    name: "connection-endpoint-host",
    sql: migrationOneHundredTwentyOneSql,
    version: 121,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyTwoSql),
    name: "session-parent-wakes",
    sql: migrationOneHundredTwentyTwoSql,
    version: 122,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyThreeSql),
    name: "session-child-question-approval-wakes",
    sql: migrationOneHundredTwentyThreeSql,
    version: 123,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyFourSql),
    name: "project-pages",
    sql: migrationOneHundredTwentyFourSql,
    version: 124,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyFiveSql),
    name: "session-remote-child-wakes",
    sql: migrationOneHundredTwentyFiveSql,
    version: 125,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentySixSql),
    name: "event-subscriptions",
    sql: migrationOneHundredTwentySixSql,
    version: 126,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentySevenSql),
    name: "session-synced-skills",
    sql: migrationOneHundredTwentySevenSql,
    version: 127,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyEightSql),
    name: "session-pins",
    sql: migrationOneHundredTwentyEightSql,
    version: 128,
  },
  {
    checksum: migrationChecksum(migrationOneHundredTwentyNineSql),
    name: "session-turn-native-ids",
    sql: migrationOneHundredTwentyNineSql,
    version: 129,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtySql),
    name: "session-search-index",
    sql: migrationOneHundredThirtySql,
    version: 130,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyOneSql),
    name: "pr-unlink",
    sql: migrationOneHundredThirtyOneSql,
    version: 131,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyTwoSql),
    name: "session-worktree-restore",
    sql: migrationOneHundredThirtyTwoSql,
    version: 132,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyThreeSql),
    name: "session-goal-versions",
    sql: migrationOneHundredThirtyThreeSql,
    version: 133,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyFourSql),
    name: "project-guard-browser-network",
    sql: migrationOneHundredThirtyFourSql,
    version: 134,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyFiveSql),
    name: "secret-use-intents",
    sql: migrationOneHundredThirtyFiveSql,
    version: 135,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtySixSql),
    name: "session-executor-settings",
    sql: migrationOneHundredThirtySixSql,
    version: 136,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtySevenSql),
    name: "session-messages-across-workspaces",
    sql: migrationOneHundredThirtySevenSql,
    version: 137,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyEightSql),
    name: "inbox-must-read",
    sql: migrationOneHundredThirtyEightSql,
    version: 138,
  },
  {
    checksum: migrationChecksum(migrationOneHundredThirtyNineSql),
    name: "claude-code-login-owner",
    sql: migrationOneHundredThirtyNineSql,
    version: 139,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortySql),
    name: "mcp-servers-and-session-tool-selections",
    sql: migrationOneHundredFortySql,
    version: 140,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyOneSql),
    name: "session-usage-limit-recovery",
    sql: migrationOneHundredFortyOneSql,
    version: 141,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyTwoSql),
    name: "routine-target-session",
    sql: migrationOneHundredFortyTwoSql,
    version: 142,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyThreeSql),
    name: "session-default-effort",
    sql: migrationOneHundredFortyThreeSql,
    version: 143,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyFourSql),
    name: "turn-usage-record",
    sql: migrationOneHundredFortyFourSql,
    version: 144,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyFiveSql),
    name: "session-triggers",
    sql: migrationOneHundredFortyFiveSql,
    version: 145,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortySixSql),
    name: "editable-session-tool-selections",
    sql: migrationOneHundredFortySixSql,
    version: 146,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortySevenSql),
    name: "turn-resumes",
    sql: migrationOneHundredFortySevenSql,
    version: 147,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyEightSql),
    name: "project-links",
    sql: migrationOneHundredFortyEightSql,
    version: 148,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFortyNineSql),
    name: "session-background-marks",
    sql: migrationOneHundredFortyNineSql,
    version: 149,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftySql),
    name: "session-triage",
    sql: migrationOneHundredFiftySql,
    version: 150,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyOneSql),
    name: "bot-proposal-decision-reason",
    sql: migrationOneHundredFiftyOneSql,
    version: 151,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyTwoSql),
    name: "ship-claims",
    sql: migrationOneHundredFiftyTwoSql,
    version: 152,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyThreeSql),
    name: "project-archive",
    sql: migrationOneHundredFiftyThreeSql,
    version: 153,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyFourSql),
    name: "session-binding-sequence",
    sql: migrationOneHundredFiftyFourSql,
    version: 154,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyFiveSql),
    name: "board-task-model",
    sql: migrationOneHundredFiftyFiveSql,
    version: 155,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftySixSql),
    name: "terminal-cleanup-failure",
    sql: migrationOneHundredFiftySixSql,
    version: 156,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftySevenSql),
    name: "worktree-live-identity",
    sql: migrationOneHundredFiftySevenSql,
    version: 157,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyEightSql),
    name: "webhook-session-running",
    sql: migrationOneHundredFiftyEightSql,
    version: 158,
  },
  {
    checksum: migrationChecksum(migrationOneHundredFiftyNineSql),
    name: "journal-running-sessions",
    sql: migrationOneHundredFiftyNineSql,
    version: 159,
  },
  {
    checksum: migrationChecksum(migrationOneHundredSixtySql),
    name: "pi-rpc-interpreter-24-24-0",
    sql: migrationOneHundredSixtySql,
    version: 160,
  },
];

export const LATEST_SCHEMA_VERSION = migrations.at(-1)?.version ?? 0;

export const schemaTagForVersion = (version: number): string =>
  `maia.node-storage/v${String(version)}`;

const migrationRowSchema = Schema.Struct({
  checksum: Schema.String,
  name: Schema.String,
  version: Schema.Number,
});
const decodeMigrationRow = Schema.decodeUnknownSync(migrationRowSchema);
const schemaTagRowSchema = Schema.Struct({ value: Schema.String });
const decodeSchemaTagRow = Schema.decodeUnknownSync(schemaTagRowSchema);
const numberRowSchema = Schema.Record(Schema.String, Schema.Number);
const decodeNumberRow = Schema.decodeUnknownSync(numberRowSchema);
const stringRowSchema = Schema.Record(Schema.String, Schema.String);
const decodeStringRow = Schema.decodeUnknownSync(stringRowSchema);

export const readPragmaNumber = (
  database: DatabaseSync,
  sql: string,
): number => {
  const value = Object.values(decodeNumberRow(database.prepare(sql).get()))[0];
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new TypeError("SQLite returned an invalid numeric pragma.");
  }
  return value;
};

export const readPragmaString = (
  database: DatabaseSync,
  sql: string,
): string => {
  const value = Object.values(decodeStringRow(database.prepare(sql).get()))[0];
  if (value === undefined) {
    throw new TypeError("SQLite returned an invalid string pragma.");
  }
  return value;
};

export const verifyIntegrity = (database: DatabaseSync): void => {
  if (
    readPragmaString(database, "PRAGMA quick_check(1)") !== "ok" ||
    database.prepare("PRAGMA foreign_key_check").get() !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database failed its integrity check.",
    );
  }
};

const configureSecurityPragmas = (database: DatabaseSync): void => {
  database.enableLoadExtension(false);
  database.enableDefensive(true);
  database.exec(`
    PRAGMA busy_timeout = ${String(sqlitePolicy.busyTimeoutMs)};
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA journal_size_limit = ${String(sqlitePolicy.maximumWalBytes)};
    PRAGMA synchronous = FULL;
    PRAGMA temp_store = MEMORY;
    PRAGMA trusted_schema = OFF;
    PRAGMA wal_autocheckpoint = 1000;
  `);
};

const requireCompatibleApplicationId = (database: DatabaseSync): number => {
  const applicationId = readPragmaNumber(database, "PRAGMA application_id");
  if (applicationId !== 0 && applicationId !== sqlitePolicy.applicationId) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The database file belongs to a different application.",
    );
  }
  return applicationId;
};

const initializeApplicationId = (
  database: DatabaseSync,
  applicationId: number,
): void => {
  if (applicationId === sqlitePolicy.applicationId) return;
  database.exec(
    `PRAGMA application_id = ${String(sqlitePolicy.applicationId)}`,
  );
};

const verifyInitializedApplicationId = (database: DatabaseSync): void => {
  if (
    readPragmaNumber(database, "PRAGMA application_id") !==
    sqlitePolicy.applicationId
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database application identifier was not persisted.",
    );
  }
};

const enforcePageLimit = (database: DatabaseSync): void => {
  const pageSize = readPragmaNumber(database, "PRAGMA page_size");
  if (pageSize < 512 || pageSize > sqlitePolicy.maximumPageBytes) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database uses an unsupported page size.",
    );
  }
  const maximumPages = Math.floor(sqlitePolicy.maximumDatabaseBytes / pageSize);
  database.exec(`PRAGMA max_page_count = ${String(maximumPages)}`);
};

export const configureDatabase = (database: DatabaseSync): void => {
  configureSecurityPragmas(database);
  requireCompatibleApplicationId(database);
  enforcePageLimit(database);
};

export type MigrationRow = typeof migrationRowSchema.Type;

const migrationMatches = (
  row: MigrationRow,
  expected: Migration | undefined,
): boolean =>
  row.version === expected?.version &&
  row.name === expected?.name &&
  row.checksum === expected?.checksum;

export const readMigrationRows = (
  database: DatabaseSync,
): readonly MigrationRow[] =>
  database
    .prepare(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    )
    .all()
    .map((row) => decodeMigrationRow(row));

/**
 * Whether `rows` match the migrations this executable applies up to
 * `version`: the same versions, names and checksums, with none missing or extra.
 */
export const migrationHistoryMatches = (
  rows: readonly MigrationRow[],
  version: number,
): boolean => {
  const expected = migrations.filter(
    (migration) => migration.version <= version,
  );
  return (
    rows.length === expected.length &&
    rows.every((row, index) => migrationMatches(row, expected[index]))
  );
};

const verifyAppliedMigrations = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  if (!migrationHistoryMatches(readMigrationRows(database), targetVersion)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database migration history does not match this executable.",
    );
  }
};

type MigrationWrite = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly freshFourteenEligible: boolean;
  readonly insert: ReturnType<DatabaseSync["prepare"]>;
  readonly writeSchemaTag: ReturnType<DatabaseSync["prepare"]>;
};

const migrationFourteenSourceTablesAreEmpty = (
  database: DatabaseSync,
): boolean =>
  [
    'SELECT 1 FROM "sessions" LIMIT 1',
    'SELECT 1 FROM "session_runtime_activations" LIMIT 1',
    'SELECT 1 FROM "session_turns" LIMIT 1',
    'SELECT 1 FROM "pi_rpc_authorization_permits" LIMIT 1',
  ].every((sql) => database.prepare(sql).get() === undefined);

const migrationSqlForWrite = (
  write: MigrationWrite,
  migration: Migration,
): string =>
  migration.version === 14 &&
  write.freshFourteenEligible &&
  write.database.isTransaction &&
  migrationFourteenSourceTablesAreEmpty(write.database)
    ? migrationFourteenFreshSql
    : migration.sql;

const applyOneMigration = (
  write: MigrationWrite,
  migration: Migration,
): void => {
  const sql = migrationSqlForWrite(write, migration);
  if (migration.run === undefined) write.database.exec(sql);
  else migration.run(write.database, sql, write.appliedAt);
  write.insert.run(
    migration.version,
    migration.name,
    migration.checksum,
    write.appliedAt,
  );
  write.writeSchemaTag.run(schemaTagForVersion(migration.version));
  write.database.exec(`PRAGMA user_version = ${String(migration.version)}`);
  write.afterMigration?.(migration.version);
};

const ensureMigrationInfrastructure = (database: DatabaseSync): void => {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    name TEXT UNIQUE NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS storage_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`);
};

export const readSchemaTag = (database: DatabaseSync): string | undefined => {
  const row = database
    .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
    .get();
  return row === undefined ? undefined : decodeSchemaTagRow(row).value;
};

const verifySchemaTag = (
  database: DatabaseSync,
  schemaVersion: number,
): void => {
  const actual = readSchemaTag(database);
  const expected =
    schemaVersion === 0 ? undefined : schemaTagForVersion(schemaVersion);
  if (actual !== expected) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database schema tag does not match its numeric version.",
    );
  }
};

const requireSupportedVersion = (
  database: DatabaseSync,
  targetVersion: number,
): number => {
  const current = readPragmaNumber(database, "PRAGMA user_version");
  if (current > targetVersion) {
    throw makeStorageIncompatibleError({
      databaseSchemaVersion: current,
      reason: "newer",
      supportedSchemaVersion: targetVersion,
    });
  }
  return current;
};

const makeMigrationWrite = (
  input: MigrationBatchInput,
  freshFourteenEligible: boolean,
): MigrationWrite => ({
  ...(input.afterMigration === undefined
    ? {}
    : { afterMigration: input.afterMigration }),
  appliedAt: input.appliedAt,
  database: input.database,
  freshFourteenEligible,
  insert: input.database.prepare(
    "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
  ),
  writeSchemaTag: input.database.prepare(
    "INSERT INTO storage_metadata(key, value) VALUES ('schema_tag', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ),
});

const applyPendingMigrations = (
  write: MigrationWrite,
  currentVersion: number,
  targetVersion: number,
): void => {
  migrations
    .filter(
      ({ version }) => version > currentVersion && version <= targetVersion,
    )
    .forEach((migration) => {
      applyOneMigration(write, migration);
    });
};

const applyPendingMigrationState = (
  input: MigrationBatchInput,
  currentVersion: number,
  freshFourteenEligible: boolean,
): void => {
  ensureMigrationInfrastructure(input.database);
  verifyAppliedMigrations(input.database, currentVersion);
  verifySchemaTag(input.database, currentVersion);
  applyPendingMigrations(
    makeMigrationWrite(input, freshFourteenEligible),
    currentVersion,
    input.targetVersion,
  );
};

type MigrationBatchInput = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly targetVersion: number;
};

const isFreshV14Eligible = (input: {
  readonly applicationId: number;
  readonly currentVersion: number;
  readonly database: DatabaseSync;
}): boolean =>
  input.currentVersion === 0 &&
  input.applicationId === 0 &&
  !input.database.isTransaction &&
  input.database
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
    )
    .get() === undefined;

/** Whether a scrubbing migration's rewrite or backup scrub has yet to finish. */
export const isScrubPending = (database: DatabaseSync): boolean =>
  database
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'storage_scrub_pending'")
    .get() !== undefined;

/**
 * Rewrites the database while a migration's retry marker exists. The Node main open calls it; other callers apply migrations and never rewrite or contend, so no freed
 * page keeps the content it dropped once the next checkpoint moves the
 * rewritten pages into the main file. `VACUUM` cannot run inside the
 * migration transaction, so a crash or failure after the commit leaves the
 * marker, and the next start repeats the rewrite. A database created fresh
 * rewrites once, so every route reaches the same schema.
 */
export const rewriteIfScrubPending = (database: DatabaseSync): void => {
  if (isScrubPending(database)) database.exec("VACUUM");
};

/** Ends the retry marker once the rewrite and the backup scrub both finished. */
export const finishScrub = (database: DatabaseSync): void => {
  database.exec("DROP TABLE IF EXISTS storage_scrub_pending");
};

const verifyCurrentSchema = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  verifyAppliedMigrations(database, targetVersion);
  verifySchemaTag(database, targetVersion);
};

const verifyForeignKeysIfEnabled = (database: DatabaseSync): void => {
  if (
    readPragmaNumber(database, "PRAGMA foreign_keys") === 1 &&
    database.prepare("PRAGMA foreign_key_check").get() !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database failed its foreign key check.",
    );
  }
};

const applyMigrationBatch = (input: MigrationBatchInput): void => {
  const { database, targetVersion } = input;
  const currentVersion = requireSupportedVersion(database, targetVersion);
  const applicationId = requireCompatibleApplicationId(database);
  const eligibility = { applicationId, currentVersion, database };
  const freshFourteenEligible = isFreshV14Eligible(eligibility);
  if (
    currentVersion === targetVersion &&
    applicationId === sqlitePolicy.applicationId
  ) {
    verifyCurrentSchema(database, targetVersion);
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    initializeApplicationId(database, applicationId);
    if (currentVersion !== targetVersion) {
      applyPendingMigrationState(input, currentVersion, freshFourteenEligible);
    }
    verifyAppliedMigrations(database, targetVersion);
    verifySchemaTag(database, targetVersion);
    verifyInitializedApplicationId(database);
    verifyForeignKeysIfEnabled(database);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const applyMigrations = (
  database: DatabaseSync,
  targetVersion: number,
  appliedAt: string,
): void => {
  applyMigrationBatch({ appliedAt, database, targetVersion });
};

export const migrationInternals = {
  applyMigrationBatch,
  migrations,
} as const;
