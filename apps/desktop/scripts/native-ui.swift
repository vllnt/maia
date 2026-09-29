// Development-only macOS accessibility boundary. Not linked into Maia Desktop.
import AppKit
import ApplicationServices
import CryptoKit
import Darwin
import Foundation

let maximumInputBytes = 4096
let maximumOutputBytes = 65536
let maximumNodes = 2000
let maximumDepth = 32

struct UiFailure: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

struct UiRequest: Decodable {
    let schemaVersion: Int
    let operation: String
    let pid: Int32?
    let executable: String?
    let launchIdentity: String?
    let snapshotDigest: String?
    let path: [Int]?
    let label: String?
}

struct UiNode: Codable {
    let path: [Int]
    let role: String
    let label: String
    let labelDigest: String
    let truncated: Bool
    let enabled: Bool
}

struct UiSnapshot: Codable {
    let pid: Int32
    let executable: String
    let launchIdentity: String
    let windowId: UInt32
    let nodes: [UiNode]
}

func encoded<T: Encodable>(_ value: T) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let data = try encoder.encode(value)
    guard data.count <= maximumOutputBytes else { throw UiFailure("snapshot_too_large") }
    return data
}

func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func parseRequest(_ data: Data) throws -> UiRequest {
    guard data.count <= maximumInputBytes,
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let request = try? JSONDecoder().decode(UiRequest.self, from: data),
          request.schemaVersion == 1 else { throw UiFailure("invalid_request") }
    let base: Set<String> = ["schemaVersion", "operation"]
    let identity: Set<String> = ["pid", "executable"]
    let press: Set<String> = ["launchIdentity", "snapshotDigest", "path", "label"]
    let keys = Set(object.keys)
    if request.operation == "preflight" {
        guard keys == base else { throw UiFailure("invalid_request") }
        return request
    }
    guard request.operation == "inspect" || request.operation == "press",
          let pid = request.pid, pid > 0,
          let executable = request.executable,
          executable.hasPrefix("/"), executable.utf8.count <= 2048,
          URL(fileURLWithPath: executable).lastPathComponent == "maia-desktop"
    else { throw UiFailure("invalid_request") }
    if request.operation == "inspect" {
        guard keys == base.union(identity) else { throw UiFailure("invalid_request") }
    } else {
        guard keys == base.union(identity).union(press),
              let launch = request.launchIdentity, !launch.isEmpty, launch.utf8.count <= 128,
              let hash = request.snapshotDigest,
              hash.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
              let path = request.path, !path.isEmpty, path.count <= maximumDepth,
              path.allSatisfy({ $0 >= 0 && $0 < maximumNodes }),
              let label = request.label, !label.isEmpty, label.utf8.count <= 512
        else { throw UiFailure("invalid_request") }
    }
    return request
}

// Pure authorization is tested without launching an application or performing OS actions.
func authorizePress(_ request: UiRequest, _ snapshot: UiSnapshot) throws -> UiNode {
    guard request.pid == snapshot.pid, request.executable == snapshot.executable,
          request.launchIdentity == snapshot.launchIdentity
    else { throw UiFailure("identity_mismatch") }
    guard request.snapshotDigest == digest(try encoded(snapshot))
    else { throw UiFailure("stale_snapshot") }
    let matches = snapshot.nodes.filter { $0.path == request.path }
    guard matches.count == 1, let node = matches.first,
          node.label == request.label, !node.truncated
    else { throw UiFailure("target_mismatch") }
    guard node.role == "AXButton", node.enabled else { throw UiFailure("action_denied") }
    return node
}

func processLaunchIdentity(_ pid: Int32, _ seconds: UInt64, _ microseconds: UInt64) throws -> String {
    guard pid > 0, seconds > 0, microseconds < 1_000_000 else { throw UiFailure("target_unavailable") }
    return "\(pid):\(seconds):\(microseconds)"
}

@MainActor
final class NativeUi {
    private let deadline = ProcessInfo.processInfo.systemUptime + 7
    private var visited = 0
    private var elements: [String: AXUIElement] = [:]
    private var nodes: [UiNode] = []

    private func checkDeadline() throws {
        guard ProcessInfo.processInfo.systemUptime < deadline else { throw UiFailure("ui_unavailable") }
    }

