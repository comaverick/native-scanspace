import ARKit
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import QuartzCore
import SceneKit
import UIKit

/// Test builds only (`debugRecording` prop, off by default). Writes a small H.264 video of the AR view:
/// camera, blue veil and white wireframe. React Native controls and text are not part of it.
/// Frames are dropped, never queued, when the encoder is busy.
final class DebugScreenRecorder {
  private static let outputWidth = 480
  private static let averageBitRate = 500_000
  private static let maxDurationSec: TimeInterval = 300

  private let queue = DispatchQueue(label: "com.anchorhardware.scanspace.debugrecorder", qos: .utility)
  private let tempURL: URL

  // Main thread only.
  private weak var sceneView: ARSCNView?
  private var firstSeenAt: TimeInterval?
  private var lastCaptureAt: TimeInterval = 0
  private var usesViewSnapshot: Bool?
  private var outputSize: CGSize?
  private var isPaused = false
  private var isClosed = false
  private var finishCompletion: (([String: Any]?) -> Void)?

  // Shared between the main thread and `queue`.
  private let lock = NSLock()
  private var isBusy = false

  // `queue` only.
  private var offscreenRenderer: SCNRenderer?
  private var writer: AVAssetWriter?
  private var writerInput: AVAssetWriterInput?
  private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
  private var recordingStartAt: TimeInterval = 0
  private var lastPresentationSec: Double = -1
  private var frameCount = 0
  private var hasFailed = false

  init(sceneView: ARSCNView) {
    self.sceneView = sceneView
    self.tempURL = FileManager.default.temporaryDirectory
      .appendingPathComponent("scanspace-debug-\(UUID().uuidString).mp4")
  }

  @MainActor
  func setPaused(_ paused: Bool) {
    isPaused = paused
  }

  /// Call for every AR frame. `timestamp` is `ARFrame.timestamp`, the same clock as `captureAudit`.
  @MainActor
  func captureIfNeeded(at timestamp: TimeInterval) {
    guard !isClosed, !isPaused, let view = sceneView, view.bounds.width > 1, view.bounds.height > 1 else { return }
    guard let firstSeen = firstSeenAt else {
      firstSeenAt = timestamp
      return
    }
    // Let ARKit attach the camera image to the scene before choosing how to render.
    guard timestamp - firstSeen >= 1.0, timestamp - firstSeen <= Self.maxDurationSec else { return }

    let needsViewSnapshot: Bool
    if let known = usesViewSnapshot {
      needsViewSnapshot = known
    } else {
      // An offscreen renderer only sees the camera when it is the scene background. Otherwise fall back to
      // the slower full-size view snapshot, at half the rate.
      needsViewSnapshot = view.scene.background.contents == nil
      usesViewSnapshot = needsViewSnapshot
    }
    guard timestamp - lastCaptureAt >= (needsViewSnapshot ? 0.19 : 0.095) else { return }
    guard beginFrame() else { return }
    lastCaptureAt = timestamp

    let size: CGSize
    if let known = outputSize {
      size = known
    } else {
      let ratio = view.bounds.height / view.bounds.width
      let evenHeight = Int((CGFloat(Self.outputWidth) * ratio / 2.0).rounded()) * 2
      size = CGSize(width: Self.outputWidth, height: max(2, evenHeight))
      outputSize = size
    }

    if needsViewSnapshot {
      let image = view.snapshot()
      queue.async {
        autoreleasepool { self.append(image, size: size, timestamp: timestamp) }
        self.endFrame()
      }
      return
    }

    let scene = view.scene
    let pointOfView = view.pointOfView
    queue.async {
      autoreleasepool {
        let renderer: SCNRenderer
        if let existing = self.offscreenRenderer {
          renderer = existing
        } else {
          renderer = SCNRenderer(device: nil, options: nil)
          renderer.scene = scene
          self.offscreenRenderer = renderer
        }
        renderer.pointOfView = pointOfView
        let image = renderer.snapshot(atTime: CACurrentMediaTime(), with: size, antialiasingMode: .none)
        self.append(image, size: size, timestamp: timestamp)
      }
      self.endFrame()
    }
  }

  /// Stops and throws the recording away.
  @MainActor
  func cancel() {
    guard !isClosed else { return }
    isClosed = true
    queue.async {
      self.discard()
    }
  }

  /// Finalizes the video as `debug_screen.mp4` inside `directory`. `completion` runs once on the main thread,
  /// with nil when there is no usable video. It never waits longer than 4 s, so it cannot block a finished scan.
  @MainActor
  func finish(into directory: URL, completion: @escaping ([String: Any]?) -> Void) {
    guard !isClosed else {
      completion(nil)
      return
    }
    isClosed = true
    finishCompletion = completion
    DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) {
      self.complete(nil)
    }

