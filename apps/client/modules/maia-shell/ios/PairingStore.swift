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

  /// Replaces the pairing; false when the Keychain refused it.
  static func save(_ pairing: Pairing) -> Bool {
    guard let data = try? JSONEncoder().encode(pairing) else { return false }
    SecItemDelete(query as CFDictionary)
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }
}
