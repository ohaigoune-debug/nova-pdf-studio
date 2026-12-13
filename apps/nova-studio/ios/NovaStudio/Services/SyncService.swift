import Foundation
import SwiftData
import Network
import UIKit
import CryptoKit
import Observation

enum Keychain {
    static func set(_ value: String?, for key: String) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "nova.studio", kSecAttrAccount as String: key]
        SecItemDelete(base as CFDictionary)
        guard let value, !value.isEmpty else { return }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func get(_ key: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "nova.studio",
                                kSecAttrAccount as String: key, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
}

struct APIError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { status == 401 ? "مفتاح التطبيق غير صحيح" : "خطأ من الخادم (\(status)): \(message)" }
}

/// Talks to the Nova Studio server: pulls scripts written by Claude, pushes local scripts,
/// uploads approved takes with resumable chunks, and downloads finished reels.
@MainActor
@Observable
final class SyncService {
    static let shared = SyncService()

    private(set) var isSyncing = false
    private(set) var lastSync: Date? = UserDefaults.standard.object(forKey: "sync.last") as? Date
    private(set) var lastError: String?
    private(set) var isOnline = true
    private(set) var uploadProgress: [UUID: Double] = [:]
    var newScriptsFromClaude = 0

    var serverURL: String {
        get { UserDefaults.standard.string(forKey: "server.url") ?? "" }
        set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/")), forKey: "server.url") }
    }
    var token: String {
        get { Keychain.get("app.token") ?? "" }
        set { Keychain.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), for: "app.token") }
    }
    var isConfigured: Bool { URL(string: serverURL)?.scheme == "https" && !token.isEmpty }
    var mcpURL: String { serverURL.isEmpty ? "" : serverURL + "/mcp" }
    /// Upload every finished take, not only approved ones.
    var uploadAllTakes: Bool {
        get { UserDefaults.standard.bool(forKey: "sync.uploadAll") }
        set { UserDefaults.standard.set(newValue, forKey: "sync.uploadAll") }
    }

    @ObservationIgnored private var container: ModelContainer?
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private var uploading = Set<UUID>()
    @ObservationIgnored private let chunkSize = 8 * 1024 * 1024
    @ObservationIgnored private lazy var session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 120
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    func attach(_ container: ModelContainer) {
        self.container = container
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self else { return }
                let online = path.status == .satisfied
                let cameBack = online && !self.isOnline
                self.isOnline = online
                if cameBack { await self.syncNow() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "nova.net"))
    }

    private var context: ModelContext? { container?.mainContext }

    // MARK: HTTP

    private func request(_ path: String, method: String = "GET", json: Any? = nil, body: Data? = nil, headers: [String: String] = [:]) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: serverURL + path) else { throw APIError(status: 0, message: "عنوان الخادم غير صالح") }
        var r = URLRequest(url: url)
        r.httpMethod = method
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        headers.forEach { r.setValue($0.value, forHTTPHeaderField: $0.key) }
        if let json {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: json)
        } else if let body {
            r.httpBody = body
        }
        let (data, resp) = try await session.data(for: r)
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "no response") }
        return (data, http)
    }

    private func jsonObject(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:] }

    func testConnection() async -> Result<String, Error> {
        do {
            let (d, r) = try await request("/api/me")
            guard r.statusCode == 200 else { throw APIError(status: r.statusCode, message: String(data: d, encoding: .utf8) ?? "") }
            return .success("متصل ✓ — " + ((jsonObject(d)["version"] as? String).map { "الخادم \($0)" } ?? ""))
        } catch { return .failure(error) }
    }

    // MARK: Sync

    func syncNow() async {
        guard isConfigured, !isSyncing, let ctx = context else { return }
        isSyncing = true
        defer { isSyncing = false }
        do {
            try await pushProjects(ctx)
            try await pushScripts(ctx)
            try await pull(ctx)
            lastError = nil
            lastSync = .now
            UserDefaults.standard.set(lastSync, forKey: "sync.last")
            Task { await self.processUploadQueue() }
            Task { await self.downloadPendingReels() }
        } catch {
            lastError = error.localizedDescription
        }
    }

    private func pushProjects(_ ctx: ModelContext) async throws {
        let dirty = try ctx.fetch(FetchDescriptor<Project>(predicate: #Predicate { $0.needsPush }))
        for p in dirty {
            let (d, r) = try await request("/api/projects/\(p.id.uuidString.lowercased())", method: "PUT", json: ["title": p.title, "description": p.detail, "status": p.statusRaw])
            guard r.statusCode < 300 else { throw APIError(status: r.statusCode, message: String(data: d, encoding: .utf8) ?? "") }
            p.needsPush = false
        }
        try ctx.save()
    }

    private func pushScripts(_ ctx: ModelContext) async throws {
        let dirty = try ctx.fetch(FetchDescriptor<Script>(predicate: #Predicate { $0.dirty }))
        for s in dirty {
            let id = s.id.uuidString.lowercased()
            if s.deletedLocally {
                let (_, r) = try await request("/api/scripts/\(id)", method: "DELETE")
                guard r.statusCode < 300 || r.statusCode == 404 else { throw APIError(status: r.statusCode, message: "") }
                ctx.delete(s)
                continue
            }
            var body: [String: Any] = ["title": s.title, "body": s.body, "notes": s.notes]
            body["project_id"] = s.project?.id.uuidString.lowercased() ?? NSNull()
            body["target_duration"] = s.targetDuration ?? NSNull()
            let (d, r) = try await request("/api/scripts/\(id)", method: "PUT", json: body)
            guard r.statusCode < 300 else { throw APIError(status: r.statusCode, message: String(data: d, encoding: .utf8) ?? "") }
            s.version = jsonObject(d)["version"] as? Int ?? s.version
            s.dirty = false
        }
        try ctx.save()
    }

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func pull(_ ctx: ModelContext) async throws {
        let since = UserDefaults.standard.string(forKey: "sync.since")
        let q = since.map { "?since=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0) } ?? ""
        let (d, r) = try await request("/api/sync" + q)
        guard r.statusCode == 200 else { throw APIError(status: r.statusCode, message: String(data: d, encoding: .utf8) ?? "") }
        let root = jsonObject(d)

        var projectsById: [UUID: Project] = [:]
        for p in try ctx.fetch(FetchDescriptor<Project>()) { projectsById[p.id] = p }
        for o in root["projects"] as? [[String: Any]] ?? [] {
            guard let id = (o["id"] as? String).flatMap(UUID.init(uuidString:)) else { continue }
            let p = projectsById[id] ?? {
                let n = Project(id: id, title: o["title"] as? String ?? "", needsPush: false)
                ctx.insert(n); projectsById[id] = n; return n
            }()
            if !p.needsPush {
                p.title = o["title"] as? String ?? p.title
                p.detail = o["description"] as? String ?? p.detail
                p.statusRaw = o["status"] as? String ?? p.statusRaw
            }
        }

        var newFromClaude = 0
        for o in root["scripts"] as? [[String: Any]] ?? [] {
            guard let id = (o["id"] as? String).flatMap(UUID.init(uuidString:)) else { continue }
            let existing = try ctx.fetch(FetchDescriptor<Script>(predicate: #Predicate { $0.id == id })).first
            if (o["deleted"] as? Bool) == true {
                if let existing, !existing.dirty { existing.deletedLocally = true }
                continue
            }
            let version = o["version"] as? Int ?? 1
            let project = (o["project_id"] as? String).flatMap(UUID.init(uuidString:)).flatMap { projectsById[$0] }
            if let s = existing {
                // Local unsent edits win; otherwise take the newer server version.
                guard !s.dirty, version > s.version || s.deletedLocally else { continue }
                s.title = o["title"] as? String ?? s.title
                s.body = o["body"] as? String ?? s.body
                s.notes = o["notes"] as? String ?? s.notes
                s.targetDuration = o["target_duration"] as? Double
                s.project = project
                s.version = version
                s.deletedLocally = false
                s.updatedAt = .now
                if (o["source"] as? String) == "claude" { s.isNewFromClaude = true; newFromClaude += 1 }
            } else {
                let s = Script(id: id, title: o["title"] as? String ?? "", body: o["body"] as? String ?? "",
                               notes: o["notes"] as? String ?? "", targetDuration: o["target_duration"] as? Double,
                               source: o["source"] as? String ?? "claude", project: project)
                s.version = version
                s.dirty = false
                if let c = (o["created_at"] as? String).flatMap(Self.iso.date(from:)) { s.createdAt = c }
                ctx.insert(s)
                if s.source == "claude" { newFromClaude += 1 }
            }
        }
        if newFromClaude > 0 { newScriptsFromClaude += newFromClaude }

        for o in root["reels"] as? [[String: Any]] ?? [] {
            guard let id = (o["id"] as? String).flatMap(UUID.init(uuidString:)) else { continue }
            let reel = try ctx.fetch(FetchDescriptor<Reel>(predicate: #Predicate { $0.id == id })).first ?? {
                let created = (o["created_at"] as? String).flatMap(Self.iso.date(from:)) ?? .now
                let n = Reel(id: id, projectId: (o["project_id"] as? String).flatMap(UUID.init(uuidString:)),
                             title: o["title"] as? String ?? "ريل", caption: o["caption"] as? String ?? "", createdAt: created)
                ctx.insert(n); return n
            }()
            if let dl = o["download"] as? [String: Any] {
                reel.remoteURL = dl["url"] as? String
                reel.remoteURLExpires = (dl["expiresAt"] as? String).flatMap(Self.iso.date(from:))
            }
        }
        if let t = root["server_time"] as? String { UserDefaults.standard.set(t, forKey: "sync.since") }
        try ctx.save()
    }

    // MARK: Uploads (resumable)

    func enqueueUpload(_ take: Take) {
        guard take.uploadState != .uploaded else { return }
        take.uploadState = .queued
        take.uploadError = nil
        try? context?.save()
        Task { await processUploadQueue() }
    }

    func processUploadQueue() async {
        guard isConfigured, isOnline, let ctx = context else { return }
        let all = (try? ctx.fetch(FetchDescriptor<Take>())) ?? []
        let pending = all.filter {
            ($0.uploadState == .queued || $0.uploadState == .uploading || ($0.uploadState == .failed && $0.uploadedBytes > 0)) ||
            ((uploadAllTakes || $0.approved) && $0.uploadState == .local && $0.parentId == nil)
        }
        for take in pending where !uploading.contains(take.id) {
            await upload(take)
        }
    }

    func upload(_ take: Take) async {
        guard isConfigured, !uploading.contains(take.id) else { return }
        uploading.insert(take.id)
        let bg = UIApplication.shared.beginBackgroundTask(withName: "nova.upload") {}
        defer {
            uploading.remove(take.id)
            uploadProgress[take.id] = nil
            UIApplication.shared.endBackgroundTask(bg)
        }
        let url = take.url
        do {
            let size = FileStore.size(of: url)
            guard size > 0 else { throw APIError(status: 0, message: "الملف غير موجود") }
            take.uploadState = .uploading
            let hash = try await Task.detached { try self.hashOffMain(url) }.value
            var meta: [String: Any] = ["device": UIDevice.current.model, "system": UIDevice.current.systemVersion, "label": take.label,
                                       "clipping_events": take.clippingEvents, "peak_db": take.peakDb]
            if !take.deviceInfo.isEmpty { meta["capture"] = take.deviceInfo }
            var body: [String: Any] = [
                "recording_id": take.id.uuidString.lowercased(), "kind": take.kind, "format": take.format, "size": size,
                "sha256": hash, "take_number": take.takeNumber, "approved": take.approved,
                "recorded_at": Self.iso.string(from: take.createdAt), "meta": meta,
            ]
            if let sid = take.script?.id { body["script_id"] = sid.uuidString.lowercased() }
            if let pid = take.script?.project?.id { body["project_id"] = pid.uuidString.lowercased() }
            let (d, r) = try await request("/api/uploads", method: "POST", json: body)
            guard r.statusCode < 300 else { throw APIError(status: r.statusCode, message: String(data: d, encoding: .utf8) ?? "") }
            let created = jsonObject(d)
            if (created["status"] as? String) == "ready" { return markUploaded(take) }
            guard let uploadId = created["upload_id"] as? String else { throw APIError(status: 0, message: "no upload id") }
            take.uploadId = uploadId
            var offset = Int64(created["offset"] as? Int ?? 0)
            let fh = try FileHandle(forReadingFrom: url)
            defer { try? fh.close() }
            var retries = 0
            while offset < size {
                try fh.seek(toOffset: UInt64(offset))
                let chunk = try fh.read(upToCount: chunkSize) ?? Data()
                do {
                    let (cd, cr) = try await request("/api/uploads/\(uploadId)", method: "PATCH", body: chunk,
                                                     headers: ["Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream"])
                    if cr.statusCode == 409 || cr.statusCode == 422 {
                        // Server tells us where to continue (lost response or checksum restart).
                        offset = Int64(jsonObject(cd)["offset"] as? Int ?? 0)
                        continue
                    }
                    guard cr.statusCode < 300 else { throw APIError(status: cr.statusCode, message: String(data: cd, encoding: .utf8) ?? "") }
                    let res = jsonObject(cd)
                    offset = Int64(res["offset"] as? Int ?? Int(offset) + chunk.count)
                    retries = 0
                    take.uploadedBytes = offset
                    uploadProgress[take.id] = Double(offset) / Double(size)
                    if (res["complete"] as? Bool) == true { break }
                } catch let e as APIError where e.status == 401 {
                    throw e
                } catch {
                    // Network drop: ask the server how much it has, then retry with backoff.
                    retries += 1
                    if retries > 6 || !isOnline { throw error }
                    try await Task.sleep(for: .seconds(Double(min(30, 1 << retries))))
                    if let head = try? await request("/api/uploads/\(uploadId)", method: "HEAD"),
                       let o = head.1.value(forHTTPHeaderField: "Upload-Offset").flatMap(Int64.init) { offset = o }
                }
            }
            markUploaded(take)
            if take.approved { try? await setApprovedRemote(take) }
        } catch {
            take.uploadState = .failed
            take.uploadError = error.localizedDescription
            try? context?.save()
        }
    }

    nonisolated private func hashOffMain(_ url: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        var hasher = SHA256()
        while let d = try h.read(upToCount: 4 * 1024 * 1024), !d.isEmpty { hasher.update(data: d) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private func markUploaded(_ take: Take) {
        take.uploadState = .uploaded
        take.uploadedBytes = take.sizeBytes
        take.uploadError = nil
        try? context?.save()
    }

    func setApprovedRemote(_ take: Take) async throws {
        guard isConfigured, take.uploadState == .uploaded else { return }
        _ = try await request("/api/recordings/\(take.id.uuidString.lowercased())", method: "PATCH", json: ["approved": take.approved])
    }

    // MARK: Reels

    func downloadPendingReels() async {
        guard let ctx = context else { return }
        let reels = (try? ctx.fetch(FetchDescriptor<Reel>())) ?? []
        for reel in reels where reel.localFileName == nil {
            await download(reel)
        }
    }

    func download(_ reel: Reel) async {
        guard let s = reel.remoteURL, let url = URL(string: s) else { return }
        do {
            let (tmp, resp) = try await session.download(from: url)
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
                // Link expired: the next sync brings a fresh one.
                reel.remoteURL = nil
                return
            }
            let name = "\(reel.id.uuidString).mp4"
            let dest = FileStore.reels.appendingPathComponent(name)
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.moveItem(at: tmp, to: dest)
            reel.localFileName = name
            try? context?.save()
        } catch {
            lastError = "تعذّر تنزيل الريل: \(error.localizedDescription)"
        }
    }
}
