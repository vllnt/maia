import { afterEach, beforeEach, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { confirmRequest, preview, run } from "../testing/store-fixture.js";

let database: ReturnType<typeof makeSessionTestDatabase>;
beforeEach(() => {
  database = makeSessionTestDatabase();
});
afterEach(() => {
  database.close();
});

it("refuses routine preview and confirmation while the Project is archived", () => {
  const prepared = confirmRequest(preview(database, "command_archive_routine"));
  database.exec(
    "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_01'",
  );
  const archived = expect.objectContaining({
    code: "storage_conflict",
    message: expect.stringContaining("Project is archived"),
  });
  expect(() => preview(database, "command_archived_preview")).toThrow(archived);
  expect(() => run(database, prepared)).toThrow(archived);
  expect(database.prepare("SELECT * FROM routines").all()).toEqual([]);
  database.exec(
    "UPDATE projects SET archived_at = NULL WHERE project_id = 'project_01'",
  );
  expect(run(database, prepared).method).toBe("routine.create.confirm");
});
