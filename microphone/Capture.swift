import AVFoundation
import AppKit
import CoreAudio
import Darwin
import Foundation
import Security

// A fresh process and private pipes for each Live or Record session. Only the main
// thread writes replies. Never block it on a reader that has fallen behind.
private func send(_ bytes: Data) {
  let written = bytes.withUnsafeBytes { write(STDOUT_FILENO, $0.baseAddress, $0.count) }
  if written != bytes.count { _exit(EXIT_FAILURE) }
}

private func fail(denied: Bool = false) -> Never {
  send(Data([UInt8(ascii: denied ? "D" : "X")]))
  _exit(EXIT_FAILURE)
}

private func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }

enum Command: Equatable {
  case pair(String)
  case authorize
  case start
  case mute
}

// Runs independently of AppKit, even in a modal loop or a stalled driver call.
// A hard exit tears down the entire capture process without waiting for AppKit.
struct Commands {
  private let parent = getppid()
  private var lastByte = now()

  private mutating func byte() -> UInt8 {
    var input = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
    while true {
      let ready = poll(&input, 1, 100)
      guard parent > 1, parent == getppid(), now() - lastByte < 2_000_000_000 else {
        _exit(EXIT_FAILURE)
      }
      if ready == 0 || (ready < 0 && errno == EINTR) { continue }
      guard ready > 0, input.revents == POLLIN else { _exit(EXIT_FAILURE) }
      var value: UInt8 = 0
      guard read(STDIN_FILENO, &value, 1) == 1 else { _exit(EXIT_FAILURE) }
      lastByte = now()
      return value
    }
  }

  mutating func next() -> Command {
    while true {
      switch byte() {
      case UInt8(ascii: "K"): continue
      case UInt8(ascii: "P"):
        var code = [UInt8]()
        for _ in 0..<6 {
          let digit = byte()
          guard (48...57).contains(digit) else { _exit(EXIT_FAILURE) }
          code.append(digit)
        }
        return .pair(String(decoding: code, as: UTF8.self))
      case UInt8(ascii: "T"): return .authorize
      case UInt8(ascii: "S"): return .start
      case UInt8(ascii: "M"): return .mute
      default: _exit(EXIT_FAILURE)
      }
    }
  }
}

// Stream conversion, never replaying an input block to satisfy a second pull.
// One converter per unmuted interval; no filter history survives a pause.
final class PCM {
  private let converter: AVAudioConverter
  private let slice: AVAudioPCMBuffer
  private let output: AVAudioPCMBuffer

  init(from format: AVAudioFormat) {
    guard format.isStandard, (8000...192000).contains(format.sampleRate),
      (1...8).contains(format.channelCount),
      let mono = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
      mono.streamDescription.pointee.mFormatFlags & kAudioFormatFlagIsBigEndian == 0,
      let converter = AVAudioConverter(from: format, to: mono),
      let slice = AVAudioPCMBuffer(
        pcmFormat: format, frameCapacity: AVAudioFrameCount(format.sampleRate / 2)),
      let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: 8192)
    else { fail() }
    converter.downmix = true
    converter.sampleRateConverterQuality = AVAudioQuality.max.rawValue
    self.converter = converter
    self.slice = slice
    self.output = output
  }

  func encode(_ input: AVAudioPCMBuffer, emit: (Data) -> Void) {
    guard input.format == converter.inputFormat, input.frameLength > 0,
      input.frameLength <= slice.frameCapacity,
      let source = input.floatChannelData, let target = slice.floatChannelData
    else { fail() }
    var offset: AVAudioFrameCount = 0
    let status = converter.convert(to: output, error: nil) { [slice] requested, flag in
      let count = min(requested, input.frameLength - offset)
      guard count > 0 else {
        flag.pointee = .noDataNow
        return nil
      }
      // Large taps can span several pulls. Supplying the whole tap when less
      // was requested can leave hundreds of milliseconds inside the converter.
      slice.frameLength = count
      for channel in 0..<Int(input.format.channelCount) {
        target[channel].update(from: source[channel] + Int(offset), count: Int(count))
      }
      offset += count
      flag.pointee = .haveData
      return slice
    }
    // Even half a second of input fits with headroom. A full buffer is unexpected.
    guard offset == input.frameLength, status == .inputRanDry,
      output.frameLength < output.frameCapacity,
      let samples = output.int16ChannelData?[0]
    else { fail() }
    let byteCount = Int(output.frameLength) * 2
    for offset in stride(from: 0, to: byteCount, by: 8192) {
      let count = min(8192, byteCount - offset)
      var frame = Data([UInt8(ascii: "A")])
      var size = UInt32(count).littleEndian
      withUnsafeBytes(of: &size) { frame.append(contentsOf: $0) }
      frame.append(Data(bytes: UnsafeRawPointer(samples) + offset, count: count))
      emit(frame)
    }
  }
}

// The engine owns its buffers. Only a private snapshot crosses to the main
// queue, with at most three in flight even if the main thread is blocked.
private struct Snapshot: @unchecked Sendable {
  let buffer: AVAudioPCMBuffer

