import CryptoKit
import Foundation
import Security

enum QuietlineVaultError: Error {
    case keychain(OSStatus)
    case invalidKey
    case missingCombinedCiphertext
}

/// Call on one serialized native executor. Keep the file in an app-private,
/// backup-excluded directory. The key stays inside the native layer.
struct QuietlineStateVault {
    let file: URL
    private let aad = Data("Quietline iOS state v1".utf8)
    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.quietline.mobile",
        kSecAttrAccount as String: "state-wrapping-key-v1"
    ]

    private func key(create: Bool) throws -> SymmetricKey {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecSuccess {
            guard let data = result as? Data, data.count == 32 else {
                throw QuietlineVaultError.invalidKey
            }
            return SymmetricKey(data: data)
        }
        guard status == errSecItemNotFound && create else {
            throw QuietlineVaultError.keychain(status)
        }
        let generated = SymmetricKey(size: .bits256)
        var item = query
        item[kSecValueData as String] = generated.withUnsafeBytes { Data($0) }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let added = SecItemAdd(item as CFDictionary, nil)
        if added == errSecDuplicateItem { return try key(create: false) }
        guard added == errSecSuccess else { throw QuietlineVaultError.keychain(added) }
        return generated
    }

    func read() throws -> Data? {
        let encrypted: Data
        do {
            encrypted = try Data(contentsOf: file)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            error.code == NSFileReadNoSuchFileError {
            return nil
        }
        let box = try AES.GCM.SealedBox(combined: encrypted)
        return try AES.GCM.open(box, using: key(create: false), authenticating: aad)
    }

    func write(_ state: Data) throws {
        let hasState = FileManager.default.fileExists(atPath: file.path)
        let box = try AES.GCM.seal(state, using: key(create: !hasState), authenticating: aad)
        guard let encrypted = box.combined else { throw QuietlineVaultError.missingCombinedCiphertext }
        try encrypted.write(to: file, options: [.atomic, .completeFileProtection])
    }
}
