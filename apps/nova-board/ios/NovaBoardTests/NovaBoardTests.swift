import AVFoundation
import Combine
import CoreImage
import PencilKit
import XCTest
@testable import NovaBoard

private func tempStore() -> DocumentStore {
    DocumentStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("nb-tests-\(UUID().uuidString)", isDirectory: true))
}

private func makePDF(sizes: [CGSize]) -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("test-\(UUID().uuidString).pdf")
    let renderer = UIGraphicsPDFRenderer(bounds: CGRect(origin: .zero, size: sizes[0]))
    try? renderer.writePDF(to: url) { ctx in
        for (i, s) in sizes.enumerated() {
            ctx.beginPage(withBounds: CGRect(origin: .zero, size: s), pageInfo: [:])
            ("Page \(i + 1)" as NSString).draw(at: CGPoint(x: 40, y: 40), withAttributes: [.font: UIFont.systemFont(ofSize: 32)])
        }
    }
    return url
}

private func ghostStroke(_ pts: [CGPoint]) -> PKStroke {
    let cps = pts.enumerated().map { i, p in
        PKStrokePoint(location: p, timeOffset: Double(i) * 0.01, size: CGSize(width: 3, height: 3), opacity: 1, force: 0.5, azimuth: 0, altitude: .pi / 2)
    }
    return PKStroke(ink: PKInk(.pen, color: InkFactory.ghostColor), path: PKStrokePath(controlPoints: cps, creationDate: Date()))
}

private func linePoints(_ a: CGPoint, _ b: CGPoint, n: Int = 40) -> [CGPoint] {
    (0...n).map { i in
        let t = CGFloat(i) / CGFloat(n)
        return CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    }
}

final class ShapeRecognizerTests: XCTestCase {
    func testCircleBecomesEllipse() {
        var pts: [CGPoint] = []
        for i in 0...80 {
            let t = CGFloat(i) / 80 * 2 * .pi
            let wobble: CGFloat = 1 + 0.03 * sin(t * 7)
            pts.append(CGPoint(x: 400 + cos(t) * 120 * wobble, y: 300 + sin(t) * 120 * wobble))
        }
        guard case .ellipse(let r)? = ShapeRecognizer.recognize(pts) else { return XCTFail("expected an ellipse") }
        XCTAssertEqual(r.midX, 400, accuracy: 8)
        XCTAssertEqual(r.width, 240, accuracy: 20)
    }

    func testRoughRectangle() {
        let c = [CGPoint(x: 100, y: 100), CGPoint(x: 420, y: 106), CGPoint(x: 414, y: 300), CGPoint(x: 96, y: 294), CGPoint(x: 102, y: 104)]
        var pts: [CGPoint] = []
        for i in 0..<4 { pts += linePoints(c[i], c[i + 1], n: 30) }
        guard case .rectangle(let r)? = ShapeRecognizer.recognize(pts) else { return XCTFail("expected a rectangle, got \(String(describing: ShapeRecognizer.recognize(pts)))") }
        XCTAssertEqual(r.width, 324, accuracy: 12)
    }

    func testTriangle() {
        let c = [CGPoint(x: 300, y: 100), CGPoint(x: 500, y: 400), CGPoint(x: 120, y: 380), CGPoint(x: 300, y: 100)]
        var pts: [CGPoint] = []
        for i in 0..<3 { pts += linePoints(c[i], c[i + 1], n: 30) }
        guard case .triangle? = ShapeRecognizer.recognize(pts) else { return XCTFail("expected a triangle, got \(String(describing: ShapeRecognizer.recognize(pts)))") }
    }

    func testAlmostHorizontalLineSnaps() {
        let pts = linePoints(CGPoint(x: 100, y: 200), CGPoint(x: 600, y: 212)).enumerated().map { i, p in CGPoint(x: p.x, y: p.y + (i % 2 == 0 ? 1.5 : -1.5)) }
        guard case .line(let a, let b)? = ShapeRecognizer.recognize(pts) else { return XCTFail("expected a line") }
        XCTAssertEqual(a.y, b.y, accuracy: 0.001)
    }

    func testDiagonalLineKeepsItsAngle() {
        guard case .line(let a, let b)? = ShapeRecognizer.recognize(linePoints(CGPoint(x: 0, y: 0), CGPoint(x: 300, y: 300))) else { return XCTFail("expected a line") }
        XCTAssertEqual(b.x - a.x, b.y - a.y, accuracy: 0.5)
    }

    func testTinyScribbleIsIgnored() {
        XCTAssertNil(ShapeRecognizer.recognize([CGPoint(x: 1, y: 1), CGPoint(x: 3, y: 2)]))
    }

    func testOutlinesAreDense() {
        let o = ShapeRecognizer.outlines(.rectangle(CGRect(x: 0, y: 0, width: 200, height: 100)))
        XCTAssertEqual(o.count, 4)
        XCTAssertGreaterThan(o[0].count, 20)
    }
}

final class StrokeFXTests: XCTestCase {
    func testGhostDetectionAndRemoval() {
        let ghost = ghostStroke(linePoints(CGPoint(x: 10, y: 10), CGPoint(x: 200, y: 10)))
        XCTAssertTrue(StrokeFX.isGhost(ghost))
        let real = StrokeFX.uniform(linePoints(.zero, CGPoint(x: 50, y: 50)), width: 5, color: .red, opacity: 1)!
        XCTAssertFalse(StrokeFX.isGhost(real))
        XCTAssertEqual(StrokeFX.withoutGhosts(PKDrawing(strokes: [ghost, real])).strokes.count, 1)
    }

    func testCustomPensProduceRealStrokes() {
        let ghost = ghostStroke(linePoints(CGPoint(x: 100, y: 100), CGPoint(x: 500, y: 300), n: 60))
        XCTAssertEqual(StrokeFX.transform(ghost, pen: .standard(.calligraphy)).count, 1)
        XCTAssertEqual(StrokeFX.transform(ghost, pen: .standard(.brush)).count, 1)
        XCTAssertEqual(StrokeFX.transform(ghost, pen: .standard(.neon)).count, 3)
        XCTAssertEqual(StrokeFX.transform(ghost, pen: .standard(.geometric)).count, 1)
        XCTAssertTrue(StrokeFX.transform(ghost, pen: .standard(.laser)).isEmpty)
        XCTAssertTrue(StrokeFX.transform(ghost, pen: .standard(.fading)).isEmpty)
        for s in StrokeFX.transform(ghost, pen: .standard(.neon)) { XCTAssertFalse(StrokeFX.isGhost(s)) }
    }

    func testCalligraphyIsThickAcrossTheNibAndThinAlongIt() {
        var pen = PenPreset.standard(.calligraphy)
        pen.nibAngle = 45
        pen.pressure = false
        // Along the nib (up-right on screen) → thin; across it (down-right) → thick.
        let along = linePoints(CGPoint(x: 0, y: 300), CGPoint(x: 300, y: 0)).map { InkSample(p: $0) }
        let across = linePoints(CGPoint(x: 0, y: 0), CGPoint(x: 300, y: 300)).map { InkSample(p: $0) }
        let thin = StrokeGeometry.calligraphyWidths(along, pen: pen)[20]
        let thick = StrokeGeometry.calligraphyWidths(across, pen: pen)[20]
        XCTAssertLessThan(thin, CGFloat(pen.width) * 0.25)
        XCTAssertGreaterThan(thick, CGFloat(pen.width) * 0.9)
    }

