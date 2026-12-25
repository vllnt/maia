import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { migrationChecksum, registeredMigrations } from "./index.js";
import { migrationsV001ToV039 } from "./v001-v039.js";
import { migrationsV040ToV079 } from "./v040-v079.js";
import { migrationsV080ToV119 } from "./v080-v119.js";
import { migrationsV120ToV159 } from "./v120-v159.js";
import { migrationsV160ToV199 } from "./v160-v199.js";

const ranges = [
  { first: 1, last: 39, list: migrationsV001ToV039 },
  { first: 40, last: 79, list: migrationsV040ToV079 },
  { first: 80, last: 119, list: migrationsV080ToV119 },
  { first: 120, last: 159, list: migrationsV120ToV159 },
  { first: 160, last: 160, list: migrationsV160ToV199 },
] as const;

const versionsFrom = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

describe("the migration registry", () => {
  it("lists every version once, from 1 up, with no gap", () => {
    expect(registeredMigrations.map(({ version }) => version)).toStrictEqual(
      versionsFrom(1, registeredMigrations.length),
    );
  });

  it("keeps each range file to its own versions, in order", () => {
    expect(
      ranges.map(({ list }) => list.map(({ version }) => version)),
    ).toStrictEqual(ranges.map(({ first, last }) => versionsFrom(first, last)));
    expect(registeredMigrations).toStrictEqual(
      ranges.flatMap(({ list }) => list),
    );
  });

  it("records each migration's checksum as the SHA-256 of its SQL", () => {
    expect(
      registeredMigrations.filter(
        ({ checksum, sql }) => checksum !== sha256(sql),
      ),
    ).toStrictEqual([]);
    expect(migrationChecksum("")).toBe(sha256(""));
  });

  it("names each migration once", () => {
    const names = registeredMigrations.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
  });
});
