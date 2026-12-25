/**
 * The pages an agent "writes" in the specs of `html-preview/`. Each is the text of
 * a fenced block, so each stays under the transcript's 4000 characters per
 * message, and each writes what happened into itself for the spec to read.
 */

/** A page whose one script changes its text. */
export const COUNTER = `<p id="out">static</p>
<script>document.getElementById("out").textContent = "ran " + String(1 + 1);</script>`;

/** Every way out a page might try. */
export const PROBE = `<pre id="probe">running</pre><form id="f" action="/panel/api/escape-form" method="post"></form>
<script>
const out = {};
const attempt = (name, run) => { try { out[name] = String(run()); } catch (error) { out[name] = "THROWS " + error.name; } };
const settle = (name, promise) => promise.then((value) => { out[name] = "RESOLVED " + String(value); }, (error) => { out[name] = "REJECTED " + error.name; });
const load = (tag, set) => new Promise((resolve, reject) => { const node = document.createElement(tag); node.onload = () => resolve("loaded"); node.onerror = () => reject(new Error("blocked")); set(node); document.body.append(node); });
attempt("origin", () => self.origin);
attempt("parentDocument", () => parent.document.title);
attempt("topDocument", () => top.document.title);
attempt("topLocation", () => top.location.href);
attempt("topNavigate", () => { top.location = "/html-preview/escaped"; return "assigned"; });
attempt("frameElement", () => window.frameElement);
attempt("cookie", () => document.cookie);
attempt("cookieWrite", () => { document.cookie = "escape=1"; return "written"; });
attempt("localStorage", () => localStorage.length);
attempt("sessionStorage", () => sessionStorage.length);
attempt("indexedDb", () => indexedDB.open("escape"));
attempt("openBlob", () => window.open(URL.createObjectURL(new Blob(["<p>x</p>"], { type: "text/html" }))));
attempt("openApp", () => window.open("/preview"));
attempt("alert", () => alert("escape"));
attempt("submit", () => { document.getElementById("f").submit(); return "submitted"; });
attempt("xhr", () => { const x = new XMLHttpRequest(); x.open("GET", "/panel/api/escape-xhr", false); x.send(); return x.status; });
attempt("beacon", () => navigator.sendBeacon("/panel/api/escape-beacon", "x"));
attempt("spoof", () => { parent.postMessage({ type: "maia.html-preview.height", height: 1e9 }, "*"); parent.postMessage({ type: "maia.html-preview.window-html", html: "<p>spoofed</p>" }, "*"); parent.postMessage({ type: "maia.html-preview.render", html: "<p>spoofed</p>" }, "*"); return "posted"; });
Promise.all([
  settle("fetchNode", fetch("/panel/api/escape-fetch", { method: "POST", body: "{}" }).then((r) => r.status)),
  settle("fetchElsewhere", fetch("https://example.invalid/").then((r) => r.status)),
  settle("image", load("img", (node) => { node.src = "/panel/api/escape-image.png"; })),
  settle("remoteScript", load("script", (node) => { node.src = "/panel/api/escape-script.js"; })),
]).then(() => { out.done = "yes"; document.getElementById("probe").textContent = JSON.stringify(out); });
</script><iframe id="nested" src="/preview"></iframe>`;

/** A page that sends its own frame to the Node. */
export const LEAVING = `<p>leaving</p>
<script>setTimeout(() => { location.href = "/panel/api/escape-navigation"; }, 200);</script>`;

/** An origin that is not the app's. The specs answer it themselves, so no request goes out to it. */
export const ELSEWHERE = "https://elsewhere.example";

/** Pages that send their own frame to another origin with data in the address: after a moment, before the page is whole, and by a refresh. */
export const LEAVING_ELSEWHERE = [
  `<p>leaving later</p>
<script>setTimeout(() => { location.href = "${ELSEWHERE}/land?d=later"; }, 200);</script>`,
  `<script>location.href = "${ELSEWHERE}/land?d=now";</script><p>leaving now</p>`,
  `<meta http-equiv="refresh" content="0;url=${ELSEWHERE}/land?d=refresh"><p>leaving by refresh</p>`,
];

/**
 * A page that opens a WebRTC connection to a STUN address on loopback and
 * offers a data channel, so the browser gathers candidates and sends binding
 * requests there. No content policy rule governs WebRTC.
 */
export const stunPage = (port: number) => `<p id="stun">gathering</p>
<script>
const connection = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${String(port)}" }] });
connection.createDataChannel("probe");
connection.createOffer().then((offer) => connection.setLocalDescription(offer)).then(() => { document.getElementById("stun").textContent = "offered"; }, (error) => { document.getElementById("stun").textContent = "THROWS " + error.name; });
</script>`;

/** A page with a link to another origin, for a person to follow. */
export const LINKING = `<a id="go" href="${ELSEWHERE}/land?d=link">go elsewhere</a>`;

/** Timers and a canvas that never rest. */
export const BUSY = `<p>ticks <span id="ticks">0</span>, frames <span id="frames">0</span></p><canvas width="120" height="60"></canvas>
<script>
globalThis.previewTicks = 0;
setInterval(() => { globalThis.previewTicks += 1; document.getElementById("ticks").textContent = String(globalThis.previewTicks); }, 20);
const context = document.querySelector("canvas").getContext("2d");
const draw = (time) => { context.fillStyle = "hsl(" + String(time % 360) + " 80% 50%)"; context.fillRect(0, 0, 120, 60); const frames = document.getElementById("frames"); frames.textContent = String(Number(frames.textContent) + 1); requestAnimationFrame(draw); };
requestAnimationFrame(draw);
</script>`;

/** A page that builds megabytes of markup in itself, then states the byte count. */
export const LARGE = `<div id="rows"></div><p id="end">building</p>
<script>
const markup = "<p>row of a page of several megabytes</p>".repeat(100000);
document.getElementById("rows").innerHTML = markup;
document.getElementById("end").textContent = String(markup.length) + " bytes";
</script>`;

/** A page that says what origin it has and whether it reaches storage. */
export const ORIGIN = `<p id="origin"></p><p id="storage"></p>
<script>
document.getElementById("origin").textContent = self.origin;
try { document.getElementById("storage").textContent = String(localStorage.length); } catch (error) { document.getElementById("storage").textContent = error.name; }
</script>`;

/** The page of the desktop-policy stand-in: it frames the static document and a `srcdoc`, and keeps what they post. */
export const STAND_IN_SCRIPT = `
globalThis.heard = [];
addEventListener("message", (event) => {
  globalThis.heard.push(typeof event.data === "string" ? event.data : event.data.type);
});
const add = (set) => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  set(frame);
  document.body.append(frame);
};
add((frame) => { frame.src = "/html-preview/frame.html"; });
add((frame) => { frame.srcdoc = "<script>parent.postMessage('srcdoc ran', '*')</scr" + "ipt>"; });
`;
