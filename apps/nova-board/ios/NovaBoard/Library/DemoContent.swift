import PencilKit
import SwiftData
import UIKit

/// Sample notebook used by the UI tests (launch argument `-uitest`). Never created for real users.
@MainActor
enum DemoContent {
    static func seed(_ ctx: ModelContext) {
        if ProcessInfo.processInfo.arguments.contains("-demo-portrait") {
            seedPortrait(ctx)
            return
        }
        guard let rec = Library.createNotebook(ctx, title: L("درس تجريبي"), format: .wide, background: .board, folder: nil) else { return }
        let store = DocumentStore.shared
        guard var doc = try? store.load(rec.uid) else { return }
        doc.pages.append(BoardPage(format: .wide, background: BackgroundSpec(kind: .math, paperHex: "#FFFFFF")))
        doc.pages.append(BoardPage(format: .wide, background: BackgroundSpec(kind: .arabic, paperHex: "#FBF5E6")))
        doc.pages.append(BoardPage(format: .wide, background: BackgroundSpec(kind: .filming, paperHex: "#0F2544")))
        doc.pages[0].notes = L("ملاحظة خاصة بالأستاذ: ذكّر التلاميذ بالواجب.")
        try? store.save(doc)
        rec.pageCount = doc.pages.count

        let board = PKDrawing(strokes: boardStrokes())
        try? store.saveDrawing(board.dataRepresentation(), notebook: rec.uid, page: doc.pages[0].id)
        let img = PageRenderer.image(page: doc.pages[0], drawing: board, assets: nil, maxDimension: 480)
        if let data = img.jpegData(compressionQuality: 0.8) {
            store.saveThumb(data, notebook: rec.uid, page: doc.pages[0].id, isCover: true)
        }
        try? ctx.save()
    }

    /// An A4 portrait page with a mark at the top, in the middle and at the bottom: on a landscape screen
    /// it is shown at full width, one part at a time.
    private static func seedPortrait(_ ctx: ModelContext) {
        let paper = BackgroundSpec(kind: .ruled, paperHex: "#FFFFFF")
        guard let rec = Library.createNotebook(ctx, title: "A4", format: .a4, background: paper, folder: nil) else { return }
        let store = DocumentStore.shared
        guard let doc = try? store.load(rec.uid) else { return }
        var strokes: [PKStroke] = []
        for (y, hex) in [(140.0, "#1C50F9"), (877.0, "#17703F"), (1620.0, "#E0483A")] {
            let pts = wave(from: 120, to: 1120, y: CGFloat(y), amplitude: 36, cycles: 4).map(\.p)
            if let s = StrokeFX.uniform(pts, width: 12, color: UIColor(hex: hex), opacity: 1) { strokes.append(s) }
        }
        let drawing = PKDrawing(strokes: strokes)
        try? store.saveDrawing(drawing.dataRepresentation(), notebook: rec.uid, page: doc.pages[0].id)
        let img = PageRenderer.image(page: doc.pages[0], drawing: drawing, assets: nil, maxDimension: 480)
        if let data = img.jpegData(compressionQuality: 0.8) {
            store.saveThumb(data, notebook: rec.uid, page: doc.pages[0].id, isCover: true)
        }
        try? ctx.save()
    }

    private static func wave(from x0: CGFloat, to x1: CGFloat, y: CGFloat, amplitude: CGFloat, cycles: CGFloat) -> [InkSample] {
        let n = 160
        return (0...n).map { i in
            let t = CGFloat(i) / CGFloat(n)
            return InkSample(p: CGPoint(x: x0 + (x1 - x0) * t, y: y + sin(t * cycles * 2 * .pi) * amplitude), force: 0.4 + 0.8 * abs(sin(t * 5)),
                             altitude: .pi / 2, time: Double(i) * 0.008)
        }
    }

    static func boardStrokes() -> [PKStroke] {
        var out: [PKStroke] = []
        // Calligraphy pen.
        var qalam = PenPreset.standard(.calligraphy)
        qalam.colorHex = "#FFFFFF"
        qalam.width = 34
        let a = wave(from: 220, to: 1080, y: 250, amplitude: 70, cycles: 2.5)
        if let s = StrokeFX.makeStroke(a.map(\.p), widths: StrokeGeometry.calligraphyWidths(a, pen: qalam), color: .white, opacity: 1) { out.append(s) }
        // Brush.
        var brush = PenPreset.standard(.brush)
        brush.width = 30
        let b = wave(from: 220, to: 1080, y: 480, amplitude: 50, cycles: 1.5)
        if let s = StrokeFX.makeStroke(b.map(\.p), widths: StrokeGeometry.brushWidths(b, pen: brush), color: UIColor(hex: "#FFD84D"), opacity: 1) { out.append(s) }
        // Neon.
        let neon = UIColor(hex: "#00E5FF")
        let c = wave(from: 220, to: 1080, y: 700, amplitude: 60, cycles: 3).map(\.p)
        for (w, o, col) in [(34.0, 0.10, neon), (20.0, 0.22, neon), (8.0, 1.0, neon.mixed(with: .white, 0.7))] {
            if let s = StrokeFX.uniform(c, width: CGFloat(w), color: col, opacity: CGFloat(o)) { out.append(s) }
        }
        // Geometric pen: shapes.
        let shapes: [RecognizedShape] = [
            .ellipse(CGRect(x: 1250, y: 150, width: 260, height: 260)),
            .rectangle(CGRect(x: 1560, y: 170, width: 240, height: 200)),
            .triangle(CGPoint(x: 1380, y: 520), CGPoint(x: 1240, y: 760), CGPoint(x: 1520, y: 760)),
            .line(CGPoint(x: 1580, y: 760), CGPoint(x: 1820, y: 520))
        ]
        for shape in shapes {
            for pts in ShapeRecognizer.outlines(shape) {
                if let s = StrokeFX.uniform(pts, width: 7, color: UIColor(hex: "#9BE58A"), opacity: 1) { out.append(s) }
            }
        }
        return out
    }
}
