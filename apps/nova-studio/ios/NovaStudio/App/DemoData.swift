import Foundation
import SwiftData

/// Sample content used only by UI tests / screenshots (launch argument -uitest, in-memory store).
enum DemoData {
    @MainActor
    static func seed(_ ctx: ModelContext) {
        let p = Project(title: "ريلز الذكاء الاصطناعي", detail: "سلسلة قصيرة عن أدوات صناعة المحتوى", status: .scripting, needsPush: false)
        ctx.insert(p)
        let body = """
        مرحبا!
        اليوم سنتحدث عن كيفية صناعة محتوى قصير احترافي باستخدام الذكاء الاصطناعي.
        أولًا: ابدأ بفكرة واحدة واضحة، ولا تحاول أن تقول كل شيء في دقيقة.
        ثانيًا: اكتب السكريبت كما ستقوله بصوتك، بجمل قصيرة وإيقاع سريع.
        ثالثًا: سجّل أكثر من محاولة، ثم اختر الأفضل وأرسلها للمونتاج.
        وفي الختام: احفظ هذا الريل لتعود إليه قبل تصوير فيديوك القادم.
        """
        let s1 = Script(title: "فكرة 1: مقدمة في الذكاء الاصطناعي", body: body, targetDuration: 60, source: "claude", project: p)
        s1.dirty = false
        let s2 = Script(title: "فكرة 2: تحسين الإنتاجية", body: "كيف تزيد إنتاجيتك؟\nثلاث عادات بسيطة تغيّر يومك.", project: p)
        let s3 = Script(title: "فكرة 3: أدوات صناع المحتوى", body: "خمس أدوات مجانية لا غنى عنها لكل صانع محتوى تعليمي.")
        [s1, s2, s3].forEach { ctx.insert($0) }
        try? ctx.save()
    }
}
