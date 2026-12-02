// Render the owned document into a private bitmap without creating an application window.
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum RenderError: Error { case invalidInput, allocation, encoding }
func render() throws {
    let data = try FileHandle.standardInput.read(upToCount: 65537) ?? Data()
    // A pipe read can be short. Bound the entire stream before allocating the layout.
    var input = data
    while input.count < 65537 {
        guard let more = try FileHandle.standardInput.read(upToCount: 65537-input.count), !more.isEmpty else {break}
        input.append(more)
    }
    guard input.count <= 65536, let text = String(data:input, encoding:.utf8) else {throw RenderError.invalidInput}
    let width = 1000, height = 760
    guard let canvas = CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:width*4,
        space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else {throw RenderError.allocation}
    canvas.setFillColor(CGColor(gray:1,alpha:1))
    canvas.fill(CGRect(x:0,y:0,width:width,height:height))
    let attrs: [NSAttributedString.Key:Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Menlo" as CFString, 16, nil),
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray:0.1,alpha:1)
    ]
    let layout = CTFramesetterCreateWithAttributedString(NSAttributedString(string:text,attributes:attrs))
    let frame = CTFramesetterCreateFrame(layout,CFRange(location:0,length:0),
        CGPath(rect:CGRect(x:24,y:24,width:width-48,height:height-48),transform:nil),nil)
    CTFrameDraw(frame,canvas)
    guard let image=canvas.makeImage() else {throw RenderError.allocation}
    let output=NSMutableData()
    guard let dest=CGImageDestinationCreateWithData(output,UTType.png.identifier as CFString,1,nil) else {throw RenderError.encoding}
    CGImageDestinationAddImage(dest,image,nil)
    guard CGImageDestinationFinalize(dest) else {throw RenderError.encoding}
    try FileHandle.standardOutput.write(contentsOf:output as Data)
}
do {try render()} catch {exit(1)}
