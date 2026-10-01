import { describe, expect, it } from "vitest";

import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
  LOCAL_WORKTREE_PROFILE_ID,
} from "./version.js";

describe("built-in execution catalog identities", () => {
  it("keeps the schema version and the local identities stable on the wire", () => {
    expect([
      EXECUTION_SCHEMA_VERSION,
      LOCAL_HOST_PROVIDER_ID,
      LOCAL_HOST_PROFILE_ID,
      LOCAL_WORKTREE_PROFILE_ID,
      LOCAL_DEFAULT_POLICY_ID,
    ]).toStrictEqual([
      "maia.execution/v1alpha1",
      "provider_local_host",
      "execution_profile_local_host",
      "execution_profile_local_worktree",
      "placement_policy_local_default",
    ]);
  });
});
