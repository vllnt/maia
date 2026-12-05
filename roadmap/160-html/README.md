## HTML: live HTML in Session views

Bar: HTML an agent writes shows live in the Session's transcript, in the browser and in the desktop app, and the page it runs reaches nothing of Maia (owner, 28 November 2026).

Rules for every row:

- Untrusted HTML runs only in a frame sandboxed to `allow-scripts`, so it has an opaque origin: no app storage, no cookie, no Node bearer, no parent document.
- The app's content policy is never loosened for it. The frame loads one static document from the app's own origin that carries its own policy (no network, no remote script), and takes the HTML by message.
- A preview never opens a `blob:` or `data:` address the app page made; a tab of its own hosts the same sandboxed frame.
- The client reads no file by itself. A file an agent wrote previews only from what the Node sends.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

