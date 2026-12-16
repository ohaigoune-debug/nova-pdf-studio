import AVFoundation
import SwiftUI

/** تشغيل رسالة صوتية من مركز الاتصال: تُجلب من الخادم عند أول ضغطة وتبقى في الذاكرة */
struct VoicemailButton: View {
    let path: String
    @EnvironmentObject var session: Session
    @StateObject private var player = VoicemailPlayer()

    var body: some View {
        Button {
            Task { await player.toggle { try await session.api.data(path) } }
        } label: {
            HStack(spacing: 8) {
                if player.loading {
                    ProgressView().tint(Theme.navy)
                } else {
                    Image(systemName: player.playing ? "stop.fill" : "play.fill").font(.system(size: 14, weight: .bold))
                }
                Text(player.playing ? "إيقاف" : "استمع إلى الرسالة").font(Theme.font(13, .semibold))
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Theme.goldGradient, in: Capsule())
            .foregroundStyle(Theme.navy)
        }
        .disabled(player.loading)
        .accessibilityLabel(player.playing ? "إيقاف الرسالة الصوتية" : "تشغيل الرسالة الصوتية")
        if let e = player.error {
            Text(e).font(Theme.font(11)).foregroundStyle(.red)
        }
    }
}

@MainActor
final class VoicemailPlayer: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var playing = false
    @Published var loading = false
    @Published var error: String?
    private var audio: AVAudioPlayer?

    func toggle(fetch: () async throws -> Data) async {
        if playing {
            audio?.stop()
            playing = false
            return
        }
        error = nil
        do {
            if audio == nil {
                loading = true
                defer { loading = false }
                let data = try await fetch()
                let p = try AVAudioPlayer(data: data)
                p.delegate = self
                audio = p
            }
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            audio?.currentTime = 0
            playing = audio?.play() ?? false
            if !playing { error = "تعذّر تشغيل التسجيل" }
        } catch let e as APIError {
            error = e.message
        } catch {
            self.error = "صيغة التسجيل غير مدعومة"
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.playing = false }
    }
}
