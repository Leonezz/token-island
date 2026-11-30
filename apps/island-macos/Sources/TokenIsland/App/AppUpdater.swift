import AppKit
import CryptoKit
import Foundation

// MARK: - Native OTA Updater (GitHub Releases)
//
// Zero-dependency self-updater for Token Island:
//  1. Checks `https://api.github.com/repos/Leonezz/token-island/releases/latest`
//     on launch (after a short delay), every 4 hours, and on manual user request.
//  2. Compares SemVer against the running bundle's `CFBundleShortVersionString`.
//  3. Downloads `TokenIsland-<version>-universal-mac.zip`, verifies SHA-256
//     against `SHA256SUMS.txt` when present, extracts with `ditto`, verifies
//     `codesign --verify --deep --strict`, then spawns a detached shell helper
//     that waits for PID exit, swaps the `.app` bundle atomically, and relaunches.

struct ReleaseInfo: Equatable, Sendable {
    let version: String
    let tagName: String
    let htmlURL: URL
    let downloadURL: URL?
    let assetName: String?
    let checksumURL: URL?
    let notes: String
}

enum UpdateState: Equatable {
    case idle
    case checking
    case upToDate(checkedAt: Date)
    case available(ReleaseInfo)
    case downloading(ReleaseInfo, progress: Double)
    case installing(ReleaseInfo)
    case failed(message: String, release: ReleaseInfo?)

    var availableRelease: ReleaseInfo? {
        switch self {
        case .available(let info), .downloading(let info, _), .installing(let info):
            return info
        case .failed(_, let info):
            return info
        case .idle, .checking, .upToDate:
            return nil
        }
    }

    var hasUpdate: Bool {
        availableRelease != nil
    }

    var isBusy: Bool {
        switch self {
        case .checking, .downloading, .installing:
            return true
        default:
            return false
        }
    }
}

// MARK: - Semantic Version Comparison

struct SemVer: Comparable, Equatable {
    let major: Int
    let minor: Int
    let patch: Int
    let prerelease: [String]

    init?(_ raw: String) {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("v") || text.hasPrefix("V") {
            text.removeFirst()
        }
        if let plusIndex = text.firstIndex(of: "+") {
            text = String(text[..<plusIndex])
        }
        let mainAndPre = text.split(separator: "-", maxSplits: 1).map(String.init)
        let parts = mainAndPre[0].split(separator: ".").compactMap { Int($0) }
        guard !parts.isEmpty else { return nil }
        self.major = parts[0]
        self.minor = parts.count > 1 ? parts[1] : 0
        self.patch = parts.count > 2 ? parts[2] : 0
        if mainAndPre.count > 1 && !mainAndPre[1].isEmpty {
            self.prerelease = mainAndPre[1].split(separator: ".").map(String.init)
        } else {
            self.prerelease = []
        }
    }

    static func < (lhs: SemVer, rhs: SemVer) -> Bool {
        if lhs.major != rhs.major { return lhs.major < rhs.major }
        if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
        if lhs.patch != rhs.patch { return lhs.patch < rhs.patch }

        // Release > prerelease (e.g. 0.5.0 > 0.5.0-beta.1)
        if lhs.prerelease.isEmpty && rhs.prerelease.isEmpty { return false }
        if lhs.prerelease.isEmpty { return false }
        if rhs.prerelease.isEmpty { return true }

        let count = max(lhs.prerelease.count, rhs.prerelease.count)
        for i in 0..<count {
            if i >= lhs.prerelease.count { return true }
            if i >= rhs.prerelease.count { return false }
            let a = lhs.prerelease[i]
            let b = rhs.prerelease[i]
            if a == b { continue }
            if let ai = Int(a), let bi = Int(b) {
                return ai < bi
            }
            return a < b
        }
        return false
    }
}

// MARK: - GitHub API DTO

private struct GitHubReleaseResponse: Decodable {
    struct Asset: Decodable {
        let name: String
        let browserDownloadURL: String

        enum CodingKeys: String, CodingKey {
            case name
            case browserDownloadURL = "browser_download_url"
        }
    }

    let tagName: String
    let htmlURL: String
    let body: String?
    let draft: Bool?
    let prerelease: Bool?
    let assets: [Asset]

    enum CodingKeys: String, CodingKey {
        case tagName = "tag_name"
        case htmlURL = "html_url"
        case body
        case draft
        case prerelease
        case assets
    }
}

// MARK: - Updater Coordinator

@MainActor
final class AppUpdater: ObservableObject {