    func testBrushTapersAtBothEnds() {
        let s = linePoints(.zero, CGPoint(x: 400, y: 0), n: 80).enumerated().map { i, p in InkSample(p: p, force: 0.8, altitude: .pi / 2, time: Double(i) * 0.01) }
        let w = StrokeGeometry.brushWidths(s, pen: .standard(.brush))
        XCTAssertLessThan(w[0], w[40])
        XCTAssertLessThan(w[80], w[40])
    }

    func testInkToolsAreValid() {
        for kind in PenKind.allCases {
            var pen = PenPreset.standard(kind)
            pen.width = 500 // far outside every valid range: must be clamped, not crash
            _ = InkFactory.pkTool(for: pen)
        }
        _ = InkFactory.eraser(partial: true, width: 1000)
        _ = InkFactory.eraser(partial: false, width: 10)
    }
}

final class LinePenTests: XCTestCase {
    private let line = linePoints(CGPoint(x: 100, y: 300), CGPoint(x: 700, y: 304), n: 120)

    func testDashedLineIsCutIntoDashes() {
        let dashes = StrokeFX.polylines(.dashed, points: line, width: 5)
        XCTAssertGreaterThan(dashes.count, 8)
        // An almost straight stroke is straightened: every dash lies on one horizontal line.
        let ys = dashes.flatMap { $0 }.map(\.y)
        XCTAssertEqual(ys.min()!, ys.max()!, accuracy: 0.01)
        let ghost = ghostStroke(line)
        XCTAssertEqual(StrokeFX.transform(ghost, pen: .standard(.dashed)).count, StrokeFX.polylines(.dashed, points: StrokeFX.samples(ghost).map(\.p), width: 5).count)
    }

    func testDottedLine() {
        let dots = StrokeFX.polylines(.dotted, points: line, width: 6)
        XCTAssertGreaterThan(dots.count, 20)
        XCTAssertTrue(dots.allSatisfy { $0.count == 2 })
    }

    func testWavyLineSwingsAroundTheStroke() {
        let wave = StrokeFX.polylines(.wavy, points: line, width: 5)
        XCTAssertEqual(wave.count, 1)
        let ys = wave[0].map(\.y)
        let base = (ys.first! + ys.last!) / 2
        XCTAssertGreaterThan(ys.max()! - base, 5)
        XCTAssertGreaterThan(base - ys.min()!, 5)
        XCTAssertEqual(ys.first!, base, accuracy: 1.5) // the wave starts and ends on the line
    }

    func testArrowHasBodyAndTwoHeadStrokesMeetingAtTheTip() {
        let parts = StrokeFX.polylines(.arrow, points: line, width: 6)
        XCTAssertEqual(parts.count, 3)
        let tip = parts[0].last!
        XCTAssertEqual(parts[1].last!.x, tip.x, accuracy: 0.01)
        XCTAssertEqual(parts[2].last!.x, tip.x, accuracy: 0.01)
        XCTAssertLessThan(parts[1].first!.x, tip.x) // the head points back along the stroke
        XCTAssertEqual(StrokeFX.transform(ghostStroke(line), pen: .standard(.arrow)).count, 3)
    }

    func testHighlighterIsOneSeeThroughStroke() {
        let out = StrokeFX.transform(ghostStroke(line), pen: .standard(.highlighter))
        XCTAssertEqual(out.count, 1)
        XCTAssertFalse(StrokeFX.isGhost(out[0]))
        let alpha = out[0].ink.color.cgColor.alpha
        XCTAssertLessThan(alpha, 0.6)
        XCTAssertGreaterThan(alpha, 0.2)
        // Neon: a faint halo, a stronger one and a solid core.
        let neon = StrokeFX.transform(ghostStroke(line), pen: .standard(.neon)).map { $0.ink.color.cgColor.alpha }
        XCTAssertEqual(neon.count, 3)
        XCTAssertLessThan(neon[0], neon[1])
        XCTAssertEqual(neon[2], 1, accuracy: 0.01)
    }

    func testCurvedStrokesAreNotStraightened() {
        var curve: [CGPoint] = []
        for i in 0...100 {
            let t = CGFloat(i) / 100
            curve.append(CGPoint(x: 100 + t * 500, y: 300 + sin(t * .pi) * 160))
        }
        let out = StrokeFX.straightened(curve)
        XCTAssertGreaterThan(out.map(\.y).max()! - 300, 100)
    }
}

final class ElementTests: XCTestCase {
    func testPagesSavedByTheFirstBuildStillOpen() throws {
        // Build 4 wrote pages without an "elements" key.
        let json = """
        {"id":"7F1C2E7A-0C61-4C0B-9E42-6E6D1B2C3D4E","width":1920,"height":1080,"notes":"n","isHidden":false,
         "background":{"kind":"blank","paperHex":"#14161A","lineIntensity":0.5,"spacing":54,"rtl":true,"pdfPage":0}}
        """
        let page = try JSONDecoder().decode(BoardPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.notes, "n")
        XCTAssertTrue(page.elements.isEmpty)
        var copy = page
        copy.elements = [BoardElement(kind: .sticker, x: 10, y: 20, width: 100, height: 100, sticker: StickerCatalog.emojiID("⭐️"))]
        let back = try JSONDecoder().decode(BoardPage.self, from: JSONEncoder().encode(copy))
        XCTAssertEqual(back, copy)
    }

    func testStickersRender() {
        let star = StickerRenderer.image(StickerCatalog.emojiID("⭐️"))
        XCTAssertEqual(star.size, CGSize(width: 256, height: 256))
        let badge = StickerCatalog.badgeID(text: "مهم", hex: "#E0483A")
        XCTAssertGreaterThan(StickerRenderer.aspect(badge), 1.3)
        XCTAssertEqual(StickerRenderer.image(badge).size.height, 256)
    }

    func testImagesAreBoundedAndKeepTransparency() throws {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        let big = UIGraphicsImageRenderer(size: CGSize(width: 4000, height: 2000), format: fmt).image { ctx in
            UIColor.red.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2000, height: 2000))
        }
        let prepared = try XCTUnwrap(ImageImport.prepare(try XCTUnwrap(big.pngData())))
        XCTAssertEqual(prepared.size.width, 2560, accuracy: 1)
        XCTAssertEqual(prepared.size.height, 1280, accuracy: 1)
        XCTAssertEqual(prepared.ext, "png")
        let opaque = try XCTUnwrap(ImageImport.prepare(try XCTUnwrap(big.jpegData(compressionQuality: 0.8))))
        XCTAssertEqual(opaque.ext, "jpg")
        XCTAssertNil(ImageImport.prepare(Data("not an image".utf8)))
    }

    func testPageWithElementsRendersAndExports() throws {
        let store = tempStore()
        var doc = try store.create(title: "E", format: .wide, background: .paper)
        doc.pages[0].elements = [
            BoardElement(kind: .sticker, x: 200, y: 200, width: 300, height: 300, rotation: 0.4, sticker: StickerCatalog.emojiID("🔴")),
            BoardElement(kind: .image, x: 600, y: 200, width: 300, height: 300, asset: "missing.png")
        ]
        try store.save(doc)
        let img = PageRenderer.image(page: doc.pages[0], drawing: nil, assets: store.assetsURL(doc.id), maxDimension: 480)
        XCTAssertEqual(img.size.width, 480)
        // The sticker is really drawn: the page is no longer plain white there.
        let cg = try XCTUnwrap(img.cgImage)
        let data = try XCTUnwrap(cg.dataProvider?.data) as Data
        let bpr = cg.bytesPerRow, x = 87, y = 87 // centre of the sticker at this scale
        let pixel = [data[y * bpr + x * 4], data[y * bpr + x * 4 + 1], data[y * bpr + x * 4 + 2]]
        XCTAssertFalse(pixel.allSatisfy { $0 > 245 }, "sticker missing at its position: \(pixel)")
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("el-\(UUID().uuidString).pdf")
        try PageRenderer.exportPDF(doc: doc, store: store, includeInk: true, includeHidden: true, to: out)
        XCTAssertEqual(CGPDFDocument(out as CFURL)?.numberOfPages, 1)
    }
}

