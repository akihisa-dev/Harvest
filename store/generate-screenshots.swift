import AppKit

// Deterministic store illustrations. The gallery and results are fictional;
// the controls and their labels follow the current extension UI.
var width = 1280
var height = 800

func color(_ value: String) -> NSColor {
    let hex = UInt64(value.dropFirst(), radix: 16)!
    return NSColor(calibratedRed: CGFloat((hex >> 16) & 255) / 255,
                   green: CGFloat((hex >> 8) & 255) / 255,
                   blue: CGFloat(hex & 255) / 255, alpha: 1)
}

func box(_ x: CGFloat, _ y: CGFloat, _ shapeWidth: CGFloat, _ shapeHeight: CGFloat,
         _ fill: NSColor, radius: CGFloat = 0, stroke: NSColor? = nil) {
    let rectangle = NSRect(x: x, y: CGFloat(height) - y - shapeHeight, width: shapeWidth, height: shapeHeight)
    let path = NSBezierPath(roundedRect: rectangle, xRadius: radius, yRadius: radius)
    fill.setFill()
    path.fill()
    if let stroke {
        stroke.setStroke()
        path.lineWidth = 1
        path.stroke()
    }
}

func label(_ value: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat = 12,
           _ ink: NSColor = color("#202020"), bold: Bool = false) {
    let font = bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
    (value as NSString).draw(at: NSPoint(x: x, y: CGFloat(height) - y - size * 1.25),
                             withAttributes: [.font: font, .foregroundColor: ink])
}

func circle(_ x: CGFloat, _ y: CGFloat, _ diameter: CGFloat, _ fill: NSColor) {
    fill.setFill()
    NSBezierPath(ovalIn: NSRect(x: x, y: CGFloat(height) - y - diameter, width: diameter, height: diameter)).fill()
}

func polygon(_ points: [(CGFloat, CGFloat)], _ fill: NSColor) {
    let path = NSBezierPath()
    path.move(to: NSPoint(x: points[0].0, y: CGFloat(height) - points[0].1))
    for point in points.dropFirst() {
        path.line(to: NSPoint(x: point.0, y: CGFloat(height) - point.1))
    }
    path.close()
    fill.setFill()
    path.fill()
}

let palettes: [(String, String, String, String)] = [
    ("#e4e9df", "#a9b69a", "#748c73", "#b9c5a9"),
    ("#ede4dc", "#dfc5a9", "#bf8061", "#d9baa1"),
    ("#dfe8e9", "#abc2c6", "#6e949c", "#b4cdd0"),
    ("#ece4e0", "#c8aaa0", "#aa857b", "#d7bbb2"),
    ("#ebe9dc", "#c9c39d", "#a89f70", "#d7d1ad"),
    ("#e0e9e2", "#aac2b5", "#719a87", "#bdd2c5")
]

func landscape(_ x: CGFloat, _ y: CGFloat, _ shapeWidth: CGFloat, _ shapeHeight: CGFloat, _ index: Int) {
    let palette = palettes[index % palettes.count]
    box(x, y, shapeWidth, shapeHeight, color(palette.0), radius: 4)
    circle(x + shapeWidth * 0.49, y + shapeHeight * 0.1, min(shapeWidth, shapeHeight) * 0.42, color(palette.1))
    polygon([
        (x, y + shapeHeight),
        (x + shapeWidth * 0.4, y + shapeHeight * 0.38),
        (x + shapeWidth * 0.8, y + shapeHeight)
    ], color(palette.2))
    polygon([
        (x + shapeWidth * 0.44, y + shapeHeight),
        (x + shapeWidth * 0.7, y + shapeHeight * 0.59),
        (x + shapeWidth, y + shapeHeight)
    ], color(palette.3))
}

func captureScreenshots() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }

    width = 960
    height = 760
    for index in palettes.indices {
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                                      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                      isPlanar: false, colorSpaceName: .deviceRGB,
                                      bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        landscape(0, 0, CGFloat(width), CGFloat(height), index)
        NSGraphicsContext.current?.flushGraphics()
        NSGraphicsContext.restoreGraphicsState()
        let image = bitmap.representation(using: .png, properties: [:])!
        try image.write(to: directory.appendingPathComponent("landscape-0\(index + 1).png"))
    }

    // Render the installed build and its labels in Chrome. Do not redraw controls here.
    let chrome = Process()
    chrome.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    chrome.arguments = ["node", "store/capture-screenshots.mjs", directory.path]
    try chrome.run()
    chrome.waitUntilExit()
    guard chrome.terminationStatus == 0 else {
        throw NSError(domain: "Screenshot", code: Int(chrome.terminationStatus))
    }
    for name in ["screenshot-ja.png", "screenshot-global.png"] {
        let screenshot = try Data(contentsOf: directory.appendingPathComponent(name))
        try screenshot.write(to: URL(fileURLWithPath: "store/assets/" + name), options: .atomic)
    }
}

if !CommandLine.arguments.contains("--promo-only") {
    try captureScreenshots()
}

func renderPromo() throws {
    width = 440
    height = 280
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                  isPlanar: false, colorSpaceName: .deviceRGB,
                                  bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    box(0, 0, 440, 280, color("#f7f6f3"))
    box(0, 0, 10, 280, color("#202020"))
    label("HARVEST  /  CHROME EXTENSION", 28, 20, 10, color("#686868"), bold: true)
    label("欲しい画像だけを、", 28, 58, 24, color("#202020"), bold: true)
    label("収穫する。", 28, 91, 30, color("#202020"), bold: true)
    label("Webページの画像を集めて、選んで、", 29, 145, 13, color("#484848"))
    label("好きな形式で保存。", 29, 166, 13, color("#484848"))
    for i in 0..<4 {
        let x = CGFloat(29 + i * 64)
        box(x, 207, 56, 28, .white, radius: 5, stroke: color("#c8c8c8"))
        label(["PDF", "JPG", "PNG", "JXL"][i], x + 12, 214, 11, color("#202020"), bold: true)
    }
    // The geometric grain mark is shared with the rounded app icon below.
    let ink = color("#202020")
    polygon([(342, 45), (359, 68), (342, 91), (325, 68)], ink)
    polygon([(292, 78), (324, 82), (337, 105), (307, 101)], ink)
    polygon([(392, 78), (360, 82), (347, 105), (377, 101)], ink)
    polygon([(292, 111), (324, 115), (337, 138), (307, 134)], ink)
    polygon([(392, 111), (360, 115), (347, 138), (377, 134)], ink)
    polygon([(302, 144), (328, 148), (338, 165), (313, 161)], ink)
    polygon([(382, 144), (356, 148), (346, 165), (371, 161)], ink)
    box(338, 90, 8, 84, ink)
    let icon = NSImage(contentsOfFile: "assets/icons/icon-128.png")!
    icon.draw(in: NSRect(x: 368, y: CGFloat(height) - 230 - 42, width: 42, height: 42))
    NSGraphicsContext.current?.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    let data = bitmap.representation(using: .png, properties: [:])!
    try data.write(to: URL(fileURLWithPath: "store/assets/promo-small.png"))
}

if !CommandLine.arguments.contains("--screenshots-only") {
    try renderPromo()
}
