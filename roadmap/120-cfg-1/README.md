## CFG-1: Minimal settings surface

Bar: a person runs Maia with 0 environment variables. Every setting lives in one validated
`config.toml` with one generated reference; environment variables are reserved for the Maia home,
non-interactive automation and the standard network variables. Release builds read no test
switches, and no setting name carries a third-party product name.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 0 required environment variables (the CLI and Node start with only HOME and PATH set); at most 5 user-facing
environment variables; 0 test-switch reads in release artifacts; 0 setting names with a
third-party product name; 100% of settings in one generated reference; every config error names
the key and the file line.

