import Foundation
import Speech
import AVFoundation
import Observation

/// Smart Scroll (experimental): listens to the reader and moves the text to the last word actually read.
/// Used in practice mode only, so it never competes with the recorder for the microphone.
@MainActor
@Observable
final class SpeechFollower {
    enum State: Equatable { case idle, unauthorized, unavailable, listening, error(String) }

    private(set) var state: State = .idle
    private(set) var matchedWordIndex = 0
    private(set) var lastHeard = ""
    private(set) var onDevice = false

    @ObservationIgnored private let scriptWords: [String]
    @ObservationIgnored private let paragraphWordStarts: [Int]
    @ObservationIgnored private var recognizer: SFSpeechRecognizer?
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private let audioEngine = AVAudioEngine()
    @ObservationIgnored var onProgress: (@MainActor (_ paragraph: Int, _ fractionInParagraph: Double) -> Void)?

    init(paragraphs: [String]) {
        var words: [String] = []
        var starts: [Int] = []
        for p in paragraphs {
            starts.append(words.count)
            words.append(contentsOf: p.split(whereSeparator: \.isWhitespace).map { Self.normalize(String($0)) }.filter { !$0.isEmpty })
        }
        scriptWords = words
        paragraphWordStarts = starts
    }

    /// Removes diacritics, tatweel and punctuation; unifies alef/yeh/teh marbuta forms.
    nonisolated static func normalize(_ w: String) -> String {
        var s = w.applyingTransform(.stripDiacritics, reverse: false) ?? w
        s = s.unicodeScalars.filter { !(0x064B...0x065F).contains($0.value) && $0.value != 0x0640 && $0.value != 0x0670 }
            .map(String.init).joined()
        let map: [Character: Character] = ["أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي"]
        s = String(s.map { map[$0] ?? $0 })
        return s.filter { $0.isLetter || $0.isNumber }
    }

    /// Finds how far the reader got: the best match of the last heard words in the script after the current position.
    nonisolated static func advance(script: [String], heard: [String], from current: Int, window: Int = 40) -> Int {
        guard !heard.isEmpty, !script.isEmpty else { return current }
        let tail = Array(heard.suffix(4))
        var best = current
        var bestScore = 0
        let lo = max(0, current - 3)
        let hi = min(script.count, current + window)
        guard lo < hi else { return current }
        for end in lo..<hi {
            var score = 0
            for (k, w) in tail.reversed().enumerated() {
                let idx = end - k
                if idx < 0 { break }
                if script[idx] == w { score += 2 } else if script[idx].hasPrefix(w) || w.hasPrefix(script[idx]) { score += 1 }
            }
            // Prefer closer matches on ties so the text does not run ahead.
            if score > bestScore { bestScore = score; best = end + 1 }
        }
        return bestScore >= 2 ? max(current, best) : current
    }

    func start() async {
        let auth = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard auth == .authorized else { state = .unauthorized; return }
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: "ar-SA")) ?? SFSpeechRecognizer(locale: Locale(identifier: "ar")),
              r.isAvailable else { state = .unavailable; return }
        recognizer = r
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setActive(true)
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            req.taskHint = .dictation
            if r.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true; onDevice = true }
            req.contextualStrings = Array(Set(scriptWords.filter { $0.count > 3 }).prefix(100))
            request = req
            let input = audioEngine.inputNode
            let format = input.outputFormat(forBus: 0)
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak req] buffer, _ in req?.append(buffer) }
            audioEngine.prepare()
            try audioEngine.start()
            state = .listening
            task = r.recognitionTask(with: req) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                Task { @MainActor in
                    guard let self else { return }
                    if let text { self.handle(text) }
                    if let error, self.state == .listening, (error as NSError).code != 216 {
                        self.state = .error(error.localizedDescription)
                    }
                }
            }
        } catch {
            state = .error(error.localizedDescription)
        }
    }

    private func handle(_ text: String) {
        lastHeard = text
        let heard = text.split(whereSeparator: \.isWhitespace).map { Self.normalize(String($0)) }.filter { !$0.isEmpty }
        let next = Self.advance(script: scriptWords, heard: heard, from: matchedWordIndex)
        guard next != matchedWordIndex else { return }
        matchedWordIndex = next
        let p = paragraphWordStarts.lastIndex(where: { $0 <= max(0, next - 1) }) ?? 0
        let start = paragraphWordStarts[p]
        let end = p + 1 < paragraphWordStarts.count ? paragraphWordStarts[p + 1] : scriptWords.count
        let frac = end > start ? Double(next - start) / Double(end - start) : 0
        onProgress?(p, min(1, frac))
    }

    func stop() {
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
        if state == .listening { state = .idle }
    }
}
