import XCTest
import AVFoundation
@testable import NovaStudio

final class TextStatsTests: XCTestCase {
    func testWordCountIgnoresPunctuation() {
        XCTAssertEqual(TextStats.wordCount("مرحبا بكم ، اليوم سنتحدث - عن الذكاء"), 6)
    }

    func testEstimatedSecondsAt130WPM() {
        let text = Array(repeating: "كلمة", count: 130).joined(separator: " ")
        XCTAssertEqual(TextStats.estimatedSeconds(text), 60)
    }

    func testParagraphsSplitOnLines() {
        XCTAssertEqual(TextStats.paragraphs("أ\n\nب\r\nج  \n"), ["أ", "ب", "ج"])
    }

    func testMarkdownImportIsCleaned() {
        let md = "# عنوان\n\n**مهم** جدًا\n- نقطة\n[رابط](https://x.y)\n```\ncode\n```"
        let out = TextStats.cleanImported(md)
        XCTAssertTrue(out.hasPrefix("عنوان"))
        XCTAssertTrue(out.contains("مهم جدًا"))
        XCTAssertTrue(out.contains("نقطة"))
        XCTAssertTrue(out.contains("رابط"))
        XCTAssertFalse(out.contains("**"))
        XCTAssertFalse(out.contains("https"))
    }
}

final class TeleprompterTests: XCTestCase {
    func testSpeedFromTargetDuration() {
        XCTAssertEqual(TeleprompterEngine.speed(forContentHeight: 3000, duration: 60), 50, accuracy: 0.001)
        XCTAssertEqual(TeleprompterEngine.speed(forContentHeight: 900, duration: 30), 30, accuracy: 0.001)
    }

    @MainActor
    func testEngineAppliesDurationWhenContentMeasured() {
        var s = PrompterSettings.defaults
        s.useTargetDuration = true
        s.targetDuration = 90
        let e = TeleprompterEngine(settings: s)
        e.contentHeight = 4500
        XCTAssertEqual(e.speed, 50, accuracy: 0.001)
        XCTAssertEqual(e.remainingSeconds, 90, accuracy: 0.01)
    }

    @MainActor
    func testParagraphNavigation() {
        let e = TeleprompterEngine()
        e.contentHeight = 1000
        e.paragraphTops = [0: 0, 1: 200, 2: 500]
        e.drag(by: -620)
        XCTAssertEqual(e.currentParagraph, 2)
        e.previousParagraph()            // well inside paragraph 2 → back to its start
        XCTAssertEqual(e.offset, 500, accuracy: 0.5)
        e.previousParagraph()            // at start → previous paragraph
        XCTAssertEqual(e.offset, 200, accuracy: 0.5)
        e.adjustSpeed(by: 2)
        XCTAssertFalse(e.useTargetDuration)
    }

    func testSettingsRoundTrip() throws {
        var s = PrompterSettings.defaults
        s.mirrored = true; s.fontSize = 50; s.countdown = 10
        let d = try JSONEncoder().encode(s)
        XCTAssertEqual(try JSONDecoder().decode(PrompterSettings.self, from: d), s)
    }
}

final class SmartScrollTests: XCTestCase {
    func testArabicNormalization() {
        XCTAssertEqual(SpeechFollower.normalize("الإنْتَاجِيَّةُ،"), SpeechFollower.normalize("الانتاجيه"))
        XCTAssertEqual(SpeechFollower.normalize("أَحْمَدُ"), "احمد")
    }

    func testAdvanceFindsSpokenPosition() {
        let script = "اليوم سنتحدث عن صناعة محتوى قصير احترافي باستخدام الذكاء الاصطناعي".split(separator: " ").map { SpeechFollower.normalize(String($0)) }
        let heard = "اليوم سنتحدث عن صناعه محتوى".split(separator: " ").map { SpeechFollower.normalize(String($0)) }
        XCTAssertEqual(SpeechFollower.advance(script: script, heard: heard, from: 0), 5)
        // Never goes backwards on noise.
        XCTAssertEqual(SpeechFollower.advance(script: script, heard: ["كلام", "اخر"], from: 5), 5)
    }
}

final class RecoveryTests: XCTestCase {
    func testWavHeaderRepair() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("broken.wav")
        let fmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 1, interleaved: true)!
        do {
            let f = try AVAudioFile(forWriting: url, settings: fmt.settings, commonFormat: .pcmFormatInt16, interleaved: true)
            let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 48_000)!
            b.frameLength = 48_000
            try f.write(from: b)
        }
        // Simulate a crash: zero the RIFF and data sizes.
        var data = try Data(contentsOf: url)
        data.replaceSubrange(4..<8, with: [0, 0, 0, 0])
        if let r = data.range(of: Data("data".utf8)) { data.replaceSubrange(r.upperBound..<r.upperBound + 4, with: [0, 0, 0, 0]) }
        try data.write(to: url)
        try RecoveryService.repairWav(at: url)
        let repaired = try AVAudioFile(forReading: url)
        XCTAssertEqual(repaired.length, 48_000)
    }
}

final class AudioMeterTests: XCTestCase {
    func testDbNormalization() {
        XCTAssertEqual(AudioRecorder.normalized(-60), 0)
        XCTAssertEqual(AudioRecorder.normalized(0), 1)
        XCTAssertEqual(AudioRecorder.normalized(-30), 0.5, accuracy: 0.001)
        XCTAssertEqual(AudioRecorder.normalized(-.infinity), 0)
    }
}
