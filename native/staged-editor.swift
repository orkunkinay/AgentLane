// An application-local text view for an explicitly staged document. It never orders a window.
import AppKit
import Foundation

struct Request: Decodable {
  let body: String
  let offset: Int
  let length: Int
  let top: Int
  let action: String
  let x: Int?
  let y: Int?
  let insert: String?
}
enum EditorError: Error { case input, layout }
func runEditor() throws {
  var bytes = Data()
  while bytes.count <= 524288 {
    guard let part = try FileHandle.standardInput.read(upToCount: min(65536, 524289 - bytes.count)),
      !part.isEmpty
    else { break }
    bytes.append(part)
  }
  guard bytes.count <= 524288 else { throw EditorError.input }
  let request = try JSONDecoder().decode(Request.self, from: bytes)
  let count = request.body.utf16.count
  guard request.body.utf8.count <= 65536, (0...count).contains(request.offset),
    (0...count - request.offset).contains(request.length), (0...1_000_000).contains(request.top)
  else { throw EditorError.input }
  let app = NSApplication.shared
  guard app.activationPolicy() == .prohibited || app.setActivationPolicy(.prohibited) else {
    throw EditorError.layout
  }
  let width: CGFloat = 1000
  let height: CGFloat = 760
  let text = NSTextView(frame: NSRect(x: 0, y: 0, width: width, height: height))
  text.isRichText = false
  text.font = NSFont.monospacedSystemFont(ofSize: 16, weight: .regular)
  text.textColor = .black
  text.backgroundColor = .white
  text.textContainerInset = NSSize(width: 12, height: 12)
  text.string = request.body
  guard let manager = text.layoutManager, let container = text.textContainer else {
    throw EditorError.layout
  }
  container.containerSize = NSSize(width: width - 24, height: CGFloat.greatestFiniteMagnitude)
  manager.ensureLayout(for: container)
  let documentHeight = max(height, ceil(manager.usedRect(for: container).maxY) + 24)
  text.setFrameSize(NSSize(width: width, height: documentHeight))
  let top = min(CGFloat(request.top), documentHeight - height)
  let selection = NSRange(location: request.offset, length: request.length)
  text.setSelectedRange(selection)
  var response: [String: Any] = [:]
  if request.action == "hit", let x = request.x, let y = request.y, (0..<1000).contains(x),
    (0..<760).contains(y)
  {
    let point = NSPoint(x: CGFloat(x), y: CGFloat(y) + top)
    let insertion = text.characterIndexForInsertion(at: point)
    guard (0...count).contains(insertion) else { throw EditorError.layout }
    response = ["offset": insertion, "top": Int(top)]
  } else if request.action == "insert", let value = request.insert, value.utf8.count <= 65536 {
    text.insertText(value, replacementRange: selection)
    guard text.string.utf8.count <= 65536 else { throw EditorError.input }
    response = ["body": text.string, "offset": text.selectedRange().location]
  } else if request.action == "observe" {
    let rect = NSRect(x: 0, y: top, width: width, height: height)
    guard
      let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(width), pixelsHigh: Int(height), bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap)
    else { throw EditorError.layout }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context.cgContext, flipped: true)
    let transform = NSAffineTransform()
    transform.translateX(by: 0, yBy: height + top)
    transform.scaleX(by: 1, yBy: -1)
    transform.concat()
    NSColor.white.setFill()
    rect.fill()
    // Draw the same TextKit layout used by hit testing; no WindowServer capture.
    let origin = text.textContainerOrigin
    let glyphs = manager.glyphRange(
      forBoundingRect: rect.offsetBy(dx: -origin.x, dy: -origin.y), in: container)
    if selection.length > 0 {
      let selected = manager.glyphRange(forCharacterRange: selection, actualCharacterRange: nil)
      manager.enumerateEnclosingRects(
        forGlyphRange: selected, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
        in: container
      ) { bounds, _ in
        NSColor(calibratedRed: 0.75, green: 0.86, blue: 1, alpha: 1).setFill()
        bounds.offsetBy(dx: origin.x, dy: origin.y).fill()
      }
    }
    manager.drawGlyphs(forGlyphRange: glyphs, at: origin)
    if selection.length == 0 {
      var caret = NSRect(
        x: origin.x + container.lineFragmentPadding, y: origin.y, width: 1.5, height: 19)
      if manager.numberOfGlyphs > 0 {
        if selection.location == count && !manager.extraLineFragmentUsedRect.isEmpty {
          let extra = manager.extraLineFragmentRect
          caret.origin = NSPoint(
            x: origin.x + extra.minX + container.lineFragmentPadding, y: origin.y + extra.minY)
        } else {
          let glyph = manager.glyphIndexForCharacter(at: min(selection.location, count - 1))
          let box = manager.boundingRect(
            forGlyphRange: NSRange(location: glyph, length: 1), in: container)
          caret.origin = NSPoint(
            x: origin.x + (selection.location == count ? box.maxX : box.minX),
            y: origin.y + box.minY)
          caret.size.height = max(1, box.height)
        }
      }
      NSColor.systemBlue.setFill()
      caret.fill()
    }
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]), png.count <= 2_097_152
    else { throw EditorError.layout }
    response = ["data": png.base64EncodedString(), "top": Int(top), "height": Int(documentHeight)]
  } else {
    throw EditorError.input
  }
  try FileHandle.standardOutput.write(contentsOf: JSONSerialization.data(withJSONObject: response))
}
do { try runEditor() } catch { exit(1) }
