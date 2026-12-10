import Foundation
import Security

/// The one pairing this shell holds: the Node's origin, the credential its
/// one-time code redeemed, and the pairing's ID. It lives in the Keychain,
/// on this device alone and readable after the first unlock; the page never
/// reads it.
struct Pairing: Codable, Equatable {
  let origin: String
  let credential: String
  let pairingId: String
}

enum PairingStore {
  private static let service = "dev.maia.mobile.pairing"
  private static let account = "node"

  private static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  static func load() -> Pairing? {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else { return nil }
    return try? JSONDecoder().decode(Pairing.self, from: data)
  }

  /// Deletes the pairing kept, whichever it is; true when none is kept now.
  static func forget() -> Bool {
    let deleted = SecItemDelete(query as CFDictionary)
    return deleted == errSecSuccess || deleted == errSecItemNotFound
  }

  /// Replaces the pairing in place, or adds it when none is kept; false when
  /// the Keychain refused it. A refused update leaves the old pairing whole.
  static func save(_ pairing: Pairing) -> Bool {
    guard let data = try? JSONEncoder().encode(pairing) else { return false }
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let updated = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    guard updated == errSecItemNotFound else { return updated == errSecSuccess }
    let item = query.merging(attributes) { _, new in new }
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  /// Forgets `pairing` when it is still the one kept, so a refusal of an
  /// older credential never removes a pairing made since.
  @discardableResult
  static func forget(_ pairing: Pairing) -> Bool {
    guard load() == pairing else { return false }
    return forget()
  }
}