final class DocumentStoreTests: XCTestCase {
    func testCreateSaveReloadDrawing() throws {
        let store = tempStore()
        let doc = try store.create(title: "درس", format: .wide, background: .board, pageCount: 2)
        let loaded = try store.load(doc.id)
        XCTAssertEqual(loaded.pages.count, 2)
        XCTAssertEqual(loaded.title, "درس")
        XCTAssertEqual(loaded.pages[0].size, CGSize(width: 1920, height: 1080))

        let stroke = StrokeFX.uniform(linePoints(.zero, CGPoint(x: 100, y: 100)), width: 4, color: .black, opacity: 1)!
        try store.saveDrawing(PKDrawing(strokes: [stroke, stroke]).dataRepresentation(), notebook: doc.id, page: doc.pages[0].id)
        XCTAssertEqual(store.loadDrawing(doc.id, page: doc.pages[0].id).strokes.count, 2)
        XCTAssertEqual(store.loadDrawing(doc.id, page: doc.pages[1].id).strokes.count, 0)
        XCTAssertEqual(store.allNotebookIDs(), [doc.id])
    }

    func testDuplicateAndDelete() throws {
        let store = tempStore()
        let doc = try store.create(title: "A", format: .a4, background: .paper)
        let copy = try store.duplicate(doc.id, title: "B")
        XCTAssertNotEqual(copy.id, doc.id)
        XCTAssertEqual(try store.load(copy.id).title, "B")
        store.delete(doc.id)
        XCTAssertThrowsError(try store.load(doc.id))
        XCTAssertEqual(store.allNotebookIDs(), [copy.id])
    }

    func testImportPDFCreatesOnePagePerPDFPage() throws {
        let store = tempStore()
        let doc = try store.create(title: "PDF", format: .a4, background: .paper)
        let pdf = makePDF(sizes: [CGSize(width: 595, height: 842), CGSize(width: 595, height: 842), CGSize(width: 960, height: 540)])
        let pages = try store.importPDF(from: pdf, notebook: doc.id)
        XCTAssertEqual(pages.count, 3)
        XCTAssertEqual(pages[0].background.kind, .pdf)
        XCTAssertEqual(pages[2].background.pdfPage, 2)
        XCTAssertEqual(pages[0].size.width, 1240, accuracy: 1.5) // A4 keeps its proportions
        XCTAssertEqual(pages[0].size.height, 1754, accuracy: 0.5)
        XCTAssertEqual(pages[2].size, CGSize(width: 1920, height: 1080))
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.assetsURL(doc.id).appendingPathComponent(pages[0].background.asset!).path))
    }

    func testUnreadablePDFIsRejected() throws {
        let store = tempStore()
        let doc = try store.create(title: "X", format: .a4, background: .paper)
        let bad = FileManager.default.temporaryDirectory.appendingPathComponent("bad-\(UUID().uuidString).pdf")
        try Data("not a pdf".utf8).write(to: bad)
        XCTAssertThrowsError(try store.importPDF(from: bad, notebook: doc.id))
    }
}

final class RenderingTests: XCTestCase {
    func testEveryTemplateRendersOnPaperAndOnBoard() {
        for kind in PaperKind.library {
            for hex in ["#FFFFFF", "#14161A"] {
                let page = BoardPage(format: .wide, background: BackgroundSpec(kind: kind, paperHex: hex))
                let img = PageRenderer.image(page: page, drawing: nil, assets: nil, maxDimension: 320)
                XCTAssertEqual(img.size.width, 320, "\(kind)")
                XCTAssertEqual(img.size.height, 180, "\(kind)")
            }
        }
    }

    func testMissingAssetsDoNotCrash() {
        let page = BoardPage(format: .a4, background: BackgroundSpec(kind: .pdf, paperHex: "#FFFFFF", asset: "missing.pdf", pdfPage: 3))
        XCTAssertEqual(PageRenderer.image(page: page, drawing: nil, assets: FileManager.default.temporaryDirectory, maxDimension: 100).size.height, 100)
    }

    func testExportPDFKeepsPagesAndSkipsHiddenOnes() throws {
        let store = tempStore()
        var doc = try store.create(title: "E", format: .wide, background: .board, pageCount: 3)
        doc.pages[1].isHidden = true
        let pdf = makePDF(sizes: [CGSize(width: 595, height: 842)])
        doc.pages += try store.importPDF(from: pdf, notebook: doc.id)
        try store.save(doc)
        let stroke = StrokeFX.uniform(linePoints(CGPoint(x: 100, y: 100), CGPoint(x: 900, y: 600)), width: 8, color: .white, opacity: 1)!
        try store.saveDrawing(PKDrawing(strokes: [stroke]).dataRepresentation(), notebook: doc.id, page: doc.pages[0].id)

        let out = FileManager.default.temporaryDirectory.appendingPathComponent("out-\(UUID().uuidString).pdf")
        try PageRenderer.exportPDF(doc: doc, store: store, includeInk: true, includeHidden: false, to: out)
        let result = try XCTUnwrap(CGPDFDocument(out as CFURL))
        XCTAssertEqual(result.numberOfPages, 3) // 3 board pages − 1 hidden + 1 PDF page
        let last = try XCTUnwrap(result.page(at: 3)).getBoxRect(.mediaBox)
        XCTAssertEqual(last.width, 1240, accuracy: 1.5)
        XCTAssertEqual(last.height, 1754, accuracy: 0.5)
    }
}

@MainActor
final class PresentationTests: XCTestCase {
    func testTargetRectPerMode() {
        let page = CGSize(width: 1920, height: 1080)
        let viewport = CGRect(x: 400, y: 200, width: 600, height: 300)
        let full = CGRect(origin: .zero, size: page)
        XCTAssertEqual(PresentationHub.targetRect(mode: .mirror, pageSize: page, teacherViewport: viewport, customRegion: nil), viewport)
        // The teacher's zoom must not move the audience picture outside mirror mode.
        XCTAssertEqual(PresentationHub.targetRect(mode: .clean, pageSize: page, teacherViewport: viewport, customRegion: nil), full)
        XCTAssertEqual(PresentationHub.targetRect(mode: .whiteboard, pageSize: page, teacherViewport: viewport, customRegion: viewport), full)
        XCTAssertEqual(PresentationHub.targetRect(mode: .presenter, pageSize: page, teacherViewport: viewport, customRegion: nil), full)
        let region = CGRect(x: 0, y: 0, width: 960, height: 540)
        XCTAssertEqual(PresentationHub.targetRect(mode: .presenter, pageSize: page, teacherViewport: viewport, customRegion: region), region)
        XCTAssertEqual(PresentationHub.targetRect(mode: .mirror, pageSize: page, teacherViewport: .zero, customRegion: nil), full)
    }

