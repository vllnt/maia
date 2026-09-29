// Compile alongside native-ui.swift with -D NATIVE_UI_TESTING.
import Foundation

private let executable = "/tmp/maia-ui-fixture/apps/desktop/src-tauri/target/debug/maia-desktop"
private let button = UiNode(path: [0, 1], role: "AXButton", label: "Record answer",
                            labelDigest: digest(Data("Record answer".utf8)), truncated: false, enabled: true)

private func snapshot(nodes: [UiNode] = [button], pid: Int32 = 123,
                      launch: String = "123:1000") -> UiSnapshot {
    UiSnapshot(pid: pid, executable: executable, launchIdentity: launch, windowId: 7, nodes: nodes)
}

private func request(_ snapshot: UiSnapshot, changes: [String: Any] = [:]) throws -> UiRequest {
    var input: [String: Any] = ["schemaVersion": 1, "operation": "press", "pid": snapshot.pid,
                               "executable": snapshot.executable, "launchIdentity": snapshot.launchIdentity,
                               "snapshotDigest": digest(try encoded(snapshot)), "path": [0, 1],
                               "label": "Record answer"]
    for (key, value) in changes { input[key] = value }
    return try parseRequest(JSONSerialization.data(withJSONObject: input))
}

private func rejects(_ code: String, _ operation: () throws -> Void) {
    do {
        try operation()
        fatalError("Expected rejection: \(code)")
    } catch let error as UiFailure {
        precondition(error.code == code, "Expected \(code), received \(error.code)")
    } catch { fatalError("Unexpected error type") }
}

@main
struct NativeUiTests {
    static func main() throws {
        let birth = try processLaunchIdentity(123, 1000, 42)
        precondition(birth == "123:1000:42")
        rejects("target_unavailable") { _ = try processLaunchIdentity(0, 1000, 42) }
        rejects("target_unavailable") { _ = try processLaunchIdentity(123, 0, 42) }
        rejects("target_unavailable") { _ = try processLaunchIdentity(123, 1000, 1_000_000) }
        let current = snapshot()
        let valid = try request(current)
        let authorized = try authorizePress(valid, current)
        precondition(authorized.label == "Record answer")
        let preflight = try parseRequest(Data("{\"schemaVersion\":1,\"operation\":\"preflight\"}".utf8))
        precondition(preflight.operation == "preflight")
        for data in [Data(), Data("[]".utf8), Data("null".utf8), Data("{".utf8),
                     Data(repeating: 32, count: maximumInputBytes + 1)] {
            rejects("invalid_request") { _ = try parseRequest(data) }
        }
        for change: [String: Any] in [
            ["extra": true], ["schemaVersion": 2], ["operation": "eval"],
            ["pid": 0], ["pid": -1], ["pid": true], ["pid": 2.5],
            ["executable": "maia-desktop"], ["executable": "/Applications/Other.app/Other"],
            ["path": []], ["path": [-1]], ["path": [maximumNodes]],
            ["path": Array(repeating: 0, count: maximumDepth + 1)],
            ["snapshotDigest": "bad"], ["launchIdentity": ""],
            ["label": ""], ["label": String(repeating: "x", count: 513)]
        ] { rejects("invalid_request") { _ = try request(current, changes: change) } }
        rejects("invalid_request") {
            _ = try parseRequest(Data("{\"schemaVersion\":1,\"operation\":\"preflight\",\"pid\":123}".utf8))
        }
        rejects("identity_mismatch") { _ = try authorizePress(valid, snapshot(pid: 456)) }
        rejects("identity_mismatch") { _ = try authorizePress(valid, snapshot(launch: "123:2000")) }
        rejects("stale_snapshot") {
            let context = UiNode(path: [0, 2], role: "AXStaticText", label: "Another Session",
                                 labelDigest: digest(Data("another".utf8)), truncated: false, enabled: false)
            _ = try authorizePress(valid, snapshot(nodes: [button, context]))
        }
        rejects("target_mismatch") {
            _ = try authorizePress(request(current, changes: ["path": [0, 2]]), current)
        }
        rejects("target_mismatch") {
            _ = try authorizePress(request(current, changes: ["label": "Confirm send"]), current)
        }
        let ambiguous = snapshot(nodes: [button, button])
        rejects("target_mismatch") { _ = try authorizePress(request(ambiguous), ambiguous) }
        for role in ["AXButton", "AXTextField"] {
            let denied = snapshot(nodes: [UiNode(path: button.path, role: role, label: button.label,
                                                labelDigest: button.labelDigest, truncated: false,
                                                enabled: role != "AXButton")])
            rejects("action_denied") { _ = try authorizePress(request(denied), denied) }
        }
        let truncated = snapshot(nodes: [UiNode(path: button.path, role: button.role, label: button.label,
                                               labelDigest: button.labelDigest, truncated: true, enabled: true)])
        rejects("target_mismatch") { _ = try authorizePress(request(truncated), truncated) }
        let large = snapshot(nodes: Array(repeating: button, count: maximumNodes))
        rejects("snapshot_too_large") { _ = try encoded(large) }
        var dispatched = 0
        do {
            _ = try authorizePress(valid, snapshot(launch: "changed"))
            dispatched += 1
        } catch { }
        precondition(dispatched == 0)
        print("Native UI policy checks passed: bounded input/output, identity, snapshot, target and denial paths. No UI action performed.")
    }
}
