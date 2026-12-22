export const applicationJavascript = `"use strict";
(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const MAX_LIST_ROWS = 24;
  const MAX_GRAPH_NODES = 48;
  const MAX_GRAPH_EDGES = 96;
  const connection = document.getElementById("connection");
  const connectionDot = document.getElementById("connection-dot");
  const error = document.getElementById("error");
  const logout = document.getElementById("logout");
  const observedAt = document.getElementById("observed-at");
  const rawSnapshot = document.getElementById("raw-snapshot");
  const summaryCards = document.getElementById("summary-cards");
  const graph = document.getElementById("graph");
  const graphCount = document.getElementById("graph-count");
  const graphEdges = document.getElementById("graph-edges");
  const graphEmpty = document.getElementById("graph-empty");
  const graphNodes = document.getElementById("graph-nodes");
  const bootstrap = new URLSearchParams(location.hash.slice(1)).get("bootstrap");
  history.replaceState({}, "", "/");
  let bearer;
  let reading = false;
  let refreshQueued = false;
  let sessionController = new AbortController();
  let sessionGeneration = 0;

  const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const text = (value, limit = 160) => {
    if (typeof value === "string") return value.slice(0, limit);
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return "Unavailable";
  };
  const first = (record, names) => {
    if (!isRecord(record)) return undefined;
    const name = names.find((candidate) => Object.prototype.hasOwnProperty.call(record, candidate));
    return name === undefined ? undefined : record[name];
  };
  const element = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = text(value);
    return node;
  };
  const svgElement = (tag, attributes) => {
    const node = document.createElementNS(SVG_NS, tag);
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, String(value)));
    return node;
  };
  const rows = (...values) => {
    const source = values.find(Array.isArray);
    return source === undefined ? [] : source.filter(isRecord).slice(0, MAX_LIST_ROWS);
  };
  const displayValue = (value) => {
    if (Array.isArray(value)) return String(value.length);
    if (!isRecord(value)) return text(value, 48);
    return text(first(value, ["value", "count", "status", "state", "label"]), 48);
  };
  const tone = (value) => {
    const normalized = displayValue(value).toLowerCase();
    if (/ready|healthy|available|running|idle|ok/.test(normalized)) return "good";
    if (/warning|warn|degraded|pressured|pending|unknown/.test(normalized)) return "warn";
    if (/error|failed|unavailable|saturated|blocked|offline/.test(normalized)) return "danger";
    return "neutral";
  };
  const setConnection = (label, state) => {
    connection.textContent = label;
    connectionDot.className = "connection-dot " + state;
  };

  const summaryDefinitions = [
    ["Node", ["health", "nodeHealth", "status"]],
    ["Projects", ["projectCount", "projects"]],
    ["Sessions", ["sessionCount", "sessions"]],
    ["Runtimes", ["runtimeCount", "runtimes", "executionInstances"]],
    ["Orchestration", ["orchestration", "runs", "activeRuns"]],
    ["Resources", ["resourcePressure", "pressure", "resources"]],
  ];

  const renderSummary = (summary) => {
    const cards = summaryDefinitions.map(([label, names]) => {
      const value = first(summary, names);
      const card = element("article", "summary-card " + tone(value));
      card.append(element("p", "card-label", label));
      card.append(element("p", "card-value", displayValue(value)));
      const detail = isRecord(value) ? first(value, ["detail", "message", "capacity", "headroom"]) : undefined;
      card.append(element("p", "card-detail", detail === undefined ? "Current bounded view" : detail));
      return card;
    });
    summaryCards.replaceChildren(...cards);
  };

  const rowTitle = (row, fallback) => {
    const value = first(row, ["name", "title", "label", "id"]);
    return value === undefined ? fallback : text(value, 72);
  };
  const rowMeta = (row, fields) => fields
    .map((field) => first(row, [field]))
    .filter((value) => value !== undefined)
    .map((value) => displayValue(value))
    .join(" · ");
  const renderList = (id, countId, source, options) => {
    const list = document.getElementById(id);
    const count = document.getElementById(countId);
    count.textContent = String(source.length);
    if (source.length === 0) {
      list.replaceChildren(element("li", "empty-row", options.empty));
      return;
    }
    list.replaceChildren(...source.map((row, index) => {
      const item = element("li", "entity-row");
      const body = element("div", "entity-copy");
      body.append(element("span", "entity-title", rowTitle(row, options.fallback + " " + (index + 1))));
      body.append(element("span", "entity-meta", rowMeta(row, options.meta) || "Details unavailable"));
      const state = first(row, ["status", "state", "health"]);
      item.append(body, element("span", "status-chip " + tone(state), displayValue(state)));
      return item;
    }));
  };

  const renderActivity = (source) => {
    const list = document.getElementById("activity-list");
    if (source.length === 0) {
      list.replaceChildren(element("li", "empty-row", "No recent activity in this snapshot."));
      return;
    }
    list.replaceChildren(...source.map((row) => {
      const item = element("li", "activity-row");
      const marker = element("span", "activity-marker " + tone(first(row, ["status", "state"])));
      marker.setAttribute("aria-hidden", "true");
      const copy = element("div", "activity-copy");
      copy.append(element("span", "entity-title", rowTitle(row, "Activity")));
      copy.append(element("span", "entity-meta", rowMeta(row, ["type", "kind", "status", "observedAt", "time"]) || "Current snapshot"));
      item.append(marker, copy);
      return item;
    }));
  };

  const nodeId = (node, index) => {
    const value = first(node, ["key", "id", "nodeId"]);
    return value === undefined ? "node-" + index : text(value, 96);
  };
  const endpointId = (value) => isRecord(value) ? text(first(value, ["key", "id", "nodeId"]), 96) : text(value, 96);
  const nodePosition = (index, count) => {
    const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(count))));
    const rows = Math.max(1, Math.ceil(count / columns));
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      x: 90 + column * (540 / Math.max(1, columns - 1)),
      y: 70 + row * (220 / Math.max(1, rows - 1)),
    };
  };
  const renderGraph = (projectionGraph) => {
    const graphRecord = isRecord(projectionGraph) ? projectionGraph : {};
    const nodes = Array.isArray(graphRecord.nodes) ? graphRecord.nodes.filter(isRecord).slice(0, MAX_GRAPH_NODES) : [];
    const edges = Array.isArray(graphRecord.edges) ? graphRecord.edges.filter(isRecord).slice(0, MAX_GRAPH_EDGES) : [];
    const positioned = new Map(nodes.map((node, index) => [nodeId(node, index), nodePosition(index, nodes.length)]));
    const edgeElements = edges.flatMap((edge) => {
      const from = positioned.get(endpointId(first(edge, ["from", "source", "fromId", "sourceId"])));
      const to = positioned.get(endpointId(first(edge, ["to", "target", "toId", "targetId"])));
      return from === undefined || to === undefined ? [] : [svgElement("line", {
        class: "graph-edge",
        x1: from.x,
        y1: from.y,
        x2: to.x,
        y2: to.y,
        "marker-end": "url(#arrow)",
      })];
    });
    const nodeElements = nodes.map((node, index) => {
      const id = nodeId(node, index);
      const position = positioned.get(id);
      const group = svgElement("g", { class: "graph-node " + tone(first(node, ["status", "state", "health"])), transform: "translate(" + position.x + " " + position.y + ")" });
      const title = svgElement("title", {});
      title.textContent = rowTitle(node, "Graph node");
      const shape = svgElement("rect", { x: -64, y: -25, width: 128, height: 50, rx: 10 });
      const label = svgElement("text", { class: "graph-label", "text-anchor": "middle", y: -2 });
      label.textContent = rowTitle(node, id).slice(0, 20);
      const kind = svgElement("text", { class: "graph-kind", "text-anchor": "middle", y: 14 });
      kind.textContent = text(first(node, ["type", "kind", "status", "state"]), 22);
      group.append(title, shape, label, kind);
      return group;
    });
    graphEdges.replaceChildren(...edgeElements);
    graphNodes.replaceChildren(...nodeElements);
    graphCount.textContent = nodes.length + (nodes.length === 1 ? " node" : " nodes");
    graph.hidden = nodes.length === 0;
    graphEmpty.hidden = nodes.length > 0;
  };

  const renderSnapshot = (snapshot) => {
    const projection = isRecord(snapshot.projection) ? snapshot.projection : {};
    const summary = isRecord(projection.summary) ? projection.summary : {};
    renderSummary(summary);
    renderGraph(projection.graph);
    renderList("projects-list", "projects-count", rows(projection.projects, summary.projects), { empty: "No Projects in this view.", fallback: "Project", meta: ["status", "state", "workspaceCount", "sessionCount"] });
    renderList("sessions-list", "sessions-count", rows(projection.sessions, summary.sessions), { empty: "No Sessions in this view.", fallback: "Session", meta: ["status", "state", "runtime", "harness", "turnCount"] });
    renderList("runtimes-list", "runtimes-count", rows(projection.runtimes, projection.executionInstances, summary.runtimes), { empty: "No runtimes in this view.", fallback: "Runtime", meta: ["status", "state", "kind", "type", "harness"] });
    renderActivity(rows(projection.activity, projection.activityRows, summary.activity));
    rawSnapshot.textContent = JSON.stringify(snapshot, null, 2);
    observedAt.textContent = text(snapshot.observedAt, 40);
  };

  const clearProtectedDom = (label) => {
    summaryCards.replaceChildren(element("p", "empty-row", "Monitor session ended."));
    graphEdges.replaceChildren();
    graphNodes.replaceChildren();
    graphCount.textContent = "0 nodes";
    graph.hidden = true;
    graphEmpty.hidden = false;
    graphEmpty.textContent = "Graph data is unavailable.";
    renderList("projects-list", "projects-count", [], { empty: "No Projects in this view.", fallback: "Project", meta: [] });
    renderList("sessions-list", "sessions-count", [], { empty: "No Sessions in this view.", fallback: "Session", meta: [] });
    renderList("runtimes-list", "runtimes-count", [], { empty: "No runtimes in this view.", fallback: "Runtime", meta: [] });
    renderActivity([]);
    rawSnapshot.textContent = label;
    observedAt.textContent = "Session ended";
  };

  const endSession = (label, message = "") => {
    bearer = undefined;
    sessionGeneration += 1;
    sessionController.abort();
    sessionController = new AbortController();
    reading = false;
    refreshQueued = false;
    logout.disabled = true;
    clearProtectedDom(label);
    error.textContent = message;
    setConnection(label, "neutral");
  };

  const sessionHeaders = (additional = {}) => ({
    ...additional,
    authorization: "Bearer " + bearer,
  });

  const isAbort = (cause) => cause instanceof DOMException && cause.name === "AbortError";

  const requestSnapshot = async (generation = sessionGeneration) => {
    if (bearer === undefined || generation !== sessionGeneration) return;
    if (reading) {
      refreshQueued = true;
      return;
    }
    reading = true;
    try {
      const response = await fetch("/api/v1/snapshot", {
        method: "POST",
        headers: sessionHeaders({ "content-type": "application/json" }),
        body: "{}",
        signal: sessionController.signal,
      });
      if (response.status === 401) {
        endSession("Session expired", "Open a fresh monitor link to reconnect.");
        return;
      }
      if (!response.ok) throw new Error("Snapshot unavailable (" + response.status + ")");
      const snapshot = await response.json();
      if (bearer === undefined || generation !== sessionGeneration) return;
      renderSnapshot(isRecord(snapshot) ? snapshot : {});
      error.textContent = "";
      setConnection("Live", "good");
    } catch (cause) {
      if (isAbort(cause) || generation !== sessionGeneration) return;
      error.textContent = cause instanceof Error ? cause.message : "Snapshot unavailable";
      setConnection("Disconnected", "danger");
    } finally {
      if (generation === sessionGeneration) {
        reading = false;
        if (refreshQueued) {
          refreshQueued = false;
          void requestSnapshot(generation);
        }
      }
    }
  };

  const consumeEvents = async (response, generation) => {
    if (response.body === null) throw new Error("Event stream unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    try {
      while (generation === sessionGeneration && bearer !== undefined) {
        const result = await reader.read();
        if (result.done) return;
        pending += decoder.decode(result.value, { stream: true });
        if (pending.length > 4096) throw new Error("Event stream frame is too large");
        let boundary = pending.indexOf("\\n\\n");
        while (boundary >= 0) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          if (frame.split("\\n").includes("event: refresh")) void requestSnapshot(generation);
          boundary = pending.indexOf("\\n\\n");
        }
      }
    } finally {
      void reader.cancel().catch(() => false);
    }
  };

  const scheduleEventReconnect = (generation) => {
    if (generation !== sessionGeneration || bearer === undefined) return;
    setConnection("Reconnecting", "warn");
    const signal = sessionController.signal;
    const cancel = () => clearTimeout(timeout);
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      if (generation === sessionGeneration && bearer !== undefined) void connectEvents(generation);
    }, 1000);
    signal.addEventListener("abort", cancel, { once: true });
  };

  const connectEvents = async (generation) => {
    try {
      const response = await fetch("/api/v1/events", {
        headers: sessionHeaders(),
        signal: sessionController.signal,
      });
      if (response.status === 401) {
        endSession("Session expired", "Open a fresh monitor link to reconnect.");
        return;
      }
      if (!response.ok) throw new Error("Event stream unavailable (" + response.status + ")");
      await consumeEvents(response, generation);
      scheduleEventReconnect(generation);
    } catch (cause) {
      if (isAbort(cause) || generation !== sessionGeneration) return;
      error.textContent = cause instanceof Error ? cause.message : "Event stream unavailable";
      scheduleEventReconnect(generation);
    }
  };

  const start = async () => {
    if (bootstrap === null) throw new Error("Open a fresh monitor link to connect");
    const exchange = await fetch("/api/v1/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer " + bootstrap },
      signal: sessionController.signal,
    });
    if (!exchange.ok) throw new Error("Bootstrap link is invalid or expired");
    const exchanged = await exchange.json();
    const supplied = isRecord(exchanged) ? exchanged.token : undefined;
    if (typeof supplied !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(supplied)) throw new Error("Bootstrap response is invalid");
    bearer = supplied;
    logout.disabled = false;
    const generation = sessionGeneration;
    await requestSnapshot(generation);
    if (bearer !== undefined && generation === sessionGeneration) void connectEvents(generation);
  };

  logout.addEventListener("click", async () => {
    const activeBearer = bearer;
    endSession("Signed out");
    if (activeBearer === undefined) return;
    const logoutController = new AbortController();
    const timeout = setTimeout(() => logoutController.abort(), 5000);
    try {
      await fetch("/api/v1/logout", {
        method: "POST",
        headers: { authorization: "Bearer " + activeBearer },
        signal: logoutController.signal,
      });
    } catch {
      setConnection("Signed out", "neutral");
    } finally {
      clearTimeout(timeout);
    }
  });

  void start().catch((cause) => {
    endSession("Unavailable", cause instanceof Error ? cause.message : "Monitor unavailable");
  });
})();
`;