    func testTallPagesFillTheWidthOfALandscapeScreen() {
        let screen = CGSize(width: 1920, height: 1080)
        XCTAssertTrue(PresentationHub.fillsWidth(pageSize: PageFormat.a4.size, screen: screen))
        XCTAssertTrue(PresentationHub.fillsWidth(pageSize: PageFormat.vertical.size, screen: screen))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: PageFormat.wide.size, screen: screen))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: PageFormat.classic.size, screen: screen))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: PageFormat.a4Landscape.size, screen: screen))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: PageFormat.broadcast.size, screen: screen))
        // An A4 page on an old 4:3 projector would also be a strip in the middle.
        XCTAssertTrue(PresentationHub.fillsWidth(pageSize: PageFormat.a4.size, screen: CGSize(width: 1024, height: 768)))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: .zero, screen: screen))
        XCTAssertFalse(PresentationHub.fillsWidth(pageSize: PageFormat.a4.size, screen: .zero))
    }

    func testWidthBandHasTheShapeOfTheScreenAndFollowsThePen() {
        let page = PageFormat.a4.size // 1240 × 1754
        let screen = CGSize(width: 1920, height: 1080)
        let h = 1240.0 * 1080 / 1920 // 697.5
        // A new page starts at its top.
        var band = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 0, y: 0, width: 1240, height: 1), previous: nil)
        XCTAssertEqual(band, CGRect(x: 0, y: 0, width: 1240, height: h))
        XCTAssertEqual(band.width / band.height, 16.0 / 9.0, accuracy: 0.0001)
        // The band fills the screen exactly: no bars.
        let fit = PresentationHub.layout(target: band, screen: screen).frame
        XCTAssertEqual(fit.minX, 0, accuracy: 0.01)
        XCTAssertEqual(fit.minY, 0, accuracy: 0.01)
        XCTAssertEqual(fit.width, 1920, accuracy: 0.01)
        XCTAssertEqual(fit.height, 1080, accuracy: 0.01)

        // Writing inside the band does not move it.
        let inside = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 500, y: 300, width: 220, height: 220), previous: band)
        XCTAssertEqual(inside, band)

        // Writing lower on the page scrolls just enough to show the pen.
        band = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 500, y: 1390, width: 220, height: 220), previous: band)
        XCTAssertEqual(band.maxY, 1610, accuracy: 0.01)
        XCTAssertEqual(band.height, h, accuracy: 0.01)
        // Going back up scrolls up just enough as well.
        band = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 500, y: 890, width: 220, height: 220), previous: band)
        XCTAssertEqual(band.minY, 890, accuracy: 0.01)
        // The band never leaves the page.
        band = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 500, y: 1700, width: 220, height: 220), previous: band)
        XCTAssertEqual(band.maxY, 1754, accuracy: 0.01)
        // A zoomed view taller than the band is centred.
        band = PresentationHub.widthBand(pageSize: page, screen: screen, focus: CGRect(x: 0, y: 500, width: 1240, height: 800), previous: band)
        XCTAssertEqual(band.midY, 900, accuracy: 0.01)
        // Nothing to follow: stay.
        XCTAssertEqual(PresentationHub.widthBand(pageSize: page, screen: screen, focus: .null, previous: band), band)
    }

    func testMirrorIsExtendedToTheShapeOfTheScreen() {
        let wide = PageFormat.wide.size
        let screen = CGSize(width: 1920, height: 1080)
        // A square view gets more of the page on both sides.
        var r = PresentationHub.expanded(CGRect(x: 400, y: 300, width: 300, height: 300), toShapeOf: screen, pageSize: wide)
        XCTAssertEqual(r.height, 300, accuracy: 0.01)
        XCTAssertEqual(r.width, 300 * 16.0 / 9.0, accuracy: 0.01)
        XCTAssertEqual(r.midX, 550, accuracy: 0.01)
        let fit = PresentationHub.layout(target: r, screen: screen).frame
        XCTAssertEqual(fit.width, 1920, accuracy: 0.01)
        XCTAssertEqual(fit.height, 1080, accuracy: 0.01)
        // At the edge of the page it grows inwards.
        r = PresentationHub.expanded(CGRect(x: 0, y: 0, width: 200, height: 400), toShapeOf: screen, pageSize: wide)
        XCTAssertEqual(r.minX, 0, accuracy: 0.01)
        XCTAssertEqual(r.width, 400 * 16.0 / 9.0, accuracy: 0.01)
        // It never shows more than the page has.
        r = PresentationHub.expanded(CGRect(x: 100, y: 200, width: 600, height: 900), toShapeOf: screen, pageSize: PageFormat.a4.size)
        XCTAssertEqual(r, CGRect(x: 0, y: 200, width: 1240, height: 900))
        // A view wider than the screen grows in height.
        r = PresentationHub.expanded(CGRect(x: 0, y: 0, width: 1000, height: 200), toShapeOf: screen, pageSize: wide)
        XCTAssertEqual(r.height, 562.5, accuracy: 0.01)
        XCTAssertEqual(r.minY, 0, accuracy: 0.01)
        // Already the right shape: unchanged.
        let same = CGRect(x: 100, y: 100, width: 960, height: 540)
        XCTAssertEqual(PresentationHub.expanded(same, toShapeOf: screen, pageSize: wide), same)
    }

    func testAudienceRectPerModeOnATallPage() {
        let page = PageFormat.a4.size
        let screen = CGSize(width: 1920, height: 1080)
        let full = CGRect(origin: .zero, size: page)
        let view = CGRect(x: 200, y: 600, width: 500, height: 500)
        let top = CGRect(x: 0, y: 0, width: page.width, height: 1)
        func rect(_ mode: PresentationMode, region: CGRect? = nil) -> CGRect {
            PresentationHub.audienceRect(mode: mode, pageSize: page, teacherViewport: view, customRegion: region, focus: top, screen: screen, previous: nil)
        }
        XCTAssertEqual(rect(.clean), CGRect(x: 0, y: 0, width: 1240, height: 697.5))
        XCTAssertEqual(rect(.whiteboard), CGRect(x: 0, y: 0, width: 1240, height: 697.5))
        // Presenter mode keeps the overview, or the locked region.
        XCTAssertEqual(rect(.presenter), full)
        XCTAssertEqual(rect(.presenter, region: view), view)
        // Mirror: the teacher's view, widened to 16:9.
        let m = rect(.mirror)
        XCTAssertEqual(m.height, 500, accuracy: 0.01)
        XCTAssertEqual(m.width, 500 * 16.0 / 9.0, accuracy: 0.01)
        XCTAssertTrue(m.contains(view))

        // A page that fits the screen is still shown whole.
        let wide = PageFormat.wide.size
        XCTAssertEqual(PresentationHub.audienceRect(mode: .clean, pageSize: wide, teacherViewport: view, customRegion: nil, focus: view, screen: screen, previous: nil),
                       CGRect(origin: .zero, size: wide))
    }

    func testOutlineOnlyWhenTheAudienceSeesPartOfThePage() {
        let page = PageFormat.a4.size
        let band = CGRect(x: 0, y: 300, width: 1240, height: 697.5)
        XCTAssertEqual(PresentationHub.outline(target: band, pageSize: page, mode: .clean), band)
        XCTAssertNil(PresentationHub.outline(target: band, pageSize: page, mode: .mirror))
        XCTAssertNil(PresentationHub.outline(target: CGRect(origin: .zero, size: page), pageSize: page, mode: .clean))
        XCTAssertNil(PresentationHub.outline(target: nil, pageSize: page, mode: .clean))
    }

    func testPenMovesTheAudienceOnATallPageOnly() {
        let hub = PresentationHub.shared
        let screen = CGSize(width: 1920, height: 1080)
        hub.mode = .clean
        hub.setContent(page: BoardPage(format: .a4, background: .board), assets: nil, drawing: PKDrawing())
        var layouts = 0
        let c = hub.changes.sink { if case .layout = $0 { layouts += 1 } }
        var band = hub.target(screen: screen, previous: nil)
        XCTAssertEqual(band.minY, 0, accuracy: 0.01)
        hub.live(.append([InkSample(p: CGPoint(x: 600, y: 1500))]))
        XCTAssertEqual(layouts, 1)
        band = hub.target(screen: screen, previous: band)
        XCTAssertTrue(band.contains(CGPoint(x: 600, y: 1500)))
        XCTAssertEqual(band.width, 1240, accuracy: 0.01)
        // Zooming in on another part of the page moves the audience there too.
        hub.updateViewport(CGRect(x: 100, y: 100, width: 600, height: 400))
        XCTAssertEqual(layouts, 2)
        band = hub.target(screen: screen, previous: band)
        XCTAssertTrue(band.contains(CGRect(x: 100, y: 100, width: 600, height: 400)))

        // A page that fits the screen does not move with the pen.
        hub.setContent(page: BoardPage(format: .wide, background: .board), assets: nil, drawing: PKDrawing())
        let before = layouts
        hub.live(.append([InkSample(p: CGPoint(x: 600, y: 900))]))
        XCTAssertEqual(layouts, before)
        XCTAssertEqual(hub.target(screen: screen, previous: nil), CGRect(x: 0, y: 0, width: 1920, height: 1080))
        c.cancel()
        hub.clearContent()
    }

    func testLetterboxLayout() {
        // 16:9 page on a 4K screen: fills it exactly at 2×.
        var l = PresentationHub.layout(target: CGRect(x: 0, y: 0, width: 1920, height: 1080), screen: CGSize(width: 3840, height: 2160))
        XCTAssertEqual(l.scale, 2, accuracy: 0.0001)
        XCTAssertEqual(l.frame, CGRect(x: 0, y: 0, width: 3840, height: 2160))
        // 4:3 page on a 16:9 screen: pillar-boxed and centred.
        l = PresentationHub.layout(target: CGRect(x: 0, y: 0, width: 1600, height: 1200), screen: CGSize(width: 1920, height: 1080))
        XCTAssertEqual(l.scale, 0.9, accuracy: 0.0001)
        XCTAssertEqual(l.frame.minX, 240, accuracy: 0.01)
        XCTAssertEqual(l.frame.height, 1080, accuracy: 0.01)
        // 9:16 page.
        l = PresentationHub.layout(target: CGRect(x: 0, y: 0, width: 1080, height: 1920), screen: CGSize(width: 1920, height: 1080))
        XCTAssertEqual(l.frame.width, 607.5, accuracy: 0.01)
    }

    func testViewportOnlyMovesAudienceInMirrorMode() {
        let hub = PresentationHub.shared
        hub.mode = .clean
        hub.setContent(page: BoardPage(format: .wide, background: .board), assets: nil, drawing: PKDrawing())
        var layouts = 0
        let c = hub.changes.sink { if case .layout = $0 { layouts += 1 } }
        hub.updateViewport(CGRect(x: 10, y: 10, width: 500, height: 300))
        XCTAssertEqual(layouts, 0)
        hub.mode = .mirror
        let afterModeChange = layouts
        hub.updateViewport(CGRect(x: 20, y: 20, width: 500, height: 300))
        XCTAssertEqual(layouts, afterModeChange + 1)
        XCTAssertEqual(hub.currentTarget, CGRect(x: 20, y: 20, width: 500, height: 300))
        c.cancel()
        hub.mode = .clean
        hub.clearContent()
    }

    func testAudienceNeverReceivesTrackingStrokes() {
        let hub = PresentationHub.shared
        let ghost = ghostStroke(linePoints(.zero, CGPoint(x: 100, y: 0)))
        hub.updateDrawing(PKDrawing(strokes: [ghost]))
        XCTAssertTrue(hub.drawing.strokes.isEmpty)
        hub.clearContent()
    }
}

