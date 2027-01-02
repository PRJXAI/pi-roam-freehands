// swiftc -D OFFLINE -parse-as-library microphone/{Capture,test/Offline}.swift -o "$tmp/test"
// Never run Session.main, create an engine, query devices, request permission or show UI.

import AVFoundation
import AppKit
import Foundation

@main
struct Offline {
  static func check(_ ok: Bool, line: Int = #line) {
    if !ok {
      print("Offline test failed at line \(line)")
      exit(2)
    }
  }

  static func testWire(_ bytes: String, expect: Int32, close: Bool = false, mode: String = "read")
    throws
  {
    let child = Process()
    let stdin = Pipe()
    child.executableURL =
      URL(fileURLWithPath: CommandLine.arguments[0]).absoluteURL.standardizedFileURL
    child.arguments = [mode]
    child.standardInput = stdin
    try child.run()
    try stdin.fileHandleForWriting.write(contentsOf: Data(bytes.utf8))
    if close { try stdin.fileHandleForWriting.close() }
    child.waitUntilExit()
    check(child.terminationStatus == expect)
  }

  static func testPCM(rate: Double, channels: AVAudioChannelCount, seconds: Double) {
    let length = AVAudioFrameCount(rate * seconds)
    guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: channels),
      let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length),
      let data = input.floatChannelData
    else { exit(2) }
    input.frameLength = length
    for channel in 0..<Int(channels) {
      data[channel].initialize(repeating: -0.25, count: Int(length))
    }
    let encoder = PCM(from: format)
    var samples = Data()
    for _ in 0..<10 {
      encoder.encode(input) { frame in
        check(frame[0] == 65)
        let count = frame[1...4].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian }
        check((2...8192).contains(count) && count % 2 == 0 && frame.count == 5 + count)
        samples.append(frame.dropFirst(5))
      }
    }
    check(abs(samples.count - Int(32000 * seconds * 10)) < 256)
    let value = Int16(
      littleEndian: samples.withUnsafeBytes {
        $0.loadUnaligned(fromByteOffset: 1024, as: Int16.self)
      })
    check(abs(Int(value) + 8192) < 16)
  }

  @MainActor static func testSnapshot() {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1),
      let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4800),
      let data = input.floatChannelData
    else { exit(2) }
    input.frameLength = 4800
    data[0].initialize(repeating: 0.25, count: 4800)
    var received = false
    let tap = boundedTap { copy in
      check(copy.frameLength == 4800 && copy.floatChannelData?[0][0] == 0.25)
      received = true
    }
    tap(input, AVAudioTime(sampleTime: 0, atRate: 48000))
    data[0][0] = 0
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    check(received)
  }

  @MainActor static func main() throws {
    if CommandLine.arguments.last == "headless" {
      // The real command dispatcher must reach the main loop without an
      // application, activation, permission check, or an audio device.
      _ = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { _ in _exit(2) }
      serveCommands(DispatchSemaphore(value: 1)) { command in
        check(NSApp == nil && command == .pair("012345"))
        _exit(0)
      }
      exit(2)
    }
    if CommandLine.arguments.last == "read" {
      var wire = Commands()
      check(wire.next() == .pair("012345"))
      check(wire.next() == .authorize)
      check(wire.next() == .start)
      check(wire.next() == .mute)
      return
    }
    check(enablePairingPanel(.accessory) { _ in exit(2) })
    check(enablePairingPanel(.prohibited) { $0 == .accessory })
    check(!enablePairingPanel(.prohibited) { _ in false })
    try testWire("KKP012345", expect: 0, mode: "headless")
    try testWire("KKP012345KTKSM", expect: 0)
    try testWire("P11111!", expect: 1)
    try testWire("Z", expect: 1)
    try testWire("P123", expect: 1, close: true)
    try testWire("K", expect: 1)
    testSnapshot()
    for rate in [8000.0, 16000, 44100, 48000, 96000, 192000] {
      testPCM(rate: rate, channels: 1, seconds: 0.1)
      testPCM(rate: rate, channels: 2, seconds: 0.4)
    }
    print("Offline microphone tests passed")
  }
}
