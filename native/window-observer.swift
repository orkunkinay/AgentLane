// Metadata is the default. Explicit one-shot captures use ScreenCaptureKit.
import AppKit
import Foundation
import ScreenCaptureKit
import UniformTypeIdentifiers
import ImageIO

func witness(_ pid: Int32) -> String? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
          info.pbi_uid == getuid() else {return nil}
    return "\(info.pbi_start_tvsec)-\(info.pbi_start_tvusec)"
}

struct Window: Codable {
    let pid: Int32
    let launch: String
    let id: UInt32
    let width: Double
    let height: Double
    let onScreen: Bool
}

func window(_ row: [String: Any], pid: Int32) -> Window? {
    guard row[kCGWindowOwnerPID as String] as? Int32 == pid,
          row[kCGWindowLayer as String] as? Int == 0,
          let id = row[kCGWindowNumber as String] as? UInt32,
          let launch = witness(pid),
          let bounds = row[kCGWindowBounds as String] as? [String: Double],
          let width = bounds["Width"], let height = bounds["Height"] else { return nil }
    return Window(pid: pid, launch: launch,
                  id: id, width: width, height: height, onScreen: row[kCGWindowIsOnscreen as String] as? Bool ?? false)
}

func emit<T: Encodable>(_ value: T) throws {
    let data = try JSONEncoder().encode(value)
    FileHandle.standardOutput.write(data)
}

func roles(_ selected: Window) throws -> [String] {
    enum AXFailure: Error {case permission, ambiguous}
    guard AXIsProcessTrusted() else {throw AXFailure.permission}
    let app = AXUIElementCreateApplication(selected.pid)
    AXUIElementSetMessagingTimeout(app,0.15)
    func uniqueWindow() throws -> AXUIElement {
        var windows: CFTypeRef?
        guard witness(selected.pid)==selected.launch,
              let rows=CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],0) as? [[String:Any]] else {throw AXFailure.ambiguous}
        let candidates = rows.filter { window($0, pid: selected.pid) != nil }
        guard let targetRow = candidates.first(where: { ($0[kCGWindowNumber as String] as? UInt32) == selected.id }),
              AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows) == .success,
              let targets = windows as? [AXUIElement], !targets.isEmpty, targets.count <= 128
        else { throw AXFailure.ambiguous }
        if candidates.count == 1 && targets.count == 1 { return targets[0] }
        // Both APIs use global screen coordinates. Require one match in each registry.
        func bounds(_ row: [String: Any]) -> CGRect? {
            guard let raw = row[kCGWindowBounds as String] as? [String: Double],
                  let x = raw["X"], let y = raw["Y"], let w = raw["Width"], let h = raw["Height"],
                  w > 0, h > 0 else { return nil }
            return CGRect(x:x, y:y, width:w, height:h)
        }
        guard let selectedBounds = bounds(targetRow),
              candidates.filter({ bounds($0) == selectedBounds }).count == 1
        else { throw AXFailure.ambiguous }
        var matches: [AXUIElement] = []
        for target in targets {
            var rawPosition: CFTypeRef?, rawSize: CFTypeRef?
            guard AXUIElementCopyAttributeValue(target, kAXPositionAttribute as CFString, &rawPosition) == .success,
                  AXUIElementCopyAttributeValue(target, kAXSizeAttribute as CFString, &rawSize) == .success,
                  let pos = rawPosition, let size = rawSize, CFGetTypeID(pos) == AXValueGetTypeID(),
                  CFGetTypeID(size) == AXValueGetTypeID() else { throw AXFailure.ambiguous }
            var point = CGPoint.zero, dimensions = CGSize.zero
            guard AXValueGetValue(pos as! AXValue, .cgPoint, &point),
                  AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { throw AXFailure.ambiguous }
            if CGRect(origin:point, size:dimensions) == selectedBounds { matches.append(target) }
        }
        guard matches.count == 1 else { throw AXFailure.ambiguous }
        return matches[0]
    }
    let root = try uniqueWindow()
    let allowed:Set<String>=["AXWindow","AXGroup","AXButton","AXCheckBox","AXTextField","AXTextArea","AXScrollArea","AXStaticText","AXRadioButton","AXList","AXTable","AXRow","AXToolbar","AXPopUpButton","AXSlider","AXTabGroup","AXImage","AXLink","AXWebArea","AXOutline","AXSplitGroup"]
    var pending=[root],result=[String](),index=0
    while index<pending.count && index<48 {
        let element=pending[index]
        var role:CFTypeRef?
        AXUIElementCopyAttributeValue(element,kAXRoleAttribute as CFString,&role)
        let name=role as? String ?? ""
        result.append(allowed.contains(name) ? name : "Other")
        var children:CFArray?
        let limit=min(8,48-pending.count)
        if limit>0, AXUIElementCopyAttributeValues(element,kAXChildrenAttribute as CFString,0,limit,&children) == .success,
           let list=children as? [AXUIElement]{pending.append(contentsOf:list.prefix(limit))}
        index+=1
    }
    guard CFEqual(root,try uniqueWindow()) else {throw AXFailure.ambiguous}
    return result
}

