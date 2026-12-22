import { applicationJavascript } from "./assets/index.js";

const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Maia node monitor</title>
    <link rel="stylesheet" href="/app.css">
  </head>
  <body>
    <main class="shell">
      <header class="topbar">
        <div class="brand">
          <span class="mark" aria-hidden="true">M</span>
          <div>
            <p class="eyebrow">Local sovereign node</p>
            <h1>Admin monitor</h1>
          </div>
        </div>
        <div class="topbar-actions">
          <div class="connection-wrap">
            <span id="connection-dot" class="connection-dot" aria-hidden="true"></span>
            <span id="connection" role="status" aria-live="polite">Connecting</span>
          </div>
          <span id="observed-at" class="observed-at">Awaiting snapshot</span>
          <button id="logout" type="button" disabled>Log out</button>
        </div>
      </header>

      <p id="error" class="error" role="alert"></p>

      <section aria-labelledby="overview-title">
        <div class="section-heading">
          <div>
            <p class="eyebrow">Live overview</p>
            <h2 id="overview-title">Node at a glance</h2>
          </div>
        </div>
        <div id="summary-cards" class="summary-grid" aria-live="polite"></div>
      </section>

      <div class="primary-grid">
        <section class="panel graph-panel" aria-labelledby="graph-title">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">Placement map</p>
              <h2 id="graph-title">Orchestration graph</h2>
            </div>
            <span id="graph-count" class="count-pill">0 nodes</span>
          </div>
          <div class="graph-wrap">
            <svg id="graph" viewBox="0 0 720 360" role="img" aria-labelledby="graph-svg-title graph-svg-description">
              <title id="graph-svg-title">Live Maia orchestration graph</title>
              <desc id="graph-svg-description">Projects, sessions, runtimes, and their current relationships.</desc>
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" class="arrow"></path>
                </marker>
              </defs>
              <g id="graph-edges"></g>
              <g id="graph-nodes"></g>
            </svg>
            <p id="graph-empty" class="empty-state">Graph data is unavailable.</p>
          </div>
        </section>

        <section class="panel activity-panel" aria-labelledby="activity-title">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">Recent changes</p>
              <h2 id="activity-title">Activity</h2>
            </div>
          </div>
          <ol id="activity-list" class="activity-list"></ol>
        </section>
      </div>

      <div class="entity-grid">
        <section class="panel" aria-labelledby="projects-title">
          <div class="panel-heading"><h2 id="projects-title">Projects</h2><span id="projects-count" class="count-pill">0</span></div>
          <ul id="projects-list" class="entity-list"></ul>
        </section>
        <section class="panel" aria-labelledby="sessions-title">
          <div class="panel-heading"><h2 id="sessions-title">Sessions</h2><span id="sessions-count" class="count-pill">0</span></div>
          <ul id="sessions-list" class="entity-list"></ul>
        </section>
        <section class="panel" aria-labelledby="runtimes-title">
          <div class="panel-heading"><h2 id="runtimes-title">Runtimes</h2><span id="runtimes-count" class="count-pill">0</span></div>
          <ul id="runtimes-list" class="entity-list"></ul>
        </section>
      </div>

      <details class="raw-panel">
        <summary>Raw bounded snapshot</summary>
        <pre id="raw-snapshot">Waiting for a snapshot…</pre>
      </details>
    </main>
    <script src="/app.js" defer></script>
  </body>
