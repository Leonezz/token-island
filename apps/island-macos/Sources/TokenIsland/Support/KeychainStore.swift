import Foundation

// MARK: - Local 0600 Credential Store & Per-Device Identity
//
// Stores per-device Cloud tokens (`ti_dev_...`) in `~/.token-island/credentials.json`
// with strict owner-only permissions (0700 directory, 0600 file) so `TokenIsland.app`
// never triggers macOS login Keychain authorization prompts on launch or across updates.
// Also manages `~/.token-island/device.json` so both Swift and the bundled Node
// collector report the exact same `deviceId` for multi-Mac additive sync.

enum KeychainStore {
    private struct StoredCredentials: Codable {
        var apiKey: String
    }

    static var filePath: String {
        if let explicitHome = ProcessInfo.processInfo.environment["TOKEN_ISLAND_HOME"], !explicitHome.isEmpty {
            return NSString(string: explicitHome).expandingTildeInPath + "/credentials.json"
        }
        return IslandConfig.expandTilde("~/.token-island/credentials.json")
    }

    @discardableResult
    static func saveAPIKey(_ apiKey: String) -> Bool {
        let trimmed = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }

        let url = URL(fileURLWithPath: filePath)
        let dir = url.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let data = try JSONEncoder().encode(StoredCredentials(apiKey: trimmed))
            try data.write(to: url, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            return true
        } catch {
            return false
        }
    }

    nonisolated static func readAPIKey(fallbackConfigPath: String? = nil) -> String? {
        let credURL = URL(fileURLWithPath: filePath)
        if let data = FileManager.default.contents(atPath: credURL.path),
           let decoded = try? JSONDecoder().decode(StoredCredentials.self, from: data) {
            let trimmed = decoded.apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }

        // Fallback to config.json if user logged in via CLI (`tokenisland login` / `register`)
        let cfgPath = fallbackConfigPath ?? IslandConfig.expandTilde("~/.token-island/config.json")
        if let rawData = FileManager.default.contents(atPath: cfgPath),
           let root = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any],
           let cloud = root["cloud"] as? [String: Any],
           let fileKey = cloud["apiKey"] as? String {
            let trimmed = fileKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return nil
    }

    @discardableResult
    static func deleteAPIKey() -> Bool {
        let path = filePath
        guard FileManager.default.fileExists(atPath: path) else { return true }
        do {
            try FileManager.default.removeItem(atPath: path)
            return true
        } catch {
            return false
        }
    }
}

struct LocalDeviceIdentity: Codable {
    var deviceId: String
    var deviceName: String
    var platform: String
}

enum DeviceIdentityStore {
    static var filePath: String {
        if let explicitHome = ProcessInfo.processInfo.environment["TOKEN_ISLAND_HOME"], !explicitHome.isEmpty {
            return NSString(string: explicitHome).expandingTildeInPath + "/device.json"
        }
        return IslandConfig.expandTilde("~/.token-island/device.json")
    }

    static func loadOrCreate() -> LocalDeviceIdentity {
        let path = filePath
        let hostName = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        #if arch(arm64)
        let archName = "darwin-arm64"
        #else
        let archName = "darwin-x64"
        #endif

        if let data = FileManager.default.contents(atPath: path),
           let decoded = try? JSONDecoder().decode(LocalDeviceIdentity.self, from: data),
           decoded.deviceId.count >= 4 {
            return decoded
        }

        var rng = SystemRandomNumberGenerator()
        let bytes = (0..<8).map { _ in UInt8.random(in: 0...255, using: &rng) }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        let created = LocalDeviceIdentity(
            deviceId: "dev_\(hex)",
            deviceName: hostName.isEmpty ? "Mac" : hostName,
            platform: archName
        )

        let url = URL(fileURLWithPath: path)
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        if let encoded = try? JSONEncoder().encode(created) {
            try? encoded.write(to: url, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        }
        return created
    }
}
