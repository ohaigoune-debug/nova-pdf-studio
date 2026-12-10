import Foundation

struct APIError: LocalizedError {
    let message: String
    let status: Int
    var errorDescription: String? { message }
}

/// عميل واجهة الخادم الخلفي — كل الطلبات محمية بمفتاح الدخول
final class APIClient {
    let baseURL: URL
    private let token: String
    private let session: URLSession

    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            if let date = withFraction.date(from: s) ?? plain.date(from: s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "تاريخ غير صالح: \(s)"))
        }
        return d
    }()

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }()

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 600
        cfg.waitsForConnectivity = true
        session = URLSession(configuration: cfg)
    }

    private func makeRequest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil, contentType: String = "application/json") -> URLRequest {
        var comps = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    private func perform<T: Decodable>(_ req: URLRequest, as type: T.Type) async throws -> T {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw APIError(message: "تعذّر الاتصال بالخادم. تحقق من الإنترنت.", status: 0)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw APIError(message: msg ?? "خطأ من الخادم (\(status))", status: status)
        }
        do {
            return try Self.decoder.decode(T.self, from: data)
        } catch {
            throw APIError(message: "استجابة غير متوقعة من الخادم", status: status)
        }
    }

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [], as type: T.Type = T.self) async throws -> T {
        try await perform(makeRequest("GET", path, query: query), as: type)
    }

    func send<T: Decodable, B: Encodable>(_ method: String, _ path: String, body: B, as type: T.Type = T.self) async throws -> T {
        try await perform(makeRequest(method, path, body: try Self.encoder.encode(body)), as: type)
    }

    func send<T: Decodable>(_ method: String, _ path: String, as type: T.Type = T.self) async throws -> T {
        try await perform(makeRequest(method, path), as: type)
    }

    // MARK: - الواجهات

    func status() async throws -> ServerStatus { try await get("api/status") }
    func accounts() async throws -> [Account] { try await get("api/accounts") }
    func setAccount(_ id: String, enabled: Bool) async throws -> Account {
        try await send("PATCH", "api/accounts/\(id)", body: ["enabled": enabled])
    }
    func connectMeta() async throws -> ConnectResponse { try await send("POST", "api/meta/connect") }
    func disconnectMeta() async throws { _ = try await send("DELETE", "api/meta", as: OkResponse.self) }

    func posts(status: String? = nil) async throws -> [Post] {
        try await get("api/posts", query: status.map { [URLQueryItem(name: "status", value: $0)] } ?? [])
    }
    func post(_ id: String) async throws -> Post { try await get("api/posts/\(id)") }
    func createPost(_ input: PostInput) async throws -> Post { try await send("POST", "api/posts", body: input) }
    func updatePost(_ id: String, _ input: PostInput) async throws -> Post { try await send("PATCH", "api/posts/\(id)", body: input) }
    func deletePost(_ id: String) async throws { _ = try await send("DELETE", "api/posts/\(id)", as: OkResponse.self) }
    func retryPost(_ id: String) async throws -> Post { try await send("POST", "api/posts/\(id)/retry") }

    func designs(status: String = "all") async throws -> [Design] {
        try await get("api/designs", query: [URLQueryItem(name: "status", value: status)])
    }
    func updateDesign(_ id: String, _ update: DesignUpdate) async throws -> Design {
        try await send("PATCH", "api/designs/\(id)", body: update)
    }
    func deleteDesign(_ id: String) async throws { _ = try await send("DELETE", "api/designs/\(id)", as: OkResponse.self) }

    func registerDevice(token: String, env: String) async throws {
        _ = try await send("POST", "api/devices", body: ["token": token, "env": env], as: OkResponse.self)
    }
    func testPush() async throws { _ = try await send("POST", "api/devices/test", as: OkResponse.self) }

    // MARK: - رفع على أجزاء (يدعم الملفات الكبيرة ويتجاوز حدود Cloudflare)

    func upload(fileURL: URL, filename: String, mimeType: String, progress: @escaping (Double) -> Void) async throws -> MediaItem {
        let size = (try FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? NSNumber)?.intValue ?? 0
        struct InitBody: Encodable { let filename: String; let mimeType: String; let size: Int }
        let initResp: UploadInit = try await send("POST", "api/uploads", body: InitBody(filename: filename, mimeType: mimeType, size: size))
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        let chunk = max(1 << 20, min(initResp.chunkSize, 16 << 20))
        var offset = 0
        var failures = 0
        while offset < size {
            try handle.seek(toOffset: UInt64(offset))
            guard let data = try handle.read(upToCount: chunk), !data.isEmpty else { break }
            var req = makeRequest("PUT", "api/uploads/\(initResp.uploadId)",
                                  query: [URLQueryItem(name: "offset", value: String(offset))],
                                  body: data, contentType: "application/octet-stream")
            req.timeoutInterval = 300
            do {
                let r: UploadProgress = try await perform(req, as: UploadProgress.self)
                offset = r.received
                failures = 0
            } catch let e as APIError where e.status == 409 || e.status == 0 || e.status >= 500 {
                failures += 1
                if failures > 5 { throw e }
                try await Task.sleep(nanoseconds: UInt64(failures) * 1_500_000_000)
                // استئناف من آخر نقطة استلمها الخادم
                if e.status == 409 {
                    // الخادم يعيد received في جسم 409؛ نعيد المحاولة بالإزاحة الحالية بعد طلب صغير فارغ
                    let probe = makeRequest("PUT", "api/uploads/\(initResp.uploadId)",
                                            query: [URLQueryItem(name: "offset", value: "-1")], body: Data(), contentType: "application/octet-stream")
                    if let res = try? await session.data(for: probe),
                       let obj = try? JSONSerialization.jsonObject(with: res.0) as? [String: Any],
                       let rec = obj["received"] as? Int { offset = rec }
                }
                continue
            }
            progress(size > 0 ? Double(offset) / Double(size) * 0.92 : 0.5)
        }
        progress(0.95)
        var completeReq = makeRequest("POST", "api/uploads/\(initResp.uploadId)/complete")
        completeReq.timeoutInterval = 600 // قد يحتاج الخادم لتحويل الفيديو
        let media: MediaItem = try await perform(completeReq, as: MediaItem.self)
        progress(1)
        return media
    }
}