</html>
`;

const applicationCss = `:root{color-scheme:dark;font:14px/1.45 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#080b11;color:#e8edf5;--surface:#0e131d;--surface-raised:#141b27;--border:#263142;--muted:#8e9aad;--accent:#8ba4ff;--good:#57d3a2;--warn:#f0ba61;--danger:#ff747f}*{box-sizing:border-box}body{margin:0;min-width:320px;background:radial-gradient(circle at 15% 0,#13203a 0,transparent 32rem),#080b11}.shell{width:min(1440px,100%);margin:0 auto;padding:24px 28px 48px}.topbar,.panel-heading,.section-heading{display:flex;align-items:center;justify-content:space-between;gap:18px}.topbar{padding-bottom:24px;border-bottom:1px solid var(--border)}.brand,.topbar-actions,.connection-wrap{display:flex;align-items:center}.brand{gap:12px}.mark{display:grid;width:38px;height:38px;place-items:center;border:1px solid #5670cb;border-radius:11px;background:linear-gradient(145deg,#293b72,#141c34);font-weight:800;color:#dfe6ff;box-shadow:0 8px 30px #0008}.topbar-actions{gap:16px}.connection-wrap{gap:8px;font-weight:650}.connection-dot{width:8px;height:8px;border-radius:50%;background:var(--muted);box-shadow:0 0 0 4px #8e9aad18}.connection-dot.good{background:var(--good);box-shadow:0 0 0 4px #57d3a222}.connection-dot.warn{background:var(--warn);box-shadow:0 0 0 4px #f0ba6122}.connection-dot.danger{background:var(--danger);box-shadow:0 0 0 4px #ff747f22}.observed-at,.eyebrow,.card-label,.entity-meta{color:var(--muted)}.observed-at{font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace}.eyebrow{margin:0 0 4px;font-size:11px;font-weight:750;letter-spacing:.11em;text-transform:uppercase}h1,h2,p{margin-top:0}h1{margin-bottom:0;font-size:20px;line-height:1.15;letter-spacing:-.02em}h2{margin-bottom:0;font-size:16px;line-height:1.2;letter-spacing:-.01em}button{border:1px solid #3a4659;border-radius:8px;background:#171e2a;color:inherit;padding:8px 12px;font:inherit;font-weight:650;cursor:pointer}button:hover{background:#202a39;border-color:#52627a}button:disabled{cursor:not-allowed;opacity:.55}button:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.error{min-height:1.45em;margin:12px 0;color:var(--danger);font-weight:600}.section-heading{margin:22px 0 12px}.summary-grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}.summary-card,.panel,.raw-panel{border:1px solid var(--border);background:linear-gradient(150deg,#121925,#0d121b);box-shadow:0 12px 36px #0003}.summary-card{position:relative;min-width:0;padding:15px;border-radius:10px;overflow:hidden}.summary-card::before{position:absolute;content:"";inset:0 auto 0 0;width:3px;background:#58657a}.summary-card.good::before{background:var(--good)}.summary-card.warn::before{background:var(--warn)}.summary-card.danger::before{background:var(--danger)}.card-label{margin-bottom:8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.card-value{margin-bottom:5px;overflow:hidden;font:700 20px/1.1 ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}.card-detail{margin:0;color:#667387;font-size:11px}.primary-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(280px,.8fr);gap:14px;margin-top:14px}.entity-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:14px}.panel{min-width:0;border-radius:12px;padding:16px}.panel-heading{min-height:35px;margin-bottom:12px}.count-pill,.status-chip{border:1px solid #344158;border-radius:999px;background:#192130;color:#aeb9ca;font:650 11px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace}.count-pill{padding:5px 8px}.graph-wrap{position:relative;display:grid;min-height:360px;place-items:center;border:1px solid #202b3d;border-radius:9px;background:radial-gradient(circle at 50% 45%,#18233a 0,#0a0f17 70%);overflow:hidden}#graph{display:block;width:100%;height:auto;min-height:330px}.graph-edge{stroke:#45536b;stroke-width:1.5;opacity:.7;vector-effect:non-scaling-stroke}.arrow{fill:#45536b}.graph-node rect{fill:#192334;stroke:#52627a;stroke-width:1.5;vector-effect:non-scaling-stroke}.graph-node.good rect{stroke:var(--good)}.graph-node.warn rect{stroke:var(--warn)}.graph-node.danger rect{stroke:var(--danger)}.graph-label{fill:#eef3fb;font:650 11px ui-sans-serif,-apple-system,sans-serif}.graph-kind{fill:#8390a5;font:9px ui-monospace,SFMono-Regular,Menlo,monospace}.empty-state,.empty-row{color:var(--muted)}.empty-state{position:absolute;margin:0}.entity-list,.activity-list{margin:0;padding:0;list-style:none}.entity-list{max-height:315px;overflow:auto}.entity-row,.activity-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 2px;border-top:1px solid #202a39}.entity-row:first-child,.activity-row:first-child{border-top:0}.entity-copy,.activity-copy{display:flex;min-width:0;flex:1;flex-direction:column;gap:3px}.entity-title{overflow:hidden;font-weight:650;text-overflow:ellipsis;white-space:nowrap}.entity-meta{overflow:hidden;font:11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}.status-chip{flex:none;max-width:92px;padding:4px 7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.status-chip.good{border-color:#57d3a244;color:var(--good)}.status-chip.warn{border-color:#f0ba6144;color:var(--warn)}.status-chip.danger{border-color:#ff747f44;color:var(--danger)}.activity-list{max-height:360px;overflow:auto}.activity-row{justify-content:flex-start}.activity-marker{width:8px;height:8px;flex:none;border-radius:50%;background:#65738a}.activity-marker.good{background:var(--good)}.activity-marker.warn{background:var(--warn)}.activity-marker.danger{background:var(--danger)}.empty-row{padding:14px 2px;font-size:12px}.raw-panel{margin-top:14px;border-radius:12px;padding:0 16px}.raw-panel summary{padding:14px 0;cursor:pointer;color:#b7c2d2;font-weight:650}.raw-panel pre{max-height:420px;margin:0 0 16px;padding:14px;border:1px solid #202a39;border-radius:8px;background:#090d14;color:#bac5d5;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}@media(max-width:1050px){.summary-grid{grid-template-columns:repeat(3,minmax(0,1fr))}.primary-grid{grid-template-columns:1fr}.entity-grid{grid-template-columns:1fr 1fr}.entity-grid .panel:last-child{grid-column:1/-1}}@media(max-width:680px){.shell{padding:16px}.topbar{align-items:flex-start}.topbar-actions{align-items:flex-end;flex-direction:column;gap:9px}.observed-at{display:none}.summary-grid,.entity-grid{grid-template-columns:1fr 1fr}.entity-grid .panel:last-child{grid-column:auto}.graph-wrap{min-height:300px}#graph{min-height:280px}}@media(max-width:430px){.summary-grid,.entity-grid{grid-template-columns:1fr}.topbar-actions{gap:8px}.connection-wrap{font-size:12px}.mark{display:none}}@media(prefers-reduced-motion:no-preference){.connection-dot.good{animation:pulse 2.4s ease-out infinite}@keyframes pulse{50%{box-shadow:0 0 0 7px #57d3a208}}}
`;

export type AdminMonitorAsset = {
  readonly body: string;
  readonly contentType: string;
};

export const ADMIN_MONITOR_ASSETS = new Map<string, AdminMonitorAsset>([
  ["/", { body: indexHtml, contentType: "text/html; charset=utf-8" }],
  [
    "/app.css",
    { body: applicationCss, contentType: "text/css; charset=utf-8" },
  ],
  [
    "/app.js",
    {
      body: applicationJavascript,
      contentType: "text/javascript; charset=utf-8",
    },
  ],
]);

export const ADMIN_MONITOR_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'none'",
  "font-src 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "worker-src 'none'",
].join("; ");
