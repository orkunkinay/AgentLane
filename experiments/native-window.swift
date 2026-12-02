// A synthetic, never-ordered window. Do not activate the app or observe human window contents.
import AppKit
import Foundation

func witness(_ pid: Int32) -> String? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
          info.pbi_uid == getuid() else {return nil}
    return "\(info.pbi_start_tvsec)-\(info.pbi_start_tvusec)"
}

let app = NSApplication.shared
guard app.activationPolicy() == .prohibited || app.setActivationPolicy(.prohibited) else { exit(2) }
let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
let cursor = NSEvent.mouseLocation
let clipboard = NSPasteboard.general.changeCount
let win = NSWindow(contentRect:NSRect(x:0,y:0,width:320,height:240),styleMask:[.borderless],backing:.buffered,defer:false)
let id=win.windowNumber
guard id>0 else {print("No WindowServer ID assigned to hidden window");exit(3)}
guard let launch=witness(ProcessInfo.processInfo.processIdentifier) else {print("No launch date assigned");exit(3)}
let helper=Process()
helper.executableURL=URL(fileURLWithPath:CommandLine.arguments[1])
helper.arguments=["observe",String(ProcessInfo.processInfo.processIdentifier),launch,String(id)]
let pipe=Pipe()
helper.standardOutput=pipe
try helper.run()
helper.waitUntilExit()
guard helper.terminationStatus==0,
    let row=try JSONSerialization.jsonObject(with:pipe.fileHandleForReading.readDataToEndOfFile()) as? [String:Any],
    row["width"] as? Int == 320, row["height"] as? Int == 240, row["onScreen"] as? Bool == false else {exit(4)}
guard front==NSWorkspace.shared.frontmostApplication?.processIdentifier,cursor==NSEvent.mouseLocation,clipboard==NSPasteboard.general.changeCount else {exit(5)}
print("Observed the hidden synthetic window. Frontmost PID, cursor position and clipboard change count matched at endpoints.")