    queue.async {
      guard !self.hasFailed, self.frameCount > 0,
            let writer = self.writer, writer.status == .writing else {
        self.discard()
        DispatchQueue.main.async { self.complete(nil) }
        return
      }
      self.writerInput?.markAsFinished()
      writer.finishWriting {
        self.queue.async {
          let info = self.moveFinishedFile(into: directory)
          DispatchQueue.main.async { self.complete(info) }
        }
      }
    }
  }

  @MainActor
  private func complete(_ info: [String: Any]?) {
    let completion = finishCompletion
    finishCompletion = nil
    completion?(info)
  }

  private func beginFrame() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard !isBusy else { return false }
    isBusy = true
    return true
  }

  private func endFrame() {
    lock.lock()
    isBusy = false
    lock.unlock()
  }

  // MARK: - `queue` only

  private func startWriter(size: CGSize, timestamp: TimeInterval) -> Bool {
    do {
      let newWriter = try AVAssetWriter(outputURL: tempURL, fileType: .mp4)
      let compression: [String: Any] = [
        AVVideoAverageBitRateKey: Self.averageBitRate,
        AVVideoExpectedSourceFrameRateKey: 10,
        AVVideoMaxKeyFrameIntervalDurationKey: 2
      ]
      let settings: [String: Any] = [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: Int(size.width),
        AVVideoHeightKey: Int(size.height),
        AVVideoCompressionPropertiesKey: compression
      ]
      let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
      input.expectsMediaDataInRealTime = true
      let newAdaptor = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: [
          kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
          kCVPixelBufferWidthKey as String: Int(size.width),
          kCVPixelBufferHeightKey as String: Int(size.height)
        ]
      )
      guard newWriter.canAdd(input) else { return false }
      newWriter.add(input)
      guard newWriter.startWriting() else { return false }
      newWriter.startSession(atSourceTime: .zero)
      writer = newWriter
      writerInput = input
      adaptor = newAdaptor
      recordingStartAt = timestamp
      return true
    } catch {
      return false
    }
  }

  private func append(_ image: UIImage, size: CGSize, timestamp: TimeInterval) {
    guard !hasFailed, let cgImage = image.cgImage else { return }
    if writer == nil && !startWriter(size: size, timestamp: timestamp) {
      hasFailed = true
      return
    }
    guard let input = writerInput, input.isReadyForMoreMediaData,
          let adaptor = adaptor, let pool = adaptor.pixelBufferPool else { return }

    var maybeBuffer: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &maybeBuffer)
    guard let buffer = maybeBuffer else { return }

    CVPixelBufferLockBaseAddress(buffer, [])
    let context = CGContext(
      data: CVPixelBufferGetBaseAddress(buffer),
      width: CVPixelBufferGetWidth(buffer),
      height: CVPixelBufferGetHeight(buffer),
      bitsPerComponent: 8,
      bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    )
    context?.draw(cgImage, in: CGRect(origin: .zero, size: size))
    CVPixelBufferUnlockBaseAddress(buffer, [])
    guard context != nil else { return }

    let seconds = timestamp - recordingStartAt
    guard seconds > lastPresentationSec else { return }
    if adaptor.append(buffer, withPresentationTime: CMTime(seconds: seconds, preferredTimescale: 600)) {
      lastPresentationSec = seconds
      frameCount += 1
    } else {
      hasFailed = true
    }
  }

  private func moveFinishedFile(into directory: URL) -> [String: Any]? {
    let target = directory.appendingPathComponent("debug_screen.mp4")
    guard writer?.status == .completed else {
      discard()
      return nil
    }
    do {
      try FileManager.default.moveItem(at: tempURL, to: target)
    } catch {
      discard()
      return nil
    }
    let attributes = try? FileManager.default.attributesOfItem(atPath: target.path)
    let bytes = (attributes?[.size] as? NSNumber)?.intValue ?? 0
    return [
      "uri": target.absoluteString,
      "bytes": bytes,
      "frames": frameCount,
      "durationSec": (max(0.0, lastPresentationSec) * 100.0).rounded() / 100.0,
      "startTimestamp": recordingStartAt
    ]
  }

  private func discard() {
    if let writer = writer, writer.status == .writing {
      writer.cancelWriting()
    }
    writer = nil
    writerInput = nil
    adaptor = nil
    offscreenRenderer = nil
    hasFailed = true
    try? FileManager.default.removeItem(at: tempURL)
  }
}