@MainActor
final class EditorModelTests: XCTestCase {
    private func makeModel() throws -> (EditorModel, DocumentStore, NotebookRecord) {
        let store = tempStore()
        let doc = try store.create(title: "T", format: .wide, background: .board, pageCount: 3)
        let rec = NotebookRecord(uid: doc.id, title: "T", folderID: nil, pageCount: 3, formatID: "16:9")
        let tools = ToolState(defaults: UserDefaults(suiteName: "nb-tests-\(UUID().uuidString)")!)
        let model = try XCTUnwrap(EditorModel(record: rec, context: nil, tools: tools, store: store))
        return (model, store, rec)
    }

    func testPageOperations() throws {
        let (model, store, rec) = try makeModel()
        let ids = model.pages.map(\.id)
        model.addPage()
        XCTAssertEqual(model.pages.count, 4)
        XCTAssertEqual(model.pageIndex, 1)

        model.duplicatePage(ids[2])
        XCTAssertEqual(model.pages.count, 5)

        model.deletePage(ids[1])
        XCTAssertEqual(model.pages.count, 4)
        XCTAssertEqual(model.doc.deletedPages.first?.id, ids[1])
        model.restorePage(ids[1])
        XCTAssertEqual(model.pages.count, 5)
        XCTAssertTrue(model.doc.deletedPages.isEmpty)

        let currentID = model.page.id
        model.movePages(from: IndexSet(integer: 0), to: model.pages.count)
        XCTAssertEqual(model.pages.last?.id, ids[0])
        XCTAssertEqual(model.page.id, currentID)

        model.close()
        XCTAssertEqual(try store.load(model.notebookID).pages.count, 5)
        XCTAssertEqual(rec.pageCount, 5)
    }

    func testHiddenPagesAreSkippedAndNotesPersist() throws {
        let (model, store, _) = try makeModel()
        let ids = model.pages.map(\.id)
        model.toggleHidden(ids[1])
        XCTAssertEqual(model.nextVisiblePage?.id, ids[2])
        model.step(1)
        XCTAssertEqual(model.page.id, ids[2])
        model.step(-1)
        XCTAssertEqual(model.page.id, ids[0])
        model.setNotes("ملاحظة سرية")
        model.close()
        let saved = try store.load(model.notebookID)
        XCTAssertEqual(saved.pages[0].notes, "ملاحظة سرية")
        XCTAssertTrue(saved.pages[1].isHidden)
    }

    func testWhiteboardPageTakesTheShapeOfTheAudienceScreen() throws {
        let (model, _, _) = try makeModel()
        model.addBoardPage(fitting: CGSize(width: 1920, height: 1200))
        XCTAssertEqual(model.page.size, CGSize(width: 1920, height: 1200))
        model.addBoardPage(fitting: CGSize(width: 1080, height: 1920))
        XCTAssertEqual(model.page.size, CGSize(width: 1080, height: 1920))
        // Without a screen, the notebook's own format.
        model.addBoardPage()
        XCTAssertEqual(model.page.size, model.pages[0].size)
        model.close()
    }

    func testBroadcastPageHasTheSizeOfTheBoardAreaBesideTheCamera() throws {
        let (model, _, _) = try makeModel()
        let before = model.pages.count
        model.addBroadcastPage()
        XCTAssertEqual(model.pages.count, before + 1)
        XCTAssertEqual(model.page.size, CGSize(width: 1312, height: 1080))
        model.close()
    }