@available(macOS 14.0, *)
func capture(_ selected: Window) async throws {
    enum CaptureFailure: Error {case unavailable, permission, encoding}
    guard selected.onScreen, selected.width > 1, selected.height > 1,
          NSWorkspace.shared.frontmostApplication?.processIdentifier != selected.pid else {throw CaptureFailure.unavailable}
    guard CGPreflightScreenCaptureAccess() else {throw CaptureFailure.permission}
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let surface = content.windows.first(where: {$0.windowID == selected.id && $0.owningApplication?.processID == selected.pid}),
          witness(selected.pid) == selected.launch else {throw CaptureFailure.unavailable}
    let filter = SCContentFilter(desktopIndependentWindow:surface)
    let config = SCStreamConfiguration()
    let scale = min(1, 1100/selected.width, 760/selected.height)
    config.width = max(1,Int(selected.width*scale))
    config.height = max(1,Int(selected.height*scale))
    config.showsCursor = false
    config.capturesAudio = false
    if #available(macOS 14.2, *) {config.ignoreShadowsSingleWindow=true}
    let image = try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
    guard witness(selected.pid)==selected.launch, NSWorkspace.shared.frontmostApplication?.processIdentifier != selected.pid else {throw CaptureFailure.unavailable}
    guard let currentRows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]],
          currentRows.contains(where: { row in
              guard let live = window(row, pid: selected.pid) else { return false }
              return live.id == selected.id && live.launch == selected.launch &&
                     live.width == selected.width && live.height == selected.height && live.onScreen
          }) else { throw CaptureFailure.unavailable }
    let data=NSMutableData()
    guard let dest=CGImageDestinationCreateWithData(data,UTType.png.identifier as CFString,1,nil) else {throw CaptureFailure.encoding}
    CGImageDestinationAddImage(dest,image,nil)
    guard CGImageDestinationFinalize(dest),data.length<=4194304 else {throw CaptureFailure.encoding}
    try FileHandle.standardOutput.write(contentsOf:data as Data)
}
let args = Array(CommandLine.arguments.dropFirst())
if args == ["permissions"] {
    try emit(["screenRecording":CGPreflightScreenCaptureAccess(),"accessibility":AXIsProcessTrusted()])
} else if args == ["request-accessibility"] {
    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    try emit(["accessibility": AXIsProcessTrustedWithOptions([key: true] as CFDictionary)])
} else if args == ["request-screen-recording"] {
    try emit(["screenRecording":CGRequestScreenCaptureAccess()])
} else if args == ["list-applications"] {
    // Local operator discovery only. Omit window titles, frontmost status and document paths.
    let identifiers = NSWorkspace.shared.runningApplications.compactMap { app -> String? in
        guard app.activationPolicy == .regular, witness(app.processIdentifier) != nil else {return nil}
        return app.bundleIdentifier
    }
    try emit(Array(Set(identifiers).sorted().prefix(128)))
} else if args.count == 2, args[0] == "list" {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: args[1])
    guard let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], 0) as? [[String: Any]] else { exit(2) }
    let windows: [Window] = apps.flatMap { app in rows.compactMap { window($0, pid: app.processIdentifier) } }
    try emit(Array(windows.prefix(128)))
} else if args.count == 4, ["observe","capture","roles"].contains(args[0]),
          let pid = Int32(args[1]), let id = UInt32(args[3]),
          witness(pid) == args[2],
          let rows = CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements], 0) as? [[String: Any]],
          let row = rows.first(where:{ $0[kCGWindowNumber as String] as? UInt32 == id }), let observed = window(row, pid: pid), observed.id == id, observed.launch == args[2] {
    if args[0]=="roles" {
        do {try emit(try roles(observed))} catch {FileHandle.standardError.write(Data("Roles unavailable. Accessibility permission and a unique application window are required.\n".utf8));exit(4)}
    } else if args[0]=="capture" {
        guard #available(macOS 14.0, *) else {exit(3)}
        do {try await capture(observed)} catch {FileHandle.standardError.write(Data("Window capture unavailable. Check ownership, visibility and Screen Recording permission.\n".utf8));exit(3)}
    } else {try emit(observed)}
} else {
    FileHandle.standardError.write(Data("Missing or stale application/window grant.\n".utf8))
    exit(2)
}
