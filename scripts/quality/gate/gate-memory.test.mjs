import assert from "node:assert/strict";
import test from "node:test";

import { assertMemoryFloor, parseMemAvailable } from "./gate-memory.mjs";

const gigabyte = 1024 ** 3;
const floorVariable = "MAIA_GATE_MIN_AVAILABLE_GB";

/** An injected reading, so no test depends on this host's memory. @param {number} gigabytes */
const reading = (gigabytes) => () => gigabytes * gigabyte;

/** A host whose meminfo has no MemAvailable line gives no reading. */
const unreadable = () => parseMemAvailable("");

/**
 * The gate's memory check against an injected reading.
 * @param {() => number | undefined} read @param {Readonly<NodeJS.ProcessEnv>} [environment]
 */
const check = (read, environment = {}) => {
  assertMemoryFloor({ environment, read });
};

void test("refuses to start below the 8 GB floor and shows both numbers", () => {
  assert.throws(
    () => {
      check(reading(7));
    },
    {
      message:
        "7.0 GB available, the gate needs 8 GB; set MAIA_GATE_MIN_AVAILABLE_GB=0 to override.",
    },
  );
});

void test("starts at or above the floor", () => {
  assert.doesNotThrow(() => {
    check(reading(9));
  });
  assert.doesNotThrow(() => {
    check(reading(8));
  });
});

void test("rounds the reading down so it never prints as the floor", () => {
  assert.throws(
    () => {
      check(() => 8 * gigabyte - 1);
    },
    { message: /^7\.9 GB available, the gate needs 8 GB;/u },
  );
});

void test("MAIA_GATE_MIN_AVAILABLE_GB sets the floor", () => {
  assert.throws(
    () => {
      check(reading(9), { [floorVariable]: "12" });
    },
    { message: /^9\.0 GB available, the gate needs 12 GB;/u },
  );
  assert.doesNotThrow(() => {
    check(reading(7), { [floorVariable]: "6.5" });
  });
  [undefined, "", "  "].forEach((unset) => {
    assert.throws(
      () => {
        check(reading(7), { [floorVariable]: unset });
      },
      { message: /the gate needs 8 GB;/u },
    );
  });
});

void test("MAIA_GATE_MIN_AVAILABLE_GB=0 starts at 7 GB without taking a reading", () => {
  assert.doesNotThrow(() => {
    check(reading(7), { [floorVariable]: "0" });
  });
  assert.doesNotThrow(() => {
    check(
      () => {
        throw new Error("The gate must not read the memory.");
      },
      { [floorVariable]: "0" },
    );
  });
});

void test("a missing reading refuses, and a floor of 0 still starts", () => {
  assert.throws(
    () => {
      check(unreadable);
    },
    {
      message:
        "The gate cannot read this host's available memory, so it cannot confirm the 8 GB it needs; set MAIA_GATE_MIN_AVAILABLE_GB=0 to override.",
    },
  );
  assert.doesNotThrow(() => {
    check(unreadable, { [floorVariable]: "0" });
  });
});

void test("rejects a floor that is not a number of GB", () => {
  ["abc", "-2", "8 GB", "0x10", "1e3", "."].forEach((value) => {
    assert.throws(
      () => {
        check(reading(9), { [floorVariable]: value });
      },
      {
        message: `${floorVariable} must be a number of GB, 0 or more; got "${value}".`,
      },
    );
  });
});

void test("reads MemAvailable from /proc/meminfo text", () => {
  const meminfo =
    "MemTotal:       32768000 kB\nMemFree:         1024000 kB\nMemAvailable:   25689808 kB\nBuffers:          100000 kB\n";
  assert.equal(parseMemAvailable(meminfo), 25_689_808 * 1024);
  assert.equal(parseMemAvailable("MemTotal:       32768000 kB\n"), undefined);
  assert.equal(parseMemAvailable(""), undefined);
});
