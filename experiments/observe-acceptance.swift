// Finite read-only acceptance observer: no titles, PID output, coordinates or key logging.
import AppKit
import Foundation
let duration = min(180.0, max(1.0, Double(CommandLine.arguments.dropFirst().first ?? "60") ?? 60))
let started = Date()
var app = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
var point = NSEvent.mouseLocation
func frontWindow(_ pid: pid_t) -> Int {
    let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
    return rows.first { ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid) && ($0[kCGWindowLayer as String] as? Int) == 0 }?[kCGWindowNumber as String] as? Int ?? -1
}
var window = frontWindow(app)
var apps = 0, windows = 0, pointers = 0, spaces = 0
var pasteboardRevision = NSPasteboard.general.changeCount
var clipboardChanges = 0
func checkPasteboard() {
    let current = NSPasteboard.general.changeCount
    if current != pasteboardRevision { clipboardChanges += 1; pasteboardRevision = current }
}
func finish() {
    checkPasteboard()
    let result: [String:Any] = ["durationMs": Date().timeIntervalSince(started)*1000, "foregroundAppChanges":apps,"foregroundWindowChanges":windows,"pointerChanges":pointers,"clipboardRevisionChanges":clipboardChanges,"spaceNotifications":spaces,"keyboardRecording":false,"physicalHuman":"not attested","sampleIntervalMs":10]
    let data = try! JSONSerialization.data(withJSONObject:result,options:[.sortedKeys]); print(String(data:data,encoding:.utf8)!); fflush(stdout); exit(0)
}
let token=NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.activeSpaceDidChangeNotification,object:nil,queue:.main){ _ in spaces += 1 }
let timer=Timer.scheduledTimer(withTimeInterval:0.01,repeats:true){ _ in
    checkPasteboard()
    let next=NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    let nextWindow=frontWindow(next), nextPoint=NSEvent.mouseLocation
    if next != app { apps += 1 }; if nextWindow != window { windows += 1 }; if nextPoint != point { pointers += 1 }
    app=next; window=nextWindow; point=nextPoint
    if Date().timeIntervalSince(started) >= duration { finish() }
}
signal(SIGTERM,SIG_IGN)
let stop=DispatchSource.makeSignalSource(signal:SIGTERM,queue:.main); stop.setEventHandler { finish() }; stop.resume()
print("{\"ready\":true}"); fflush(stdout)
RunLoop.main.run()