    func testInkIsSavedPerPageAndSurvivesReopening() throws {
        let (model, store, rec) = try makeModel()
        let stroke = StrokeFX.uniform(linePoints(CGPoint(x: 100, y: 100), CGPoint(x: 800, y: 500)), width: 6, color: .white, opacity: 1)!
        model.canvas.canvas.drawing = PKDrawing(strokes: [stroke])
        model.canvas.canvasViewDrawingDidChange(model.canvas.canvas)
        model.go(to: 1)
        XCTAssertTrue(model.canvas.drawing.strokes.isEmpty)
        model.close()
        XCTAssertEqual(store.loadDrawing(model.notebookID, page: model.pages[0].id).strokes.count, 1)
        XCTAssertEqual(store.loadDrawing(model.notebookID, page: model.pages[1].id).strokes.count, 0)

        let tools = ToolState(defaults: UserDefaults(suiteName: "nb-tests-\(UUID().uuidString)")!)
        let again = try XCTUnwrap(EditorModel(record: rec, context: nil, tools: tools, store: store))
        XCTAssertEqual(again.canvas.drawing.strokes.count, 1)
        again.close()
    }

    func testStrokesOutsideThePageAreDropped() throws {
        let (model, _, _) = try makeModel()
        let outside = StrokeFX.uniform(linePoints(CGPoint(x: -500, y: -500), CGPoint(x: -300, y: -300)), width: 6, color: .white, opacity: 1)!
        let inside = StrokeFX.uniform(linePoints(CGPoint(x: 100, y: 100), CGPoint(x: 300, y: 300)), width: 6, color: .white, opacity: 1)!
        model.canvas.canvas.drawing = PKDrawing(strokes: [inside, outside])
        model.canvas.canvasViewDrawingDidChange(model.canvas.canvas)
        XCTAssertEqual(model.canvas.drawing.strokes.count, 1)
        model.close()
    }

    func testStickersAndImagesOnAPage() throws {
        let (model, store, _) = try makeModel()
        model.insertSticker(StickerCatalog.emojiID("⭐️"))
        XCTAssertEqual(model.page.elements.count, 1)
        XCTAssertEqual(model.tools.active, .select)
        XCTAssertEqual(model.selectedElementID, model.page.elements[0].id)
        let pageRect = CGRect(origin: .zero, size: model.page.size)
        XCTAssertTrue(pageRect.contains(model.page.elements[0].frame))
        XCTAssertEqual(model.hub.content?.page.elements.count, 1, "the audience must see the sticker")

        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 800, height: 400), format: fmt).image { ctx in
            UIColor.blue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 800, height: 400))
        }
        model.insertImage(data: try XCTUnwrap(picture.jpegData(compressionQuality: 0.9)))
        XCTAssertEqual(model.page.elements.count, 2)
        let image = model.page.elements[1]
        XCTAssertEqual(image.width / image.height, 2, accuracy: 0.01)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.assetsURL(model.notebookID).appendingPathComponent(try XCTUnwrap(image.asset)).path))

        model.duplicateSelectedElement()
        XCTAssertEqual(model.page.elements.count, 3)
        model.moveSelectedElement(toFront: false)
        XCTAssertEqual(model.page.elements[0].id, model.selectedElementID)
        model.toggleLockSelectedElement()
        XCTAssertTrue(model.page.elements[0].locked)
        model.deleteSelectedElement()
        XCTAssertEqual(model.page.elements.count, 2)

        model.insertImage(data: Data("broken".utf8))
        XCTAssertNotNil(model.lastError)
        XCTAssertEqual(model.page.elements.count, 2)

        // Elements belong to their page and survive closing.
        model.go(to: 1)
        XCTAssertTrue(model.page.elements.isEmpty)
        model.close()
        XCTAssertEqual(try store.load(model.notebookID).pages[0].elements.count, 2)
    }

    func testBoardPageAndBackgroundChange() throws {
        let (model, store, _) = try makeModel()
        model.addBoardPage()
        XCTAssertTrue(model.page.background.isDark)
        model.setBackground(BackgroundSpec(kind: .cornell, paperHex: "#FFFFFF"), allPages: false)
        XCTAssertEqual(model.page.background.kind, .cornell)
        model.setBackground(BackgroundSpec(kind: .grid, paperHex: "#FBF5E6"), allPages: true)
        model.close()
        XCTAssertTrue(try store.load(model.notebookID).pages.allSatisfy { $0.background.kind == .grid })
    }
}

@MainActor
final class ToolStateTests: XCTestCase {
    private func fresh() -> (ToolState, UserDefaults) {
        let d = UserDefaults(suiteName: "nb-tools-\(UUID().uuidString)")!
        return (ToolState(defaults: d), d)
    }

    func testSettingsArePerPenAndPersist() {
        let (tools, defaults) = fresh()
        tools.select(.calligraphy)
        tools.pen.width = 44
        tools.pen.nibAngle = 30
        tools.select(.neon)
        tools.setColor("#FF00FF")
        tools.addFavorite()
        tools.select(.calligraphy)
        XCTAssertEqual(tools.pen.width, 44)
        XCTAssertEqual(tools.pen.nibAngle, 30)

        let reloaded = ToolState(defaults: defaults)
        XCTAssertEqual(reloaded.pen.kind, .calligraphy)
        XCTAssertEqual(reloaded.pen.width, 44)
        XCTAssertEqual(reloaded.favorites.count, 1)
        XCTAssertEqual(reloaded.favorites.first?.colorHex, "#FF00FF")
    }

    func testInkAdaptsToBoardAndPaper() {
        let (tools, _) = fresh()
        tools.select(.ballpoint)
        tools.setColor("#111111")
        tools.adaptInk(toDarkPaper: true)
        XCTAssertEqual(tools.pen.colorHex, "#FFFFFF")
        tools.adaptInk(toDarkPaper: false)
        XCTAssertEqual(tools.pen.colorHex, "#111111")
        tools.setColor("#E0483A")
        tools.adaptInk(toDarkPaper: true)
        XCTAssertEqual(tools.pen.colorHex, "#E0483A")
    }

    func testPencilTurnsOffFingerDrawingOnlyOnce() {
        let (tools, _) = fresh()
        tools.setFingerDraws(true)
        tools.pencilDetected()
        XCTAssertTrue(tools.fingerDraws, "an explicit choice by the user must be respected")
        let (other, _) = fresh()
        if !ProcessInfo.processInfo.arguments.contains("-uitest") {
            other.pencilDetected()
            XCTAssertFalse(other.fingerDraws)
        }
    }

    func testPencilGestures() {
        let (tools, _) = fresh()
        tools.select(.ballpoint)
        tools.toggleEraser()
        XCTAssertEqual(tools.active, .eraserStroke)
        tools.toggleEraser()
        XCTAssertEqual(tools.active, .pen)
    }
}

final class LocalizationTests: XCTestCase {
    func testThreeLanguagesShipAndAreTranslated() throws {
        let main = Bundle(for: PageCanvasViewController.self)
        for lang in ["ar", "en", "fr"] {
            XCTAssertNotNil(main.path(forResource: lang, ofType: "lproj"), "missing \(lang).lproj")
        }
        let en = try XCTUnwrap(Bundle(path: try XCTUnwrap(main.path(forResource: "en", ofType: "lproj"))))
        let fr = try XCTUnwrap(Bundle(path: try XCTUnwrap(main.path(forResource: "fr", ofType: "lproj"))))
        XCTAssertEqual(en.localizedString(forKey: "دفتر جديد", value: nil, table: nil), "New notebook")
        XCTAssertEqual(fr.localizedString(forKey: "دفتر جديد", value: nil, table: nil), "Nouveau carnet")
    }
}