    static let repoSlug = "Leonezz/token-island"
    static let latestReleaseURL = URL(string: "https://api.github.com/repos/\(repoSlug)/releases/latest")!
    static let checkInterval: TimeInterval = 4 * 60 * 60 // 4 hours
    static let initialDelay: TimeInterval = 12

    @Published private(set) var state: UpdateState = .idle

    var onToast: ((String) -> Void)?

    private var scheduleTask: Task<Void, Never>?
    private var activeTask: Task<Void, Never>?

    deinit {
        scheduleTask?.cancel()
        activeTask?.cancel()
    }

    // MARK: Lifecycle

    func startPeriodicChecks() {
        guard scheduleTask == nil else { return }
        scheduleTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.initialDelay * 1_000_000_000))
            while !Task.isCancelled {
                await self?.checkForUpdates(userInitiated: false)
                try? await Task.sleep(nanoseconds: UInt64(Self.checkInterval * 1_000_000_000))
            }
        }
    }

    func stop() {
        scheduleTask?.cancel()
        scheduleTask = nil
        activeTask?.cancel()
        activeTask = nil
    }

    // MARK: Check

    func checkForUpdates(userInitiated: Bool) async {
        guard !state.isBusy else { return }
        let previousRelease = state.availableRelease

        if userInitiated {
            state = .checking
            onToast?("Checking for updates…")
        }

        var request = URLRequest(url: Self.latestReleaseURL)
        request.httpMethod = "GET"
        request.timeoutInterval = 12
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("TokenIsland/\(DS.version)", forHTTPHeaderField: "User-Agent")

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw UpdaterError.network("Invalid response from GitHub")
            }
            guard (200..<300).contains(http.statusCode) else {
                throw UpdaterError.network("GitHub API HTTP \(http.statusCode)")
            }

            let release = try JSONDecoder().decode(GitHubReleaseResponse.self, from: data)
            if release.draft == true {
                state = .upToDate(checkedAt: Date())
                if userInitiated { onToast?("You’re up to date (v\(DS.version))") }
                return
            }

            let remoteVersionString = release.tagName.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let remoteSemVer = SemVer(remoteVersionString),
                  let currentSemVer = SemVer(DS.version),
                  let htmlURL = URL(string: release.htmlURL) else {
                throw UpdaterError.network("Unable to parse release version \(release.tagName)")
            }

            if remoteSemVer > currentSemVer {
                let zipAsset = release.assets.first(where: {
                    $0.name.hasSuffix("-universal-mac.zip") || $0.name.hasSuffix(".zip")
                })
                let checksumAsset = release.assets.first(where: {
                    $0.name.uppercased().contains("SHA256")
                })
                let info = ReleaseInfo(
                    version: remoteVersionString.hasPrefix("v") ? String(remoteVersionString.dropFirst()) : remoteVersionString,
                    tagName: remoteVersionString,
                    htmlURL: htmlURL,
                    downloadURL: zipAsset.flatMap { URL(string: $0.browserDownloadURL) },
                    assetName: zipAsset?.name,
                    checksumURL: checksumAsset.flatMap { URL(string: $0.browserDownloadURL) },
                    notes: release.body ?? ""
                )
                state = .available(info)
                Logger.info("updater: new release available \(info.tagName) (current v\(DS.version))")
                if userInitiated {
                    onToast?("Update \(info.tagName) available")
                }
            } else {
                state = .upToDate(checkedAt: Date())
                if userInitiated {
                    onToast?("Token Island v\(DS.version) is up to date")
                }
            }
        } catch {
            Logger.info("updater: check failed: \(error.localizedDescription)")
            if userInitiated {
                state = .failed(message: error.localizedDescription, release: previousRelease)
                onToast?("Update check failed")
            } else if let previousRelease {
                state = .available(previousRelease)
            }
        }
    }

    // MARK: Install OTA

    func startUpdate(_ release: ReleaseInfo? = nil) {
        guard !state.isBusy else { return }
        guard let target = release ?? state.availableRelease else {
            Task { await checkForUpdates(userInitiated: true) }
            return
        }
        guard let downloadURL = target.downloadURL else {
            NSWorkspace.shared.open(target.htmlURL)
            onToast?("Opened release \(target.tagName) in browser")
            return
        }

        // If not running from an installed .app bundle (e.g. `swift run`), open browser instead.
        guard let currentAppURL = Self.writableCurrentAppBundleURL() else {
            NSWorkspace.shared.open(target.htmlURL)
            onToast?("Opened \(target.tagName) — install into /Applications for 1-click OTA")
            return
        }

        activeTask?.cancel()
        activeTask = Task { [weak self] in
            await self?.downloadAndInstall(release: target, downloadURL: downloadURL, targetAppURL: currentAppURL)
        }
    }

    func openReleasePage(_ release: ReleaseInfo? = nil) {
        if let url = (release ?? state.availableRelease)?.htmlURL {
            NSWorkspace.shared.open(url)
        } else if let fallback = URL(string: "https://github.com/\(Self.repoSlug)/releases") {
            NSWorkspace.shared.open(fallback)
        }
    }

    private func downloadAndInstall(release: ReleaseInfo, downloadURL: URL, targetAppURL: URL) async {
        state = .downloading(release, progress: 0.02)
        onToast?("Downloading \(release.tagName)…")

        let fm = FileManager.default
        let stagingRoot = fm.temporaryDirectory
            .appendingPathComponent("token-island-update-\(UUID().uuidString)", isDirectory: true)
        let zipURL = stagingRoot.appendingPathComponent(release.assetName ?? "TokenIsland.zip")
        let extractDir = stagingRoot.appendingPathComponent("extracted", isDirectory: true)

        do {
            try fm.createDirectory(at: extractDir, withIntermediateDirectories: true)

            // 1. Stream download with live progress
            var request = URLRequest(url: downloadURL)
            request.timeoutInterval = 120
            request.setValue("TokenIsland/\(DS.version)", forHTTPHeaderField: "User-Agent")

            let (asyncBytes, response) = try await URLSession.shared.bytes(for: request)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                throw UpdaterError.download("Download failed from GitHub")
            }

            let expectedBytes = http.expectedContentLength
            fm.createFile(atPath: zipURL.path, contents: nil)
            let handle = try FileHandle(forWritingTo: zipURL)
            defer { try? handle.close() }

            var hasher = SHA256()
            var received: Int64 = 0
            var buffer = Data()
            buffer.reserveCapacity(64 * 1024)
            var lastReportedProgress: Double = 0

            for try await byte in asyncBytes {
                if Task.isCancelled { throw CancellationError() }
                buffer.append(byte)
                if buffer.count >= 64 * 1024 {
                    handle.write(buffer)
                    hasher.update(data: buffer)
                    received += Int64(buffer.count)
                    buffer.removeAll(keepingCapacity: true)
                    if expectedBytes > 0 {
                        let p = min(0.98, Double(received) / Double(expectedBytes))
                        if p - lastReportedProgress >= 0.02 {
                            lastReportedProgress = p
                            state = .downloading(release, progress: p)
                        }
                    }
                }
            }
            if !buffer.isEmpty {
                handle.write(buffer)
                hasher.update(data: buffer)
                received += Int64(buffer.count)
            }
            try handle.close()

            state = .installing(release)
            onToast?("Verifying \(release.tagName)…")

            // 2. Verify SHA-256 against SHA256SUMS.txt if published
            let actualHash = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            if let checksumURL = release.checksumURL, let assetName = release.assetName {
                if let expectedHash = try await fetchExpectedSHA256(from: checksumURL, assetName: assetName) {
                    guard actualHash.caseInsensitiveCompare(expectedHash) == .orderedSame else {
                        throw UpdaterError.verification("SHA-256 checksum mismatch for \(assetName)")
                    }
                    Logger.info("updater: SHA-256 verified (\(actualHash.prefix(12))…)")
                }
            }

            // 3. Extract ZIP via ditto
            try await Self.runProcess("/usr/bin/ditto", arguments: ["-x", "-k", zipURL.path, extractDir.path])

            // Locate TokenIsland.app inside extracted directory
            guard let extractedApp = Self.locateAppBundle(in: extractDir) else {
                throw UpdaterError.install("Downloaded archive does not contain TokenIsland.app")
            }

            // 4. Verify code signature of the new bundle before replacing
            try await Self.runProcess(
                "/usr/bin/codesign",
                arguments: ["--verify", "--deep", "--strict", extractedApp.path]
            )
            Logger.info("updater: codesign verified for \(extractedApp.lastPathComponent)")

            // 5. Spawn detached swap-and-relaunch script, then quit current app
            try Self.launchSwapHelper(
                pid: ProcessInfo.processInfo.processIdentifier,
                sourceApp: extractedApp,
                destinationApp: targetAppURL,
                stagingRoot: stagingRoot
            )

            onToast?("Restarting into \(release.tagName)…")
            try? await Task.sleep(nanoseconds: 250_000_000)
            NSApp.terminate(nil)
        } catch is CancellationError {
            try? fm.removeItem(at: stagingRoot)
            state = .available(release)
        } catch {
            try? fm.removeItem(at: stagingRoot)
            Logger.error("updater: install failed: \(error.localizedDescription)")
            state = .failed(message: error.localizedDescription, release: release)
            onToast?("Update failed: \(error.localizedDescription)")
        }
    }

    // MARK: Helpers

    private func fetchExpectedSHA256(from url: URL, assetName: String) async throws -> String? {
        var req = URLRequest(url: url)
        req.timeoutInterval = 10
        req.setValue("TokenIsland/\(DS.version)", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let content = String(data: data, encoding: .utf8) else {
            return nil
        }
        for rawLine in content.split(separator: "\n") {
            let parts = rawLine.split(whereSeparator: { $0 == " " || $0 == "\t" })
            guard parts.count >= 2 else { continue }
            let hash = String(parts[0])
            let file = String(parts[1]).trimmingCharacters(in: CharacterSet(charactersIn: "*"))
            if file == assetName || file.hasSuffix("/\(assetName)") {
                return hash
            }
        }
        return nil
    }

    /// Returns the running `.app` bundle URL if it is an actual `.app` bundle
    /// located in a writable directory (not a read-only DMG mount or dev build).
    private static func writableCurrentAppBundleURL() -> URL? {
        let bundleURL = Bundle.main.bundleURL.standardizedFileURL
        guard bundleURL.pathExtension == "app" else { return nil }
        guard !bundleURL.path.hasPrefix("/Volumes/") else { return nil }
        let parentDir = bundleURL.deletingLastPathComponent().path
        guard FileManager.default.isWritableFile(atPath: parentDir) else { return nil }
        return bundleURL
    }

    private static func locateAppBundle(in directory: URL) -> URL? {
        let direct = directory.appendingPathComponent("TokenIsland.app")
        if FileManager.default.fileExists(atPath: direct.path) {
            return direct
        }
        guard let enumerator = FileManager.default.enumerator(
            at: directory,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return nil
        }
        for case let url as URL in enumerator {
            if url.pathExtension == "app" {
                return url
            }
        }
        return nil
    }

    private static func runProcess(_ launchPath: String, arguments: [String]) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            DispatchQueue.global(qos: .userInitiated).async {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: launchPath)
                proc.arguments = arguments
                let stderr = Pipe()
                proc.standardError = stderr
                proc.standardOutput = Pipe()
                do {
                    try proc.run()
                    proc.waitUntilExit()
                    if proc.terminationStatus == 0 {
                        continuation.resume()
                    } else {
                        let msg = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
                            .trimmingCharacters(in: .whitespacesAndNewlines) ?? "exit \(proc.terminationStatus)"
                        continuation.resume(throwing: UpdaterError.install("\(URL(fileURLWithPath: launchPath).lastPathComponent): \(msg)"))
                    }
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private static func launchSwapHelper(
        pid: Int32,
        sourceApp: URL,
        destinationApp: URL,
        stagingRoot: URL
    ) throws {
        let script = """
        #!/bin/sh
        set -e
        PID="$1"
        SRC="$2"
        DST="$3"
        STAGING="$4"
        BACKUP="${DST}.backup.$$"

        # Wait up to 15s for the running app to exit cleanly
        i=0
        while kill -0 "$PID" 2>/dev/null; do
            i=$((i + 1))
            if [ "$i" -ge 150 ]; then break; fi
            sleep 0.1
        done

        rm -rf "$BACKUP"
        if [ -d "$DST" ]; then
            mv "$DST" "$BACKUP"
        fi

        if mv "$SRC" "$DST"; then
            xattr -dr com.apple.quarantine "$DST" 2>/dev/null || true
            rm -rf "$BACKUP"
        else
            if [ -d "$BACKUP" ]; then
                mv "$BACKUP" "$DST" || true
            fi
            rm -rf "$STAGING"
            exit 1
        fi

        rm -rf "$STAGING"
        /usr/bin/open -n "$DST"
        """

        let scriptURL = stagingRoot.appendingPathComponent("apply-update.sh")
        try script.write(to: scriptURL, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptURL.path)

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = [scriptURL.path, "\(pid)", sourceApp.path, destinationApp.path, stagingRoot.path]
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        try proc.run()
    }

    private enum UpdaterError: LocalizedError {
        case network(String)
        case download(String)
        case verification(String)
        case install(String)

        var errorDescription: String? {
            switch self {
            case .network(let m), .download(let m), .verification(let m), .install(let m):
                return m
            }
        }
    }
}
