import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  migrationEightSql,
  migrationFiveSql,
  migrationFourSql,
  migrationOneSql,
  migrationSevenSql,
  migrationSixSql,
  migrationThreeSql,
  migrationTwoSql,
} from "./index.js";

/*
 * Every Node stores each applied migration's checksum and refuses a database
 * whose history no longer matches, so these SQL texts never change. The pins
 * hold the checksums of the texts as the registry first held them inline.
 */
const pinned: readonly (readonly [number, string, string])[] = [
  [
    1,
    migrationOneSql,
    "bf17987d747652c43f5ee160995183a82bde6d79880fa00528dad570b2a16b13",
  ],
  [
    2,
    migrationTwoSql,
    "53650b8756b7cf25c97f5b3fcf8a1c3d831244e249869fe7a74043ef0a3c5bf2",
  ],
  [
    3,
    migrationThreeSql,
    "ce95f5936fb8bbc7f29ccd83823156ad5504a355fc12be7803a606722cc778eb",
  ],
  [
    4,
    migrationFourSql,
    "39fd0fd6ab87766e9a3f74413e42937383050a6b5589154f57766de93fd62136",
  ],
  [
    5,
    migrationFiveSql,
    "48cdb2b7934af8b54c6e83a5e5a29b5f36f08f43b7214fcc246cdb584ac8966f",
  ],
  [
    6,
    migrationSixSql,
    "a8b133d7fc7976a908913166042e387b3c234b1818d9d2980bc263a0bd2befbd",
  ],
  [
    7,
    migrationSevenSql,
    "53a952b0c101e005a6e55057a465fe50b2d41f82fe7953acc882ae5fbe1edbb7",
  ],
  [
    8,
    migrationEightSql,
    "a8a5c255a81470a17ac3d9592bd31a55a6134dbd4efccbb623e67444b7d27fae",
  ],
];

describe("migrations 1 to 8", () => {
  it.each(pinned)("keeps migration %i's SQL as applied", (_, sql, checksum) => {
    expect(createHash("sha256").update(sql).digest("hex")).toBe(checksum);
  });
});