  init(_ input: AVAudioPCMBuffer) {
    guard input.frameCapacity <= 131072, input.format.channelCount <= 8,
      let copy = input.copy() as? AVAudioPCMBuffer
    else { _exit(EXIT_FAILURE) }
    buffer = copy
  }
}

func boundedTap(_ receive: @escaping @MainActor (AVAudioPCMBuffer) -> Void) -> AVAudioNodeTapBlock {
  let slots = DispatchSemaphore(value: 3)
  return { buffer, _ in
    guard slots.wait(timeout: .now()) == .success else { _exit(EXIT_FAILURE) }
    let copy = Snapshot(buffer)
    DispatchQueue.main.async {
      defer { slots.signal() }
      receive(copy.buffer)
    }
  }
}

private func unlocked() -> Bool {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
  return session[kCGSessionOnConsoleKey] as? Bool == true
    && session[kCGSessionLoginDoneKey] as? Bool == true
    && session[kCGSessionUserIDKey] as? UInt32 == geteuid()
    && (session["CGSSessionScreenIsLocked"] == nil
      || session["CGSSessionScreenIsLocked"] as? Bool == false)
    && CGDisplayIsAsleep(CGMainDisplayID()) == 0
}

@MainActor
private func foregroundPi() -> NSRunningApplication? {
  guard let app = NSWorkspace.shared.frontmostApplication, app.isActive, !app.isTerminated,
    app.bundleIdentifier == "com.earendil.pi-roam", app.bundleURL?.pathExtension == "app",
    unlocked()
  else { return nil }
  return app
}

// Validate the running code, not just a bundle ID or a path on disk. Pin the
// NSRunningApplication instance so a later launch cannot inherit this session.
private func officialPi(_ pid: pid_t) -> Bool {
  let rule = """
    identifier "com.earendil.pi-roam" and anchor apple generic
    and certificate 1[field.1.2.840.113635.100.6.2.6] exists
    and certificate leaf[field.1.2.840.113635.100.6.1.13] exists
    and certificate leaf[subject.OU] = "6R72WLY85S"
    """
  let attributes = [kSecGuestAttributePid as String: pid] as CFDictionary
  var code: SecCode?
  var requirement: SecRequirement?
  guard pid > 1, SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess,
    let code, SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
    let requirement
  else { return false }
  return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
}

// A route can change without changing the engine's sample rate or channel count.
private func audioProperty(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector)
  -> UInt32
{
  var address = AudioObjectPropertyAddress(
    mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain)
  var value: UInt32 = 0
  var size = UInt32(MemoryLayout.size(ofValue: value))
  guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr else { fail() }
  return value
}

@MainActor
private final class Recording {
  private let host: NSRunningApplication
  private let engine = AVAudioEngine()
  private let device = audioProperty(
    AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
  private var change: NSObjectProtocol?
  private var lastAudio = now()

  init(host: NSRunningApplication) {
    self.host = host
    guard device != kAudioObjectUnknown else { fail() }
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    let encoder = PCM(from: format)
    change = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
    ) { _ in _exit(EXIT_FAILURE) }
    let tap = boundedTap { [weak self] buffer in
      guard let self, self.change != nil else { return }
      self.check()
      encoder.encode(buffer) { frame in
        self.lastAudio = now()
        send(frame)
      }
    }
    input.installTap(
      onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: format, block: tap)
    guard foregroundPi() == host, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    else { fail() }
    do { try engine.start() } catch { fail() }
    lastAudio = now()
    check()
  }

  func check() {
    guard foregroundPi() == host, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
      engine.isRunning, now() - lastAudio < 1_500_000_000,
      audioProperty(
        AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
        == device,
      audioProperty(device, kAudioDevicePropertyDeviceIsAlive) == 1
    else { fail() }
  }

  func stop() {
    if let change { NotificationCenter.default.removeObserver(change) }
    change = nil
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
  }
}

// Run the pipe on its own, without starting an application or changing
// activation policy. Only a verified first pairing needs to show a window.
@MainActor
func serveCommands(_ available: DispatchSemaphore, receive: @escaping @MainActor (Command) -> Void)
{
  let input = Commands()
  DispatchQueue.global(qos: .userInitiated).async {
    var commands = input
    while true {
      let command = commands.next()
      guard available.wait(timeout: .now()) == .success else { _exit(EXIT_FAILURE) }
      DispatchQueue.main.async { receive(command) }
    }
  }
  RunLoop.main.run()
}

@MainActor
func enablePairingPanel(
  _ current: NSApplication.ActivationPolicy, set: (NSApplication.ActivationPolicy) -> Bool
) -> Bool {
  current == .accessory || set(.accessory)
}

#if !OFFLINE
  @main
#endif
@MainActor
final class Session: NSObject {
  private let available = DispatchSemaphore(value: 1)
  private var host: NSRunningApplication?
  private var authorized = false
  private var recording: Recording?