/// Top-left based pixel of a Core Image picture rendered in sRGB.
private func pixel(_ image: CIImage, x: Int, y: Int, height: Int) -> (r: Int, g: Int, b: Int) {
    var px = [UInt8](repeating: 0, count: 4)
    CIContext().render(image, toBitmap: &px, rowBytes: 4, bounds: CGRect(x: x, y: height - 1 - y, width: 1, height: 1),
                       format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
    return (Int(px[0]), Int(px[1]), Int(px[2]))
}

private func pixel(_ cg: CGImage, x: Int, y: Int) -> (r: Int, g: Int, b: Int) {
    var px = [UInt8](repeating: 0, count: 4)
    let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.draw(cg, in: CGRect(x: -CGFloat(x), y: -CGFloat(cg.height - 1 - y), width: CGFloat(cg.width), height: CGFloat(cg.height)))
    return (Int(px[0]), Int(px[1]), Int(px[2]))
}

final class LiveStudioTests: XCTestCase {
    private let full = CGRect(x: 0, y: 0, width: 1920, height: 1080)
    private let red = CIImage(color: CIColor(red: 1, green: 0, blue: 0)).cropped(to: CGRect(x: 0, y: 0, width: 1312, height: 1080))
    private let green = CIImage(color: CIColor(red: 0, green: 1, blue: 0)).cropped(to: CGRect(x: 0, y: 0, width: 1280, height: 720))

    func testBroadcastFrameIsSixteenByNineAtTheTop() {
        // iPad 11" landscape, with room kept for the tool strip.
        let f = StudioGeometry.frame(in: CGSize(width: 1180, height: 744))
        XCTAssertEqual(f, CGRect(x: 0, y: 0, width: 1180, height: 663))
        // Portrait: the width still decides.
        let p = StudioGeometry.frame(in: CGSize(width: 820, height: 1000))
        XCTAssertEqual(p.width, 820)
        XCTAssertEqual(p.height, 461)
        // A short, very wide area: the height decides and the frame is centred.
        let w = StudioGeometry.frame(in: CGSize(width: 2000, height: 450))
        XCTAssertEqual(w.size, CGSize(width: 800, height: 450))
        XCTAssertEqual(w.minX, 600)
        XCTAssertEqual(StudioGeometry.frame(in: .zero), .zero)
    }

    func testCameraPaneIsReelShapedAndTheBoardTakesTheRest() {
        let left = StudioGeometry.frames(.cameraLeft, in: full)
        XCTAssertEqual(left.camera, CGRect(x: 0, y: 0, width: 608, height: 1080))
        XCTAssertEqual(left.board, CGRect(x: 608, y: 0, width: 1312, height: 1080))
        XCTAssertFalse(left.circle)
        // The broadcast page format is exactly that board area.
        XCTAssertEqual(left.board.size, PageFormat.broadcast.size)
        XCTAssertEqual(StudioGeometry.boardPageSize, PageFormat.broadcast.size)

        let right = StudioGeometry.frames(.cameraRight, in: full)
        XCTAssertEqual(right.board, CGRect(x: 0, y: 0, width: 1312, height: 1080))
        XCTAssertEqual(right.camera, CGRect(x: 1312, y: 0, width: 608, height: 1080))
    }

    func testBoardOnlyAndCircleLayoutsKeepTheBoardFullFrame() throws {
        let only = StudioGeometry.frames(.boardOnly, in: full)
        XCTAssertEqual(only.board, full)
        XCTAssertNil(only.camera)

        let circle = StudioGeometry.frames(.cameraCircle, in: full)
        XCTAssertEqual(circle.board, full)
        XCTAssertTrue(circle.circle)
        let c = try XCTUnwrap(circle.camera)
        XCTAssertEqual(c.width, c.height)
        XCTAssertTrue(full.contains(c))
        XCTAssertLessThan(c.midX, full.midX)
        XCTAssertGreaterThan(c.midY, full.midY)
    }

    func testFramesFollowAnOffsetFrame() {
        let f = StudioGeometry.frames(.cameraLeft, in: CGRect(x: 100, y: 0, width: 1600, height: 900))
        XCTAssertEqual(f.camera, CGRect(x: 100, y: 0, width: 506, height: 900))
        XCTAssertEqual(f.board, CGRect(x: 606, y: 0, width: 1094, height: 900))
    }

    func testFillCoversTheTargetAndKeepsTheCentre() {
        let target = CGRect(x: 0, y: 0, width: 608, height: 1080)
        let r = StudioGeometry.fill(CGSize(width: 1920, height: 1080), into: target)
        XCTAssertEqual(r.height, 1080, accuracy: 0.01)
        XCTAssertEqual(r.width, 1920, accuracy: 0.01)
        XCTAssertEqual(r.midX, target.midX, accuracy: 0.01)
        // A portrait source in a landscape hole is scaled by its width.
        let s = StudioGeometry.fill(CGSize(width: 100, height: 400), into: CGRect(x: 0, y: 0, width: 200, height: 100))
        XCTAssertEqual(s.width, 200, accuracy: 0.01)
        XCTAssertEqual(s.midY, 50, accuracy: 0.01)
    }

    func testComposerPutsTheCameraOnTheChosenSide() {
        let left = StudioComposer.compose(board: red, camera: green, layout: .cameraLeft, size: full.size)
        XCTAssertEqual(left.extent, full)
        var p = pixel(left, x: 300, y: 540, height: 1080)
        XCTAssertTrue(p.g > 200 && p.r < 60, "camera on the left: \(p)")
        p = pixel(left, x: 1200, y: 540, height: 1080)
        XCTAssertTrue(p.r > 200 && p.g < 60, "board on the right: \(p)")
        p = pixel(left, x: 607, y: 10, height: 1080)
        XCTAssertTrue(p.g > 200, "last camera column: \(p)")
        p = pixel(left, x: 609, y: 10, height: 1080)
        XCTAssertTrue(p.r > 200, "first board column: \(p)")

        let right = StudioComposer.compose(board: red, camera: green, layout: .cameraRight, size: full.size)
        p = pixel(right, x: 300, y: 540, height: 1080)
        XCTAssertTrue(p.r > 200 && p.g < 60, "board on the left: \(p)")
        p = pixel(right, x: 1700, y: 540, height: 1080)
        XCTAssertTrue(p.g > 200 && p.r < 60, "camera on the right: \(p)")

        let only = StudioComposer.compose(board: red, camera: green, layout: .boardOnly, size: full.size)
        p = pixel(only, x: 300, y: 540, height: 1080)
        XCTAssertTrue(p.r > 200 && p.g < 60, "no camera at all: \(p)")
    }

    func testComposerCircleIsRoundWithAWhiteRing() throws {
        let image = StudioComposer.compose(board: red, camera: green, layout: .cameraCircle, size: full.size)
        let c = try XCTUnwrap(StudioGeometry.frames(.cameraCircle, in: full).camera)
        var p = pixel(image, x: Int(c.midX), y: Int(c.midY), height: 1080)
        XCTAssertTrue(p.g > 200 && p.r < 60, "camera in the middle of the circle: \(p)")
        // The corner of the circle's square is outside the circle and its ring: board.
        p = pixel(image, x: Int(c.minX) + 4, y: Int(c.minY) + 4, height: 1080)
        XCTAssertTrue(p.r > 200 && p.g < 60, "board outside the circle: \(p)")
        // Just outside the picture, on the ring: white.
        p = pixel(image, x: Int(c.maxX) + 4, y: Int(c.midY), height: 1080)
        XCTAssertTrue(p.r > 200 && p.g > 200 && p.b > 200, "white ring: \(p)")
    }

    func testComposerShowsAPlainPaneWhenTheCameraHasNoPicture() {
        let image = StudioComposer.compose(board: red, camera: nil, layout: .cameraLeft, size: full.size)
        let p = pixel(image, x: 300, y: 540, height: 1080)
        XCTAssertTrue(p.r < 80 && p.g < 80 && p.b > p.r, "dark pane: \(p)")
    }

    func testCameraIsCentreCroppedIntoTheReelPane() throws {
        // The stand-in camera picture has marks near both edges and a figure in the middle.
        let buffer = try XCTUnwrap(CameraFeed.demoBuffer)
        let image = StudioComposer.compose(board: red, camera: CIImage(cvPixelBuffer: buffer), layout: .cameraLeft, size: full.size)
        var p = pixel(image, x: 4, y: 100, height: 1080)
        XCTAssertTrue(p.b > p.r, "the edge mark is cropped away: \(p)")
        p = pixel(image, x: 304, y: 555, height: 1080)
        XCTAssertTrue(p.r > 180 && p.g > 140, "the figure stays in the middle: \(p)")
    }

    func testNameTagIsDrawnOnlyForAName() throws {
        XCTAssertNil(StudioComposer.nameTagImage("   ", paneWidth: 608))
        let tag = try XCTUnwrap(StudioComposer.nameTagImage("الدكتور حيقون أسامة", paneWidth: 608))
        let m = StudioNameTag.metrics(paneWidth: 608)
        XCTAssertEqual(tag.extent.size, CGSize(width: m.width, height: m.height))
        XCTAssertLessThan(m.width, 608)
        let image = StudioComposer.compose(board: red, camera: green, layout: .cameraLeft, size: full.size, nameTag: tag)
        // Navy tag over the green camera, near the bottom of the pane.
        let p = pixel(image, x: Int(m.margin) + 6, y: 1080 - Int(m.margin) - Int(m.height) / 2, height: 1080)
        XCTAssertTrue(p.g < 120, "tag covers the camera: \(p)")
    }

    func testPreferredCameraIsTheUSBCamera() {
        let usb = CameraOption(id: "usb", name: "Logitech", external: true, front: false)
        let usb2 = CameraOption(id: "usb2", name: "Sony", external: true, front: false)
        let front = CameraOption(id: "front", name: "Front", external: false, front: true)
        let back = CameraOption(id: "back", name: "Back", external: false, front: false)
        XCTAssertEqual(CameraFeed.preferred([usb, front, back], current: nil, saved: nil), usb)
        XCTAssertEqual(CameraFeed.preferred([front, back], current: nil, saved: "usb"), front)
        XCTAssertEqual(CameraFeed.preferred([back], current: nil, saved: nil), back)
        XCTAssertEqual(CameraFeed.preferred([usb, usb2, front], current: nil, saved: "usb2"), usb2)
        XCTAssertEqual(CameraFeed.preferred([usb, front], current: "front", saved: nil), front)
        // A remembered iPad camera does not win over a USB camera that is plugged in.
        XCTAssertEqual(CameraFeed.preferred([usb, front], current: nil, saved: "front"), usb)
        XCTAssertNil(CameraFeed.preferred([], current: "usb", saved: "usb"))
    }

    @MainActor
    func testRecordingNamesAndClock() {
        var c = DateComponents()
        c.year = 2026; c.month = 12; c.day = 18; c.hour = 14; c.minute = 5
        let date = Calendar.current.date(from: c)!
        let base = LiveStudio.baseFileName(for: date)
        XCTAssertEqual(base, "NOVA-2026-12-18-1405")
        XCTAssertEqual(LiveStudio.fileName(base: base, part: 1), "NOVA-2026-12-18-1405.mp4")
        XCTAssertEqual(LiveStudio.fileName(base: base, part: 3), "NOVA-2026-12-18-1405-3.mp4")
        XCTAssertEqual(LiveStudio.timeText(0), "00:00")
        XCTAssertEqual(LiveStudio.timeText(754), "12:34")
        XCTAssertEqual(LiveStudio.timeText(3725), "1:02:05")
    }

    func testRecorderWritesAPlayableMP4OfTheBroadcastFrame() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let recorder = StudioRecorder()
        try recorder.start(url: url, withAudio: false)
        XCTAssertFalse(recorder.hasAudio)
        let board = try XCTUnwrap(PixelBuffers.solid(width: 1312, height: 1080, color: .red))
        // The simulator encodes slowly, so the test stays short: one second of video.
        for i in 0..<30 {
            recorder.append(board: board, camera: CameraFeed.demoBuffer, layout: .cameraLeft, nameTag: nil,
                            at: CMTime(value: CMTimeValue(i), timescale: 30))
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        let ok = await withCheckedContinuation { c in recorder.finish { c.resume(returning: $0) } }
        XCTAssertTrue(ok)
        XCTAssertGreaterThan(recorder.writtenFrames, 10)

        let asset = AVURLAsset(url: url)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        XCTAssertEqual(tracks.count, 1)
        let size = try await tracks[0].load(.naturalSize)
        XCTAssertEqual(size, CGSize(width: 1920, height: 1080))
        let duration = try await asset.load(.duration)
        XCTAssertGreaterThan(duration.seconds, 0.4)
        XCTAssertLessThan(duration.seconds, 1.5)

        let generator = AVAssetImageGenerator(asset: asset)
        let frame = try await generator.image(at: CMTime(seconds: duration.seconds / 2, preferredTimescale: 600)).image
        XCTAssertEqual(frame.width, 1920)
        var p = pixel(frame, x: 1200, y: 540)
        XCTAssertTrue(p.r > 170 && p.g < 90, "board in the recording: \(p)")
        p = pixel(frame, x: 4, y: 100)
        XCTAssertTrue(p.b > p.r, "cropped camera in the recording: \(p)")
    }

    func testRecorderReportsFailureWhenNothingWasRecorded() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let recorder = StudioRecorder()
        try recorder.start(url: url, withAudio: false)
        let ok = await withCheckedContinuation { c in recorder.finish { c.resume(returning: $0) } }
        XCTAssertFalse(ok)
    }

    func testRecorderCutsThePauseOutOfTheFile() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let recorder = StudioRecorder()
        try recorder.start(url: url, withAudio: false)
        let board = try XCTUnwrap(PixelBuffers.solid(width: 1312, height: 1080, color: .blue))
        func feed(_ range: Range<Int>) async throws {
            for i in range {
                recorder.append(board: board, camera: nil, layout: .boardOnly, nameTag: nil, at: CMTime(value: CMTimeValue(i), timescale: 30))
                try await Task.sleep(nanoseconds: 30_000_000)
            }
        }
        try await feed(0..<15)
        // Away from the app for ten seconds of clock time.
        recorder.pause(at: CMTime(value: 15, timescale: 30))
        recorder.resume(at: CMTime(value: 315, timescale: 30))
        try await feed(315..<330)
        let ok = await withCheckedContinuation { c in recorder.finish { c.resume(returning: $0) } }
        XCTAssertTrue(ok)
        let duration = try await AVURLAsset(url: url).load(.duration)
        XCTAssertLessThan(duration.seconds, 2.5, "the ten-second gap is not in the file")
        XCTAssertGreaterThan(duration.seconds, 0.6)
    }
}
