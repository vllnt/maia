## How a slice is done

A slice is done when the lead, not the builder, reruns all of these and they pass:

1. **The contract runs end to end:** protocol registry entry, SDK method, Node handler, receipt
   policy, CLI command, the MCP tool when exposed to agents, then the Desktop and mobile
   projections the slice names, with a contract test per operation. A client slice adds no
   operation; a runtime slice lands it first.
2. **The slice's own check passes and reaches its KPI target,** including its failure path (and a
   test that fails without the fix, for a bug fix).
3. **Consequential operations prove the mutation path:** the preview writes nothing; a stale
   revision, a changed input and an expired confirmation are refused; a retry with the same
   idempotency key returns the same receipt.
4. **`pnpm check:changed` and green PR CI.** Slices that touch the process host, containment, launch
   or updates also pass on the Linux runner; Desktop and native mobile slices pass on a macOS runner
   (the `native-host-macos` job in ci.yml runs on GitHub's hosted macOS runner).
5. **Docs and decisions are current** in the same PR; a lasting choice gets a decision log entry
   numbered by the lead. At milestone exit, a 7-day soak on the maintainers' own Nodes finds no
   release-blocking gap (a failed row Check or a dropped Session), recorded in a generic soak summary
   on the tracking issue.

