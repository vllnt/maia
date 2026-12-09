import { MAX_SESSION_BACKGROUND_JOBS } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  backgroundJobId,
  backgroundJobLabel,
  BackgroundJobs,
} from "./background.js";

const tracker = () => {
  let now = 1000;
  let changes = 0;
  const jobs = new BackgroundJobs(
    () => {
      changes += 1;
    },
    () => now,
  );
  return {
    advance: (ms: number) => {
      now += ms;
    },
    changes: () => changes,
    jobs,
  };
};

describe("background job tracker", () => {
  it("lists running jobs oldest first, then ended ones newest first", () => {
    const { advance, jobs } = tracker();
    jobs.sink.started({ kind: "shell", label: "sleep 60", nativeId: "task_a" });
    advance(10);
    jobs.sink.started({ kind: "monitor", label: "watch", nativeId: "task_b" });
    advance(10);
    jobs.sink.started({ kind: "task", label: "review", nativeId: "task_c" });
    advance(10);
    jobs.sink.ended("task_a", "completed");
    expect(jobs.list().map(({ id, state }) => `${id}:${state}`)).toEqual([
      "task_b:running",
      "task_c:running",
      "task_a:completed",
    ]);
    expect(jobs.find("task_a")).toMatchObject({ endedAt: 1030, held: true });
  });

  it("holds an ended job's wait until its end is released, and reports the release once", () => {
    const { changes, jobs } = tracker();
    jobs.sink.started({ kind: "shell", label: "make", nativeId: "task_a" });
    jobs.release(["task_a"]);
    expect(jobs.held()).toEqual(["task_a"]);
    expect(changes()).toBe(0);
    jobs.sink.ended("task_a", "failed");
    expect(jobs.held()).toEqual(["task_a"]);
    jobs.sink.released(["task_a"]);
    jobs.sink.released(["task_a"]);
    expect(jobs.held()).toEqual([]);
    expect(changes()).toBe(1);
  });

  it("starts a job once, ignores an unknown end, and caps the running jobs", () => {
    const { jobs } = tracker();
    jobs.sink.started({ kind: "shell", label: "one", nativeId: "task_a" });
    jobs.sink.started({ kind: "task", label: "again", nativeId: "task_a" });
    jobs.sink.ended("task_unknown", "completed");
    expect(jobs.list()).toHaveLength(1);
    expect(jobs.find("task_a")?.label).toBe("one");
    Array.from({ length: MAX_SESSION_BACKGROUND_JOBS + 4 }, (_, index) => {
      jobs.sink.started({
        kind: "shell",
        label: "job",
        nativeId: `task_${String(index)}x`,
      });
    });
    expect(jobs.list()).toHaveLength(MAX_SESSION_BACKGROUND_JOBS);
  });

  it("keeps a few spent ended jobs for the list and drops the oldest", () => {
    const { advance, jobs } = tracker();
    const ids = Array.from(
      { length: 10 },
      (_, index) => `task_${String(index)}`,
    );
    ids.forEach((id) => {
      jobs.sink.started({ kind: "shell", label: id, nativeId: id });
    });
    ids.forEach((id) => {
      advance(1);
      jobs.sink.ended(id, "completed");
    });
    jobs.release(ids);
    expect(jobs.list().map(({ id }) => id)).toEqual(ids.slice(2).toReversed());
  });

  it("derives a protocol ID from a foreign key and a clean one-line label", () => {
    expect(backgroundJobId("task_01")).toBe("task_01");
    expect(backgroundJobId("turn 1:item/2")).toMatch(/^job_[a-f0-9]{32}$/u);
    expect(backgroundJobId("turn 1:item/2")).toBe(
      backgroundJobId("turn 1:item/2"),
    );
    expect(backgroundJobLabel("npm run\n  dev\u0007 ", "shell")).toBe(
      "npm run dev",
    );
    expect(backgroundJobLabel("\n\t", "monitor")).toBe("monitor");
    expect(backgroundJobLabel("x".repeat(300), "task")).toHaveLength(200);
    const emoji = backgroundJobLabel("\u{1F680}".repeat(150), "task");
    expect(emoji).toHaveLength(200);
    expect(emoji).toBe("\u{1F680}".repeat(100));
    expect(backgroundJobLabel(`x${"\u{1F680}".repeat(150)}`, "task")).toBe(
      `x${"\u{1F680}".repeat(99)}`,
    );
  });
});
