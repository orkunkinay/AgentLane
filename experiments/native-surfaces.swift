// Finite synthetic windows only. System consent is checked without prompting.
import AppKit
import Foundation
import ImageIO

enum TrialError: Error { case invalid }
let helper = URL(fileURLWithPath: CommandLine.arguments[1])
func invoke(_ args: [String]) throws -> (Int32, Data) {
  let process = Process()
  let pipe = Pipe()
  process.executableURL = helper
  process.arguments = args
  process.standardOutput = pipe
  process.standardError = FileHandle.nullDevice
  var received = Data()
  // Drain before waiting so a successful capture cannot block on the pipe.
  let group = DispatchGroup()
  final class Output: @unchecked Sendable { var bytes = Data() }
  let output = Output()
  try process.run()
  group.enter()
  DispatchQueue.global().async {
    output.bytes = pipe.fileHandleForReading.readDataToEndOfFile()
    group.leave()
  }
  let deadline = Date().addingTimeInterval(8)
  while process.isRunning && Date() < deadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.01))
  }
  if process.isRunning {
    process.terminate()
    throw TrialError.invalid
  }
  group.wait()
  received = output.bytes
  return (process.terminationStatus, received)
}
func field(_ args: [String]) throws -> [String: Any] {
  let (status, data) = try invoke(args)
  guard status == 0, let row = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
    throw TrialError.invalid
  }
  return row
}
func surface(_ color: NSColor) -> NSPanel {
  let panel = NSPanel(
    contentRect: NSRect(x: 160, y: 180, width: 320, height: 190),
    styleMask: [.titled, .miniaturizable, .nonactivatingPanel], backing: .buffered, defer: false)
  panel.title = "AgentLane synthetic surface"
  panel.isReleasedWhenClosed = false
  panel.hidesOnDeactivate = false
  panel.backgroundColor = color
  return panel
}
func settle() { RunLoop.current.run(until: Date().addingTimeInterval(0.35)) }
let app = NSApplication.shared
guard app.activationPolicy() == .prohibited || app.setActivationPolicy(.prohibited) else { exit(2) }
let pid = ProcessInfo.processInfo.processIdentifier
var info = proc_bsdinfo()
let size = Int32(MemoryLayout<proc_bsdinfo>.size)
guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { exit(2) }
let launch = "\(info.pbi_start_tvsec)-\(info.pbi_start_tvusec)"
let panel = surface(.red)
let target = [String(pid), launch, String(panel.windowNumber)]
let permissions = try field(["permissions"])
var outcomes = [[String: Any]]()
func measure(_ phase: String) throws {
  let meta = try field(["observe"] + target)
  let visible = meta["onScreen"] as? Bool == true
  var row: [String: Any] = [
    "phase": phase, "onScreen": visible, "miniaturized": panel.isMiniaturized,
  ]
  let (status, bytes) = try invoke(["capture"] + target)
  row["captured"] = status == 0
  if status == 0 {
    guard let bitmap = NSBitmapImageRep(data: bytes),
      let color = bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 2)?
        .usingColorSpace(.deviceRGB)
    else { throw TrialError.invalid }
    let matches =
      color.redComponent > 0.8 && color.greenComponent < 0.2 && color.blueComponent < 0.2
    guard matches else { throw TrialError.invalid }
    row["correctSurfaceColor"] = matches
  } else if permissions["screenRecording"] as? Bool == true
    && (phase == "visible" || phase == "covered")
  {
    throw TrialError.invalid
  }
  if phase == "visible" {
    let (axStatus, roles) = try invoke(["roles"] + target)
    row["accessibilityRolesReturned"] =
      axStatus == 0
      && ((try? JSONDecoder().decode([String].self, from: roles))?.contains("AXWindow") == true)
  }
  outcomes.append(row)
}
try measure("never ordered")
panel.orderBack(nil)
settle()
try measure("visible")
let cover = surface(.blue)
cover.setFrame(panel.frame, display: true)
cover.order(.above, relativeTo: panel.windowNumber)
settle()
try measure("covered")
cover.orderOut(nil)
cover.close()
let old = panel.frame
let edge = NSScreen.screens.map { $0.frame.maxX }.max() ?? old.maxX
panel.setFrameOrigin(NSPoint(x: edge + 100, y: old.minY))
settle()
try measure("requested off-screen")
panel.setFrame(old, display: true)
panel.miniaturize(nil)
settle()
try measure("requested minimization")
panel.orderOut(nil)
panel.close()
let report: [String: Any] = ["permissions": permissions, "outcomes": outcomes]
print(
  String(
    data: try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]),
    encoding: .utf8)!)
