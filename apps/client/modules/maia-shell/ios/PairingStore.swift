import CryptoKit
import Foundation
import Security

/// One pairing this shell holds: the Node's origin, the credential its
/// one-time code redeemed, and the pairing's ID. It lives in the Keychain,
/// on this device alone and readable after the first unlock; the page never
/// reads it.
struct Pairing: Codable, Equatable {
  let origin: String
  let credential: String
  let pairingId: String
}

/// The pairings, one Keychain item per Node (`node:<id>`, the ID a digest
/// of its origin, so pairing the same Node again replaces it), with the
/// Node's name as the item's non-secret label, and the `active` item naming
/// the Node the shell opens on. A pairing kept under the single `node`
/// account of an older shell moves to its own item at the first read.
enum PairingStore {
  private static let service = "dev.maia.mobile.pairing"
  private static let legacy = "node"
  private static let active = "active"
  private static let nodePrefix = "node:"

  private static func query(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  private static func read(_ account: String) -> Data? {
    var request = query(account)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess else { return nil }
    return item as? Data
  }

  /// Replaces the item in place, or adds it; false when the Keychain refused
  /// it. A refused update leaves the old item whole.
  private static func write(_ account: String, _ data: Data, label: String? = nil) -> Bool {
    var attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    if let label { attributes[kSecAttrLabel as String] = label }
    let updated = SecItemUpdate(query(account) as CFDictionary, attributes as CFDictionary)
    guard updated == errSecItemNotFound else { return updated == errSecSuccess }
    let item = query(account).merging(attributes) { _, new in new }
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  private static func delete(_ account: String) -> Bool {
    let deleted = SecItemDelete(query(account) as CFDictionary)
    return deleted == errSecSuccess || deleted == errSecItemNotFound
  }

  /// The ID of the Node at `origin`: 16 hex digits of its digest.
  static func id(of origin: String) -> String {
    SHA256.hash(data: Data(origin.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
  }

  /// Moves an older shell's one pairing to its own item, once.
  private static func migrate() {
    guard let data = read(legacy) else { return }
    if let pairing = try? JSONDecoder().decode(Pairing.self, from: data), !save(pairing) { return }
    _ = delete(legacy)
  }

  /// Every paired Node's ID and name, read from the items' attributes: no
  /// credential leaves the Keychain to list them.
  static func list() -> [(id: String, label: String)] {
    migrate()
    let request: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecReturnAttributes as String: true,
      kSecMatchLimit as String: kSecMatchLimitAll,
    ]
    var items: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &items) == errSecSuccess,
      let found = items as? [[String: Any]]
    else { return [] }
    return found.compactMap { item -> (id: String, label: String)? in
      guard let account = item[kSecAttrAccount as String] as? String, account.hasPrefix(nodePrefix)
      else { return nil }
      let id = String(account.dropFirst(nodePrefix.count))
      return (id, item[kSecAttrLabel as String] as? String ?? id)
    }.sorted { $0.label < $1.label }
  }

  /// The Node the shell opens on: the one picked last while it stays paired, else the first listed.
  static func activeId() -> String? {
    let nodes = list()
    let picked = read(active).flatMap { String(data: $0, encoding: .utf8) }
    return nodes.first { $0.id == picked }?.id ?? nodes.first?.id
  }

  /// The pairing a page's target names: the active Node's for none or `local`, a kept Node's for `paired:<id>`.
  static func load(target: Any? = nil) -> Pairing? {
    switch target {
    case nil, "local" as String: return activeId().flatMap { load(id: $0) }
    case let text as String where text.hasPrefix("paired:"): return load(id: String(text.dropFirst(7)))
    default: return nil
    }
  }

  static func load(id: String) -> Pairing? {
    read(nodePrefix + id).flatMap { try? JSONDecoder().decode(Pairing.self, from: $0) }
  }

  /// Keeps `pairing` as its Node's item and makes that Node the active one.
  static func save(_ pairing: Pairing) -> Bool {
    guard let data = try? JSONEncoder().encode(pairing), let origin = URL(string: pairing.origin),
      let host = origin.host
    else { return false }
    let id = Self.id(of: pairing.origin)
    let label = origin.port.map { "\(host):\($0)" } ?? host
    return write(nodePrefix + id, data, label: label) && select(id)
  }

  /// Makes a kept Node the active one; false when none is kept under `id`.
  /// It reads the items' attributes, never a credential.
  static func select(_ id: String) -> Bool {
    list().contains { $0.id == id } && write(active, Data(id.utf8))
  }

  /// Deletes the pairing kept for `id`, the active one without it; true when
  /// none is kept now. When it was the active one, the next Node listed
  /// becomes active, or the `active` item goes with the last pairing.
  static func forget(id: String? = nil) -> Bool {
    guard let id = id ?? activeId() else { return true }
    guard delete(nodePrefix + id) else { return false }
    guard read(active).flatMap({ String(data: $0, encoding: .utf8) }) == id else { return true }
    guard let next = list().first?.id else { return delete(active) }
    return write(active, Data(next.utf8))
  }

  /// Forgets `pairing` when it is still the one kept for its Node, so a
  /// refusal of an older credential never removes a pairing made since, nor
  /// another Node's.
  @discardableResult
  static func forget(_ pairing: Pairing) -> Bool {
    let id = Self.id(of: pairing.origin)
    guard load(id: id) == pairing else { return false }
    return forget(id: id)
  }
}
