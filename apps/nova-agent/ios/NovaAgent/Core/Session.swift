import Foundation
import LocalAuthentication
import SwiftUI

/// حالة الدخول: رمز الجلسة + كلمة السر في سلسلة المفاتيح، وبصمة الوجه قبل فتح التطبيق وقبل كل عملية حساسة.
@MainActor
final class Session: ObservableObject {
    @Published private(set) var token: String? = Keychain.get("token")
    @Published var unlocked = false
    @Published var error: String?

    var api: APIClient { APIClient(token: token) }
    var isLoggedIn: Bool { token != nil }

    func login(password: String) async {
        error = nil
        do {
            let r: LoginResponse = try await APIClient(token: nil).request("POST", "login", body: ["password": password])
            Keychain.set(r.token, for: "token")
            Keychain.set(password, for: "password")
            token = r.token
            unlocked = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    func logout() {
        Keychain.set(nil, for: "token")
        Keychain.set(nil, for: "password")
        token = nil
        unlocked = false
    }

    /// بصمة الوجه (أو رمز الهاتف إن لم تتوفر)
    func biometric(_ reason: String) async -> Bool {
        let ctx = LAContext()
        var err: NSError?
        let policy: LAPolicy = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) ? .deviceOwnerAuthenticationWithBiometrics : .deviceOwnerAuthentication
        do {
            return try await ctx.evaluatePolicy(policy, localizedReason: reason)
        } catch {
            return false
        }
    }

    func unlock() async {
        if await biometric("افتح Nova Agent") { unlocked = true }
    }

    /// للعمليات الحساسة: بصمة الوجه ثم كلمة السر المحفوظة تُرسل للخادم ليتحقق منها بنفسه
    func confirmSensitive(_ reason: String) async -> String? {
        guard await biometric(reason) else { return nil }
        return Keychain.get("password")
    }

    /// انتهت الجلسة في الخادم
    func handle(_ error: Error) -> String {
        if let e = error as? APIError, e.status == 401 {
            logout()
            return "انتهت الجلسة، ادخل من جديد."
        }
        return error.localizedDescription
    }
}
