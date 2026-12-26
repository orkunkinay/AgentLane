// Bounded offscreen staged text. No application, view, window or desktop APIs.

import CoreGraphics
import CoreText
import Foundation
import ImageIO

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
let maximumHeight = 10_000_000

// CoreText includes the line terminator in its range. A hit past the last
// glyph belongs before that terminator, including both units of CRLF.
func insertionEnd(_ source: NSString, _ range: CFRange) -> Int {
  let end = min(source.length, range.location + range.length)
  guard end > range.location else { return end }
  switch source.character(at: end - 1) {
  case 0x0A:
    if end - range.location >= 2 && source.character(at: end - 2) == 0x0D { return end - 2 }
    return end - 1
  case 0x0D, 0x85, 0x2028, 0x2029:
    return end - 1
  default:
    return end
  }
}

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
  let source = request.body as NSString
  let count = source.length
  guard request.body.utf8.count <= 65536, (0...count).contains(request.offset),
    (0...count - request.offset).contains(request.length), (0...maximumHeight).contains(request.top)
  else { throw EditorError.input }
  if request.action == "insert", let value = request.insert, value.utf8.count <= 65536 {
    let body = source.replacingCharacters(
      in: NSRange(location: request.offset, length: request.length), with: value)
    guard body.utf8.count <= 65536 else { throw EditorError.input }
    try FileHandle.standardOutput.write(
      contentsOf: JSONSerialization.data(withJSONObject: [
        "body": body, "offset": request.offset + (value as NSString).length,
      ]))
    return
  }
  guard ["observe", "hit"].contains(request.action) else { throw EditorError.input }
  let width = 1000
  let height = 760
  let inset: CGFloat = 12
  let padding: CGFloat = 5
  let textWidth = CGFloat(width) - 2 * (inset + padding)
  let font = CTFontCreateWithName("Menlo-Regular" as CFString, 16, nil)
  let black = CGColor(gray: 0, alpha: 1)
  // A trailing empty line supplies a stable insertion position even for empty text.
  let layoutText = request.body + "\u{200B}"
  var attributes: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): font,
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): black,
  ]
  // A single ASCII alphanumeric word has no interior word breaks. Avoid
  // searching it again on every wrapped line. Keep CoreText's normal
  // word boundaries for all punctuation, whitespace and other scripts.
  if count > 0 && request.body.utf8.allSatisfy({
    (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
  }) {
    var mode = CTLineBreakMode.byCharWrapping
    attributes[NSAttributedString.Key(kCTParagraphStyleAttributeName as String)] =
      withUnsafePointer(to: &mode) { pointer in
        var setting = CTParagraphStyleSetting(
          spec: .lineBreakMode, valueSize: MemoryLayout<CTLineBreakMode>.size, value: pointer)
        return CTParagraphStyleCreate(&setting, 1)
      }
  }
  let attributed = NSAttributedString(string: layoutText, attributes: attributes)
  let setter = CTFramesetterCreateWithAttributedString(attributed)
  // Lay out the bounded document once. The bottom line's descent supplies
  // the used frame height, avoiding a second full layout for size estimation.
  let frameHeight = CGFloat(maximumHeight)
  let path = CGPath(rect: CGRect(x: 0, y: 0, width: textWidth, height: frameHeight), transform: nil)
  let frame = CTFramesetterCreateFrame(setter, CFRange(location: 0, length: 0), path, nil)
  let lines = CTFrameGetLines(frame) as! [CTLine]
  guard !lines.isEmpty, lines.count <= 65537 else { throw EditorError.layout }
  var origins = Array(repeating: CGPoint.zero, count: lines.count)
  CTFrameGetLineOrigins(frame, CFRange(location: 0, length: 0), &origins)
  var lastDescent: CGFloat = 0
  CTLineGetTypographicBounds(lines[lines.count - 1], nil, &lastDescent, nil)
  let usedHeight = ceil(frameHeight - origins[origins.count - 1].y + lastDescent)
  let layoutHeight = max(CGFloat(height) - 2 * inset, usedHeight + 1)
  let documentHeight = max(CGFloat(height), layoutHeight + 2 * inset)
  let top = min(CGFloat(request.top), documentHeight - CGFloat(height))
  let shift = layoutHeight - frameHeight
  for index in origins.indices { origins[index].y += shift }

  if request.action == "hit", let x = request.x, let y = request.y, (0..<width).contains(x),
    (0..<height).contains(y)
  {
    let point = CGPoint(
      x: CGFloat(x) - inset - padding, y: layoutHeight - (CGFloat(y) + top - inset))
    // Nearest baseline assigns the upper pixels of a glyph to the line
    // above. Use the same typographic extents as the painted selection.
    var index = 0
    var distance = CGFloat.greatestFiniteMagnitude
    for (i, line) in lines.enumerated() {
      var ascent: CGFloat = 0
      var descent: CGFloat = 0
      CTLineGetTypographicBounds(line, &ascent, &descent, nil)
      let delta = point.y - origins[i].y
      let gap = max(0, delta - ascent, -descent - delta)
      if gap < distance {
        index = i
        distance = gap
        if gap == 0 { break }
      }
    }
    let line = lines[index]
    let range = CTLineGetStringRange(line)
    let hit = CTLineGetStringIndexForPosition(line, CGPoint(x: point.x - origins[index].x, y: 0))
    let end = insertionEnd(source, range)
    let offset = min(end, max(range.location, hit == kCFNotFound ? end : hit))
    try FileHandle.standardOutput.write(
      contentsOf: JSONSerialization.data(withJSONObject: ["offset": offset, "top": Int(top)]))
    return
  }
  guard request.action == "observe",
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { throw EditorError.layout }
  context.setFillColor(CGColor(gray: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  context.translateBy(x: inset + padding, y: CGFloat(height) + top - inset - layoutHeight)
  context.textMatrix = .identity
  if request.length > 0 {
    context.setFillColor(CGColor(red: 0.75, green: 0.86, blue: 1, alpha: 1))
    for (index, line) in lines.enumerated() {
      let range = CTLineGetStringRange(line)
      let low = max(range.location, request.offset)
      let high = min(range.location + range.length, request.offset + request.length)
      if low >= high { continue }
      var ascent: CGFloat = 0
      var descent: CGFloat = 0
      var leading: CGFloat = 0
      CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
      let x1 = CTLineGetOffsetForStringIndex(line, low, nil)
      let x2 = CTLineGetOffsetForStringIndex(line, high, nil)
      context.fill(
        CGRect(
          x: origins[index].x + min(x1, x2), y: origins[index].y - descent,
          width: max(1, abs(x2 - x1)), height: ascent + descent))
    }
  }
  // Draw only the viewport's lines. The full bounded layout still supplies
  // exact selection/hit offsets without painting offscreen glyphs.
  for (index, line) in lines.enumerated() {
    let y = origins[index].y + CGFloat(height) + top - inset - layoutHeight
    if y < -64 || y > CGFloat(height) + 64 { continue }
    context.textPosition = origins[index]
    CTLineDraw(line, context)
  }
  if request.length == 0 {
    let index =
      lines.indices.last(where: { CTLineGetStringRange(lines[$0]).location <= request.offset }) ?? 0
    var ascent: CGFloat = 0
    var descent: CGFloat = 0
    var leading: CGFloat = 0
    CTLineGetTypographicBounds(lines[index], &ascent, &descent, &leading)
    let x = CTLineGetOffsetForStringIndex(lines[index], request.offset, nil)
    context.setFillColor(CGColor(red: 0, green: 0.48, blue: 1, alpha: 1))
    context.fill(
      CGRect(
        x: origins[index].x + x, y: origins[index].y - descent, width: 1.5, height: ascent + descent
      ))
  }
  guard let image = context.makeImage() else { throw EditorError.layout }
  let png = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(png, "public.png" as CFString, 1, nil)
  else { throw EditorError.layout }
  CGImageDestinationAddImage(destination, image, nil)
  guard CGImageDestinationFinalize(destination), png.length <= 2_097_152 else {
    throw EditorError.layout
  }
  try FileHandle.standardOutput.write(
    contentsOf: JSONSerialization.data(withJSONObject: [
      "data": (png as Data).base64EncodedString(), "top": Int(top),
      "height": Int(ceil(documentHeight)),
    ]))
}
do { try runEditor() } catch { exit(1) }
