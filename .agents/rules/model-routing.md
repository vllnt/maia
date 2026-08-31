# Model Routing

This is a repository-local agent-operating rule for coordinators and workers.
It is not a Maia product, protocol, runtime, or release promise. It does not
encode secrets, account-specific limits, or ephemeral terminal identifiers.

## Purpose

Select the cheapest model that can still satisfy security, reliability,
durability, and required boundary-test evidence. Never trade those properties
for token savings.

## Default routing

| Work                                                             | Default                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Orchestration, architecture planning, and brainstorming          | Codex Sol, reasoning xhigh                                          |
| Execution workers, when Grok is appropriate                      | Authenticated Grok CLI 4.6                                          |
| Bounded low-risk execution or review                             | Codex Luna or Terra; reasoning usually medium or high by complexity |
| Authority-critical or unusually complex implementation or review | Codex Sol, reasoning medium or high                                 |

Use Luna or Terra for bounded, low-risk execution and review. Reserve Sol
medium or high for authority-critical or unusually complex implementation and
review. Do not default ordinary execution to Sol.

Cursor CLI is another eligible bounded execution or review subworker,
chosen only when task fit or context cost favors it. Authenticated
Grok CLI 4.6 remains the default execution worker when appropriate.
Cursor CLI is not a Maia product integration. When selected, it
inherits every constraint in this file: local-only placement unless
the user explicitly changes it, one explicit path fence with no
overlapping writers, a persistent worker goal, headless UI evidence
by default, no nested agent or subagent fan-out unless explicitly
authorized, the cheapest-sufficient-model rule, and the full
security, reliability, durability, and boundary-test evidence
requirements.

## Execution constraints

- Do not nest agents or fan out subagents unless the user or coordinator
  explicitly authorizes that fan-out.
- Reuse live workers. Give them narrow files and context instead of
  duplicative full-history prompts.
- Keep Maia workers local-only unless the user explicitly changes placement.
- Assign one worker per ownership lane or path fence. Do not allow overlapping
  writers on the same path.
- Collect UI evidence headlessly by default. Never focus, open, or restore
  user UI without explicit permission.

## Worker reporting

When dispatched, each worker must:

1. Create or reuse a persistent goal for the assignment.
2. Report the model and reasoning choice, the token-saving rationale, the
   tests or evidence run, and remaining uncertainty.

Do not put secrets, account quotas, or ephemeral terminal identifiers in
goals, prompts, or reports.
