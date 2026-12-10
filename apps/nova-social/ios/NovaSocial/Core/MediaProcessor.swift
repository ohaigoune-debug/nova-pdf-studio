import Foundation
import SwiftUI
import UIKit
import PhotosUI
import AVFoundation
import UniformTypeIdentifiers

/// فيديو مختار من مكتبة الصور — يُنسخ إلى ملف مؤقت
struct PickedMovie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let ext = received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("pick-\(UUID().uuidString).\(ext)")
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.copyItem(at: received.file, to: dest)
            return PickedMovie(url: dest)
        }
    }
}

/// ملف جاهز للرفع بعد التجهيز على الهاتف
struct PreparedMedia {
    let fileURL: URL
    let filename: String
    let mimeType: String
    let isVideo: Bool
    let preview: UIImage?
    let duration: Double?
}

enum MediaProcessorError: LocalizedError {
    case unsupported, exportFailed(String)
    var errorDescription: String? {
        switch self {
        case .unsupported: return "تعذّر قراءة هذا الملف"
        case .exportFailed(let m): return "تعذّر تجهيز الفيديو: \(m)"
        }
    }
}

enum MediaProcessor {
    static func prepare(_ item: PhotosPickerItem) async throws -> PreparedMedia {
        let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .movie) || $0.conforms(to: .video) }
        if isVideo {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { throw MediaProcessorError.unsupported }
            return try await prepareVideo(at: movie.url)
        }
        guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            throw MediaProcessorError.unsupported
        }
        return try prepareImage(image)
    }

    /// إنستغرام يقبل JPEG فقط — نحوّل الصورة (HEIC/PNG) ونصغّرها إلى 2048 بكسل كحد أقصى
    static func prepareImage(_ image: UIImage) throws -> PreparedMedia {
        let maxSide: CGFloat = 2048
        let size = image.size
        let scale = min(1, maxSide / max(size.width, size.height))
        let target = CGSize(width: floor(size.width * scale), height: floor(size.height * scale))
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        let rendered = UIGraphicsImageRenderer(size: target, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: target))
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        guard let jpeg = rendered.jpegData(compressionQuality: 0.9) else { throw MediaProcessorError.unsupported }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("img-\(UUID().uuidString).jpg")
        try jpeg.write(to: url)
        return PreparedMedia(fileURL: url, filename: url.lastPathComponent, mimeType: "image/jpeg",
                             isVideo: false, preview: rendered, duration: nil)
    }

    /// تحويل الفيديو إلى MP4 (H.264) بدقة 1080p — صيغة يقبلها فيسبوك وإنستغرام (ريلز)
    static func prepareVideo(at source: URL) async throws -> PreparedMedia {
        let asset = AVURLAsset(url: source)
        let duration = try await asset.load(.duration).seconds
        let preview = await thumbnail(for: asset)
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("vid-\(UUID().uuidString).mp4")
        guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1920x1080) else {
            throw MediaProcessorError.exportFailed("الإعداد غير مدعوم")
        }
        export.outputURL = out
        export.outputFileType = .mp4
        export.shouldOptimizeForNetworkUse = true
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            export.exportAsynchronously { c.resume() }
        }
        guard export.status == .completed else {
            throw MediaProcessorError.exportFailed(export.error?.localizedDescription ?? "غير معروف")
        }
        try? FileManager.default.removeItem(at: source)
        return PreparedMedia(fileURL: out, filename: out.lastPathComponent, mimeType: "video/mp4",
                             isVideo: true, preview: preview, duration: duration)
    }

    static func thumbnail(for asset: AVAsset) async -> UIImage? {
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 800, height: 800)
        do {
            let (cg, _) = try await gen.image(at: CMTime(seconds: 0.5, preferredTimescale: 600))
            return UIImage(cgImage: cg)
        } catch { return nil }
    }
}
