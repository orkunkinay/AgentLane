// Finite synthetic windows only. System consent is checked without prompting.
import AppKit
import Foundation
import ImageIO

enum TrialError: Error { case invalid, surface(String), color(String), missingRoles }
let helper = URL(fileURLWithPath: CommandLine.arguments[1])
func invoke(_ args: [String], executable: URL = helper) throws -> (Int32, Data) {
  let process = Process()
  let pipe = Pipe()
  process.executableURL = executable
  process.arguments = args
  process.standardOutput = pipe
  process.standardError = executable == helper ? FileHandle.nullDevice : FileHandle.standardError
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
  // Paint a two-region marker so covered-window verification identifies the actual target.
  let marker = NSView(frame: NSRect(x: 0, y: 0, width: 160, height: 190))
  marker.wantsLayer = true
  marker.layer?.backgroundColor = NSColor(srgbRed: 0, green: 1, blue: 0, alpha: 1).cgColor
  panel.contentView?.addSubview(marker)
  panel.displayIfNeeded()
  return panel
}
func settle() { RunLoop.current.run(until: Date().addingTimeInterval(0.35)) }
let app = NSApplication.shared
guard app.setActivationPolicy(.accessory) else { exit(2) }
app.finishLaunching()
let pid = ProcessInfo.processInfo.processIdentifier
var info = proc_bsdinfo()
let size = Int32(MemoryLayout<proc_bsdinfo>.size)
guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { exit(2) }
let launch = "\(info.pbi_start_tvsec)-\(info.pbi_start_tvusec)"
let panel = surface(NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
let checkbox = NSButton(checkboxWithTitle: "Synthetic checkbox", target: nil, action: nil)
checkbox.frame = NSRect(x:12,y:8,width:130,height:20)
panel.contentView?.addSubview(checkbox)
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
      let right = bitmap.colorAt(x: bitmap.pixelsWide * 3 / 4, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.sRGB),
      let left = bitmap.colorAt(x: bitmap.pixelsWide / 4, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.sRGB)
    else { throw TrialError.invalid }
    guard right.redComponent - max(right.greenComponent, right.blueComponent) > 0.35,
          left.greenComponent - max(left.redComponent, left.blueComponent) > 0.35
    else { throw TrialError.color("\(phase) left \(left) right \(right)") }
    row["correctSurfaceColor"] = true
  } else if permissions["screenRecording"] as? Bool == true
    && (phase == "visible" || phase == "covered")
  {
    throw TrialError.surface(phase)
  }
  if phase == "visible" {
    let (axStatus, roles) = try invoke(["roles"] + target)
    row["accessibilityRolesReturned"] =
      axStatus == 0
      && ((try? JSONDecoder().decode([String].self, from: roles))?.contains("AXWindow") == true)
    if permissions["accessibility"] as? Bool == true && row["accessibilityRolesReturned"] as? Bool != true {
      throw TrialError.missingRoles
    }
    if CommandLine.arguments.count == 3 {
      let (status, _) = try invoke(["verify"] + target, executable: URL(fileURLWithPath: CommandLine.arguments[2]))
      guard status == 0 else { throw TrialError.surface("MCP integration") }
      row["mcpAuthorizationChecksPassed"] = true
    }
  }
  outcomes.append(row)
}
try measure("never ordered")
panel.orderBack(nil)
settle()
try measure("visible")
let cover = surface(NSColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
cover.setFrame(panel.frame, display: true)
cover.order(.above, relativeTo: panel.windowNumber)
settle()
try measure("covered")
if permissions["accessibility"] as? Bool == true {
  let (ambiguous, _) = try invoke(["roles"] + target)
  guard ambiguous != 0 else { throw TrialError.surface("ambiguous AX mapping") }
  cover.setFrameOrigin(NSPoint(x:panel.frame.minX + 70, y:panel.frame.minY + 50))
  settle()
  let (distinct, data) = try invoke(["roles"] + target)
  guard distinct == 0, try JSONDecoder().decode([String].self, from:data).contains("AXCheckBox")
  else { throw TrialError.missingRoles }
  let (other, otherData) = try invoke(["roles",String(pid),launch,String(cover.windowNumber)])
  guard other == 0, !(try JSONDecoder().decode([String].self, from:otherData)).contains("AXCheckBox")
  else { throw TrialError.surface("other window mapping") }
  outcomes.append(["phase":"two-window identity","distinctRoleVerified":true, "equalBoundsRefused":true, "distinctBoundsResolved":true])
}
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
