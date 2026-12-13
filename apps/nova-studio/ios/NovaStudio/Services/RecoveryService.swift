import Foundation
import AVFoundation
import SwiftData

/// Keeps a small marker next to every recording in progress. If the app is killed (crash, battery, OS),
/// the next launch repairs the file and adds it to the library as a recovered take.
enum RecoveryService {
    struct Marker: Codable {
        var takeId: UUID
        var scriptId: UUID?
        var kind: String
        var format: String
        var file: String
        var startedAt: Date
    }

    @discardableResult
    static func writeMarker(takeId: UUID, scriptId: UUID?, kind: String, format: String, file: String) -> URL {
        let url = FileStore.inProgress.appendingPathComponent("\(takeId.uuidString).json")
        let m = Marker(takeId: takeId, scriptId: scriptId, kind: kind, format: format, file: file, startedAt: .now)
        try? JSONEncoder().encode(m).write(to: url, options: .atomic)
        return url
    }

    /// Fix RIFF and data chunk sizes of a WAV whose header was never finalised.
    static func repairWav(at url: URL) throws {
        let h = try FileHandle(forUpdating: url)
        defer { try? h.close() }
        let size = try h.seekToEnd()
        guard size > 44 else { throw NSError(domain: "Nova", code: 30) }
        try h.seek(toOffset: 0)
        guard let head = try h.read(upToCount: 4096), head.count >= 12,
              String(data: head[0..<4], encoding: .ascii) == "RIFF" else { throw NSError(domain: "Nova", code: 31) }
        func writeU32(_ v: UInt32, at off: UInt64) throws {
            var le = v.littleEndian
            try h.seek(toOffset: off)
            h.write(Data(bytes: &le, count: 4))
        }
        try writeU32(UInt32(truncatingIfNeeded: size - 8), at: 4)
        var p = 12
        while p + 8 <= head.count {
            let id = String(data: head[p..<p + 4], encoding: .ascii) ?? ""
            let len = head[p + 4..<p + 8].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }.littleEndian
            if id == "data" {
                try writeU32(UInt32(truncatingIfNeeded: size - UInt64(p + 8)), at: UInt64(p + 4))
                return
            }
            p += 8 + Int(len) + Int(len % 2)
        }
        throw NSError(domain: "Nova", code: 32)
    }

    /// Called once at launch.
    @MainActor
    static func recover(in context: ModelContext) -> Int {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: FileStore.inProgress, includingPropertiesForKeys: nil) else { return 0 }
        var count = 0
        for markerURL in items where markerURL.pathExtension == "json" {
            guard let data = try? Data(contentsOf: markerURL), let m = try? JSONDecoder().decode(Marker.self, from: data) else {
                try? fm.removeItem(at: markerURL); continue
            }
            let src = FileStore.inProgress.appendingPathComponent(m.file)
            defer { try? fm.removeItem(at: markerURL) }
            guard fm.fileExists(atPath: src.path), FileStore.size(of: src) > 1024 else { try? fm.removeItem(at: src); continue }
            if m.kind == "audio" { try? repairWav(at: src) }
            let ext = m.kind == "audio" ? "wav" : "mov"
            let dest = FileStore.recordings.appendingPathComponent("\(m.takeId.uuidString).\(ext)")
            try? fm.removeItem(at: dest)
            guard (try? fm.moveItem(at: src, to: dest)) != nil else { continue }
            let duration = AVURLAsset(url: dest).duration.seconds
            guard duration.isFinite, duration > 0.2 else { try? fm.removeItem(at: dest); continue }
            var script: Script?
            if let sid = m.scriptId {
                script = try? context.fetch(FetchDescriptor<Script>(predicate: #Predicate { $0.id == sid })).first
            }
            let take = Take(id: m.takeId, script: script, takeNumber: script?.nextTakeNumber ?? 1, kind: m.kind, format: ext,
                            fileName: dest.lastPathComponent, duration: duration, sizeBytes: FileStore.size(of: dest), label: "مستعاد")
            context.insert(take)
            count += 1
        }
        try? context.save()
        return count
    }
}
