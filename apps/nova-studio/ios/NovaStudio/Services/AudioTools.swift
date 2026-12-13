import Foundation
import AVFoundation

enum AudioTools {
    /// Peak amplitudes (0…1) in `buckets` bins, read from any audio/video file.
    static func waveform(url: URL, buckets: Int = 600) async throws -> [Float] {
        try await Task.detached(priority: .userInitiated) {
            let asset = AVURLAsset(url: url)
            guard let track = try await asset.loadTracks(withMediaType: .audio).first else { return [] }
            let duration = try await asset.load(.duration).seconds
            let reader = try AVAssetReader(asset: asset)
            let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false, AVNumberOfChannelsKey: 1, AVSampleRateKey: 8000,
            ])
            reader.add(out)
            reader.startReading()
            let totalSamples = max(1, Int(duration * 8000))
            let perBucket = max(1, totalSamples / buckets)
            var peaks = [Float](repeating: 0, count: buckets)
            var index = 0
            while let sb = out.copyNextSampleBuffer(), let block = CMSampleBufferGetDataBuffer(sb) {
                var length = 0
                var ptr: UnsafeMutablePointer<Int8>?
                CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &ptr)
                guard let ptr else { continue }
                ptr.withMemoryRebound(to: Int16.self, capacity: length / 2) { s in
                    for i in 0..<(length / 2) {
                        let b = min(buckets - 1, index / perBucket)
                        let v = Float(abs(Int32(s[i]))) / 32768
                        if v > peaks[b] { peaks[b] = v }
                        index += 1
                    }
                }
            }
            return peaks
        }.value
    }

    /// Clip a copy of the file to [start, end]. The original is never modified.
    static func trim(source: URL, start: Double, end: Double, destination: URL) async throws {
        let asset = AVURLAsset(url: source)
        let isVideo = !(try await asset.loadTracks(withMediaType: .video)).isEmpty
        let ext = destination.pathExtension.lowercased()
        let range = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 48_000),
                                end: CMTime(seconds: end, preferredTimescale: 48_000))
        try? FileManager.default.removeItem(at: destination)
        if !isVideo && ext == "wav" {
            try await trimPCM(source: source, start: start, end: end, destination: destination)
            return
        }
        guard let export = AVAssetExportSession(asset: asset, presetName: isVideo ? AVAssetExportPresetPassthrough : AVAssetExportPresetAppleM4A) else {
            throw NSError(domain: "Nova", code: 40, userInfo: [NSLocalizedDescriptionKey: "التصدير غير مدعوم"])
        }
        export.timeRange = range
        export.outputURL = destination
        export.outputFileType = isVideo ? .mov : .m4a
        await export.export()
        if let e = export.error { throw e }
    }

    /// Lossless WAV trim (sample accurate).
    private static func trimPCM(source: URL, start: Double, end: Double, destination: URL) async throws {
        try await Task.detached {
            let input = try AVAudioFile(forReading: source)
            let sr = input.fileFormat.sampleRate
            let from = AVAudioFramePosition(start * sr)
            let to = min(input.length, AVAudioFramePosition(end * sr))
            input.framePosition = from
            let output = try AVAudioFile(forWriting: destination, settings: input.fileFormat.settings,
                                         commonFormat: input.processingFormat.commonFormat, interleaved: input.processingFormat.isInterleaved)
            let chunk: AVAudioFrameCount = 32_768
            guard let buf = AVAudioPCMBuffer(pcmFormat: input.processingFormat, frameCapacity: chunk) else { return }
            while input.framePosition < to {
                let n = AVAudioFrameCount(min(Int64(chunk), to - input.framePosition))
                try input.read(into: buf, frameCount: n)
                if buf.frameLength == 0 { break }
                try output.write(from: buf)
            }
        }.value
    }

    /// Voice enhancement rendered offline: low-cut at 80 Hz, presence lift, gentle compression, peak normalisation to -1 dBFS.
    /// Produces a new 48 kHz WAV. The original take stays untouched.
    static func enhance(source: URL, destination: URL) async throws {
        try await Task.detached(priority: .userInitiated) {
            let file = try AVAudioFile(forReading: source)
            let format = file.processingFormat
            let engine = AVAudioEngine()
            let player = AVAudioPlayerNode()
            let eq = AVAudioUnitEQ(numberOfBands: 3)
            eq.bands[0].filterType = .highPass
            eq.bands[0].frequency = 80
            eq.bands[0].bypass = false
            eq.bands[1].filterType = .parametric
            eq.bands[1].frequency = 3_500
            eq.bands[1].bandwidth = 1.2
            eq.bands[1].gain = 2.5
            eq.bands[1].bypass = false
            eq.bands[2].filterType = .lowPass
            eq.bands[2].frequency = 15_000
            eq.bands[2].bypass = false
            let dynamics = AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
                componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_DynamicsProcessor,
                componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
            AudioUnitSetParameter(dynamics.audioUnit, kDynamicsProcessorParam_Threshold, kAudioUnitScope_Global, 0, -22, 0)
            AudioUnitSetParameter(dynamics.audioUnit, kDynamicsProcessorParam_HeadRoom, kAudioUnitScope_Global, 0, 6, 0)
            AudioUnitSetParameter(dynamics.audioUnit, kDynamicsProcessorParam_AttackTime, kAudioUnitScope_Global, 0, 0.005, 0)
            AudioUnitSetParameter(dynamics.audioUnit, kDynamicsProcessorParam_ReleaseTime, kAudioUnitScope_Global, 0, 0.08, 0)
            engine.attach(player); engine.attach(eq); engine.attach(dynamics)
            engine.connect(player, to: eq, format: format)
            engine.connect(eq, to: dynamics, format: format)
            engine.connect(dynamics, to: engine.mainMixerNode, format: format)
            try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)
            try engine.start()
            player.scheduleFile(file, at: nil)
            player.play()

            // Pass 1: render into memory-backed temp file, tracking the peak.
            let tmp = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".caf")
            let pcm = try AVAudioFile(forWriting: tmp, settings: format.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: engine.manualRenderingMaximumFrameCount)!
            var peak: Float = 0
            while engine.manualRenderingSampleTime < file.length {
                let frames = min(AVAudioFrameCount(file.length - engine.manualRenderingSampleTime), buffer.frameCapacity)
                let status = try engine.renderOffline(frames, to: buffer)
                guard status == .success else { break }
                for ch in 0..<Int(buffer.format.channelCount) {
                    if let d = buffer.floatChannelData?[ch] {
                        for i in 0..<Int(buffer.frameLength) { peak = max(peak, abs(d[i])) }
                    }
                }
                try pcm.write(from: buffer)
            }
            player.stop(); engine.stop()

            // Pass 2: normalise to -1 dBFS and write 24-bit WAV.
            let gain: Float = peak > 0 ? min(8, 0.891 / peak) : 1
            let reader = try AVAudioFile(forReading: tmp)
            try? FileManager.default.removeItem(at: destination)
            let wavSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: format.sampleRate, AVNumberOfChannelsKey: format.channelCount,
                AVLinearPCMBitDepthKey: 24, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
            ]
            let writer = try AVAudioFile(forWriting: destination, settings: wavSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
            let rb = AVAudioPCMBuffer(pcmFormat: reader.processingFormat, frameCapacity: 32_768)!
            while reader.framePosition < reader.length {
                try reader.read(into: rb)
                if rb.frameLength == 0 { break }
                for ch in 0..<Int(rb.format.channelCount) {
                    if let d = rb.floatChannelData?[ch] { for i in 0..<Int(rb.frameLength) { d[i] = max(-1, min(1, d[i] * gain)) } }
                }
                try writer.write(from: rb)
            }
            try? FileManager.default.removeItem(at: tmp)
        }.value
    }

    /// Extract the audio of a video take (for enhancement); returns an M4A copy.
    static func extractAudio(from video: URL, to destination: URL) async throws {
        let asset = AVURLAsset(url: video)
        guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else { throw NSError(domain: "Nova", code: 41) }
        try? FileManager.default.removeItem(at: destination)
        export.outputURL = destination
        export.outputFileType = .m4a
        await export.export()
        if let e = export.error { throw e }
    }
}
