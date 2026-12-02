// Only geometry and lifecycle identity leave this process. Never request TCC grants.
import AppKit
import Foundation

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

let args = Array(CommandLine.arguments.dropFirst())
if args.count == 2, args[0] == "list" {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: args[1])
    guard let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], 0) as? [[String: Any]] else { exit(2) }
    let windows: [Window] = apps.flatMap { app in rows.compactMap { window($0, pid: app.processIdentifier) } }
    try emit(Array(windows.prefix(128)))
} else if args.count == 4, args[0] == "observe",
          let pid = Int32(args[1]), let id = UInt32(args[3]),
          witness(pid) == args[2],
          let rows = CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements], 0) as? [[String: Any]],
          let row = rows.first(where:{ $0[kCGWindowNumber as String] as? UInt32 == id }), let observed = window(row, pid: pid), observed.id == id, observed.launch == args[2] {
    try emit(observed)
} else {
    FileHandle.standardError.write(Data("Missing or stale application/window grant.\n".utf8))
    exit(2)
}