    private func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        try checkDeadline()
        var result: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(element, name as CFString, &result)
        if status == .noValue || status == .attributeUnsupported { return nil }
        guard status == .success else { throw UiFailure("ui_unavailable") }
        return result
    }

    private func walk(_ element: AXUIElement, _ path: [Int]) throws {
        try checkDeadline()
        visited += 1
        guard visited <= maximumNodes, path.count <= maximumDepth
        else { throw UiFailure("snapshot_too_large") }
        let role = try attribute(element, "AXRole") as? String ?? ""
        let title = try attribute(element, "AXTitle") as? String ?? ""
        let description = try attribute(element, "AXDescription") as? String ?? ""
        let value = try attribute(element, "AXValue") as? String ?? ""
        let label = !title.isEmpty ? title : !description.isEmpty ? description : value
        let enabled = try attribute(element, "AXEnabled") as? Bool ?? false
        let actionable = ["AXButton", "AXTextField", "AXTextArea", "AXCheckBox", "AXLink", "AXPopUpButton"].contains(role)
        if !label.isEmpty || actionable {
            // Hash full text so equal prefixes cannot hide a changed context.
            let bytes = Data(label.utf8)
            let shortened = String(label.prefix(128))
            nodes.append(UiNode(path: path, role: role, label: shortened,
                                labelDigest: digest(bytes), truncated: shortened != label, enabled: enabled))
            elements[path.map(String.init).joined(separator: "/")] = element
        }
        let children = try attribute(element, "AXChildren") as? [AXUIElement] ?? []
        guard children.count <= maximumNodes else { throw UiFailure("snapshot_too_large") }
        for (index, child) in children.enumerated() { try walk(child, path + [index]) }
    }

    private func application(_ request: UiRequest) throws -> (NSRunningApplication, String) {
        guard let pid = request.pid, let expected = request.executable,
              let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              let url = app.executableURL
        else { throw UiFailure("target_unavailable") }
        let actual = url.resolvingSymlinksInPath().path
        guard actual == expected,
              URL(fileURLWithPath: expected).resolvingSymlinksInPath().path == expected
        else { throw UiFailure("identity_mismatch") }
        // LaunchServices omits launchDate for directly launched development binaries.
        // Use the public kernel process birth identity, never a PID-only fallback.
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_pid == UInt32(pid) else { throw UiFailure("target_unavailable") }
        return (app, try processLaunchIdentity(pid, info.pbi_start_tvsec, info.pbi_start_tvusec))
    }

    func inspect(_ request: UiRequest) throws -> UiSnapshot {
        guard AXIsProcessTrusted() else { throw UiFailure("accessibility_denied") }
        let (app, launch) = try application(request)
        let element = AXUIElementCreateApplication(app.processIdentifier)
        guard AXUIElementSetMessagingTimeout(element, 0.3) == .success
        else { throw UiFailure("ui_unavailable") }
        let windows = try attribute(element, "AXWindows") as? [AXUIElement] ?? []
        guard !windows.isEmpty else { throw UiFailure("window_unavailable") }
        guard windows.count == 1, let window = windows.first else { throw UiFailure("ambiguous_window") }
        guard try attribute(window, "AXTitle") as? String == "Maia"
        else { throw UiFailure("window_title_mismatch") }
        let windowInfo = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        let owned = windowInfo.filter {
            ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier &&
            ($0[kCGWindowLayer as String] as? Int) == 0
        }
        guard !owned.isEmpty else { throw UiFailure("window_unavailable") }
        guard owned.count == 1, let id = owned[0][kCGWindowNumber as String] as? UInt32
        else { throw UiFailure("ambiguous_window") }
        try walk(window, [])
        let (_, currentLaunch) = try application(request)
        guard currentLaunch == launch else { throw UiFailure("identity_mismatch") }
        return UiSnapshot(pid: app.processIdentifier, executable: request.executable!,
                          launchIdentity: launch, windowId: id, nodes: nodes)
    }

    func press(_ request: UiRequest, _ snapshot: UiSnapshot) throws {
        let node = try authorizePress(request, snapshot)
        let (_, launch) = try application(request)
        guard launch == snapshot.launchIdentity else { throw UiFailure("identity_mismatch") }
        guard let element = elements[node.path.map(String.init).joined(separator: "/")]
        else { throw UiFailure("target_mismatch") }
        var actions: CFArray?
        guard AXUIElementCopyActionNames(element, &actions) == .success,
              (actions as? [String])?.contains("AXPress") == true
        else { throw UiFailure("action_denied") }
        try checkDeadline()
        // OS accessibility action, never an SDK operation or renderer callback.
        // Failure cannot establish that no UI action occurred.
        guard AXUIElementPerformAction(element, "AXPress" as CFString) == .success
        else { throw UiFailure("outcome_unknown") }
    }
}

#if !NATIVE_UI_TESTING
@main
@MainActor
struct NativeUiMain {
    static func emit(_ value: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
              data.count <= maximumOutputBytes else {
            FileHandle.standardOutput.write(Data("{\"ok\":false,\"code\":\"outcome_unknown\"}\n".utf8))
            return
        }
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([10]))
    }

    static func main() {
        do {
            let request = try parseRequest(FileHandle.standardInput.readData(ofLength: maximumInputBytes + 1))
            if request.operation == "preflight" {
                emit(["ok": true, "schemaVersion": 1, "accessibilityTrusted": AXIsProcessTrusted(),
                      "screenCaptureAllowed": CGPreflightScreenCaptureAccess()])
                return
            }
            let driver = NativeUi()
            let snapshot = try driver.inspect(request)
            if request.operation == "press" {
                try driver.press(request, snapshot)
                emit(["ok": true, "schemaVersion": 1, "actionDispatched": true])
            } else {
                let data = try encoded(snapshot)
                emit(["ok": true, "schemaVersion": 1, "snapshotDigest": digest(data),
                      "snapshot": try JSONSerialization.jsonObject(with: data)])
            }
        } catch let failure as UiFailure {
            emit(["ok": false, "schemaVersion": 1, "code": failure.code])
        } catch {
            emit(["ok": false, "schemaVersion": 1, "code": "invalid_request"])
        }
    }
}
#endif