  static func main() {
    // Avoid starting AppKit on an accidental terminal launch or writing audio to a file.
    for fd in [STDIN_FILENO, STDOUT_FILENO] {
      var info = stat()
      guard fstat(fd, &info) == 0 else { _exit(EXIT_FAILURE) }
      let type = info.st_mode & S_IFMT
      guard type == S_IFIFO || type == S_IFSOCK else { _exit(EXIT_FAILURE) }
    }
    let flags = fcntl(STDOUT_FILENO, F_GETFL)
    guard flags >= 0, fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) == 0 else {
      _exit(EXIT_FAILURE)
    }
    Session().run()
    _exit(EXIT_FAILURE)
  }

  private func run() {
    let safety = Timer(
      timeInterval: 0.1, target: self, selector: #selector(check), userInfo: nil, repeats: true)
    RunLoop.main.add(safety, forMode: .common)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(deactivated),
      name: NSWorkspace.didDeactivateApplicationNotification, object: nil)
    serveCommands(available, receive: handle)
  }

  @objc private func deactivated(_ event: Notification) {
    if recording != nil,
      event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication == host
    {
      fail()
    }
  }

  @objc private func check() {
    if let recording {
      recording.check()
    } else if let host, host.isTerminated || !unlocked() {
      fail()
    }
  }

  private func acknowledge(_ reply: Unicode.Scalar) {
    available.signal()
    send(Data([UInt8(ascii: reply)]))
  }

  private func handle(_ command: Command) {
    guard let pi = foregroundPi(),
      host == nil ? officialPi(pi.processIdentifier) : host == pi
    else { fail() }
    switch command {
    case .pair(let code):
      guard host == nil else { fail() }
      host = pi
      pair(code, pi: pi)
    case .authorize:
      guard recording == nil else { fail() }
      host = pi
      switch AVCaptureDevice.authorizationStatus(for: .audio) {
      case .authorized: afterPrompt(authorizing: true)
      case .notDetermined:
        AVCaptureDevice.requestAccess(for: .audio) { granted in
          DispatchQueue.main.async {
            guard granted else { fail(denied: true) }
            self.afterPrompt(authorizing: true)
          }
        }
      default: fail(denied: true)
      }
    case .start:
      guard recording == nil, authorized,
        AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
      else { fail(denied: true) }
      recording = Recording(host: pi)
      acknowledge("R")
    case .mute:
      guard recording != nil else { fail() }
      recording?.stop()
      recording = nil  // Outstanding taps have only a weak reference to the old recording.
      acknowledge("M")
    }
  }

  private func pair(_ code: String, pi: NSRunningApplication) {
    // The CLI can already be in the requested policy. A redundant
    // TransformProcessType is not a reliable launch success check.
    let app = NSApplication.shared
    guard enablePairingPanel(app.activationPolicy(), set: app.setActivationPolicy) else { fail() }
    app.finishLaunching()
    // Launch may have made this pairing panel's process frontmost.
    guard !pi.isTerminated, unlocked(),
      foregroundPi() == pi
        || NSWorkspace.shared.frontmostApplication == NSRunningApplication.current
    else { fail() }
    let italian = Locale.preferredLanguages.first?.hasPrefix("it") == true
    let alert = NSAlert()
    alert.messageText =
      italian
      ? "Abilitare il microfono per questo client Freehands?"
      : "Enable the microphone for this Freehands client?"
    alert.informativeText =
      italian
      ? "Codice: \(code)\n\nConsenti solo se hai appena fatto clic su Freehands su QUESTO Mac e vedi lo stesso codice in Pi Roam. Se la richiesta viene da un altro client o hai dubbi, scegli Annulla."
      : "Code: \(code)\n\nAllow only if you just clicked Freehands on THIS Mac and see the same code in Pi Roam. If this is another client or you’re unsure, choose Cancel."
    alert.addButton(withTitle: italian ? "Annulla" : "Cancel").keyEquivalent = "\r"
    alert.addButton(withTitle: italian ? "Consenti" : "Allow").keyEquivalent = ""
    app.activate(ignoringOtherApps: true)
    guard alert.runModal() == .alertSecondButtonReturn, unlocked() else { fail(denied: true) }
    if NSWorkspace.shared.frontmostApplication == NSRunningApplication.current {
      if #available(macOS 14, *) { app.yieldActivation(to: pi) }
      _ = pi.activate(options: [])
    }
    afterPrompt(authorizing: false)
  }

  // macOS may still be switching focus back from the alert or TCC UI. Never
  // open an engine here: the parent must revalidate the client and send S.
  private func afterPrompt(authorizing: Bool, attempts: Int = 30) {
    guard let host, !host.isTerminated, unlocked(), attempts > 0 else { fail() }
    if foregroundPi() == host {
      if authorizing {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
          fail(denied: true)
        }
        authorized = true
      }
      acknowledge("Y")
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(50)) {
        self.afterPrompt(authorizing: authorizing, attempts: attempts - 1)
      }
    }
  }
}
