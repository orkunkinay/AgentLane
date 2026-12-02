// Aggregate counters only. No process identities, network addresses or device names leave the helper.
import Foundation
import Darwin
import IOKit

struct Sample: Encodable {
    let networkBytes: UInt64
    let gpuPercent: Int?
    let lowPower: Bool
    let thermal: Int
}

func gpuUtilization() -> Int? {
    var iterator: io_iterator_t = 0
    guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator) == KERN_SUCCESS else { return nil }
    defer { IOObjectRelease(iterator) }
    var maximum: Int?
    while true {
        let service = IOIteratorNext(iterator)
        guard service != 0 else { break }
        let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? [String: Any]
        IOObjectRelease(service)
        if let value = (stats?["Device Utilization %"] as? NSNumber)?.intValue, (0...100).contains(value) {
            maximum = max(maximum ?? 0, value)
        }
    }
    return maximum
}

var first: UnsafeMutablePointer<ifaddrs>?
guard getifaddrs(&first) == 0 else { exit(1) }
var bytes: UInt64 = 0
var next = first
while let entry = next {
    let interface = entry.pointee
    next = interface.ifa_next
    guard interface.ifa_flags & UInt32(IFF_UP) != 0,
          interface.ifa_flags & UInt32(IFF_LOOPBACK) == 0,
          interface.ifa_addr?.pointee.sa_family == UInt8(AF_LINK),
          let data = interface.ifa_data?.assumingMemoryBound(to: if_data.self).pointee else { continue }
    bytes += UInt64(data.ifi_ibytes) + UInt64(data.ifi_obytes)
}
freeifaddrs(first)
let process = ProcessInfo.processInfo
let sample = Sample(networkBytes: bytes, gpuPercent: gpuUtilization(),
                    lowPower: process.isLowPowerModeEnabled, thermal: process.thermalState.rawValue)
try FileHandle.standardOutput.write(contentsOf: JSONEncoder().encode(sample))
