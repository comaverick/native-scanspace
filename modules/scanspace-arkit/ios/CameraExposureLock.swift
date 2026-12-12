import Foundation
import ARKit
import AVFoundation

/// Holds the camera's exposure and white balance still during a scan. On automatic, photos of the same wall came out
/// up to 2-3 stops apart, which shows as patches in the finished room.
///
/// The camera runs on automatic until tracking works, and is then fixed at the median exposure it chose so far, not at
/// whatever it happens to point at. If the view stays far too bright or too dark, the fixed exposure moves half way.
final class CameraExposureLock {
  private static let sampleInterval: TimeInterval = 0.2
  private static let minSamples = 5
  private static let minAutoSeconds: TimeInterval = 1.5
  /// A little darker than the median, so lamps and windows burn out less.
  private static let highlightStops: Double = 0.25
  /// Photos wait for the fixed exposure, but never longer than this.
  private static let maxPhotoWaitSeconds: TimeInterval = 4.0
  private static let maxOffsetStops: Float = 2.0
  /// Corrections never move the exposure further than this from the first fixed value.
  private static let maxCorrectionStops: Double = 2.5
  private static let maxOffsetSeconds: TimeInterval = 1.0
  /// ARKit runs at 60 frames per second; a longer exposure would slow it down and blur photos.
  private static let longestExposure: Double = 1.0 / 60.0
  /// Luma (0-255, full range) counted as blown out.
  private static let clipLuma: UInt8 = 245
  /// If the views before the lock were this blown out (a window, sun), lock darker than the median.
  private static let preLockClipShare: Float = 0.10
  /// Fixed exposure gets one stop darker when this share of the view stays blown out for `clipSeconds`, at most
  /// `maxClipMoves` times. Photos record their exposure, so the texture step still matches them up.
  private static let clipShareLimit: Float = 0.20
  private static let clipSeconds: TimeInterval = 1.5
  private static let maxClipMoves = 2

  private let queue = DispatchQueue(label: "com.anchorhardware.scanspace.cameralock", qos: .utility)
  private let stateLock = NSLock()

  // Main thread only
  private var lastUpdateAt: TimeInterval = 0

  // `queue` only
  private var device: AVCaptureDevice?
  private var startedAt: TimeInterval?
  private var samples: [Double] = []
  private var firstLockedLight: Double?
  private var lockedLight: Double?
  private var offsetSince: TimeInterval?
  private var clipSamples: [Float] = []
  private var clipSince: TimeInterval?
  private var clipMoves = 0
  private var clipPeak: Float = 0
  private var clipSum: Double = 0
  private var clipCount = 0

  // Guarded by `stateLock`
  private var latestStops: Double?
  private var latestClipShare: Float = 0
  private var isSettled = false
  private var summary: [String: Any] = ["supported": false, "locked": false]

  func start() {
    lastUpdateAt = 0
    stateLock.lock()
    isSettled = false
    stateLock.unlock()
    queue.async { [weak self] in
      guard let self = self else { return }
      self.device = nil
      if #available(iOS 16.0, *) {
        self.device = ARWorldTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera
      }
      self.startedAt = nil
      self.samples.removeAll()
      self.firstLockedLight = nil
      self.lockedLight = nil
      self.offsetSince = nil
      self.clipSamples.removeAll()
      self.clipSince = nil
      self.clipMoves = 0
      self.clipPeak = 0
      self.clipSum = 0
      self.clipCount = 0
      let canLock = self.device?.isExposureModeSupported(.custom) ?? false
      self.stateLock.lock()
      self.latestStops = nil
      self.latestClipShare = 0
      self.isSettled = !canLock
      self.summary = ["supported": canLock, "locked": false, "moves": 0]
      self.stateLock.unlock()
      self.useAutomatic()
    }
  }

  func stop() {
    queue.async { [weak self] in
      self?.useAutomatic()
      self?.device = nil
    }
  }

  /// Call for every AR frame. Reads `image` a few times a second, on the calling thread.
  func update(at timestamp: TimeInterval, isTracking: Bool, image: CVPixelBuffer) {
    guard timestamp - lastUpdateAt >= Self.sampleInterval else { return }
    lastUpdateAt = timestamp
    let clip = Self.clippedShare(of: image)
    stateLock.lock()
    latestClipShare = clip
    stateLock.unlock()
    queue.async { [weak self] in
      self?.step(at: timestamp, isTracking: isTracking, clip: clip)
    }
  }

  /// Share of the view that is blown out (pure white), from about 1200 luma samples.
  static func clippedShare(of image: CVPixelBuffer) -> Float {
    guard CVPixelBufferGetPlaneCount(image) >= 1 else { return 0 }
    CVPixelBufferLockBaseAddress(image, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddressOfPlane(image, 0) else { return 0 }
    let width = CVPixelBufferGetWidthOfPlane(image, 0)
    let height = CVPixelBufferGetHeightOfPlane(image, 0)
    let stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    guard width > 40, height > 30 else { return 0 }
    let luma = base.assumingMemoryBound(to: UInt8.self)
    var clipped = 0
    var total = 0
    for gy in 0..<30 {
      let row = luma + ((gy * 2 + 1) * height / 60) * stride
      for gx in 0..<40 {
        if row[(gx * 2 + 1) * width / 80] >= clipLuma { clipped += 1 }
        total += 1
      }
    }
    return Float(clipped) / Float(total)
  }

  /// Share of the current view that is blown out.
  func currentClippedShare() -> Float {
    stateLock.lock()
    defer { stateLock.unlock() }
    return latestClipShare
  }

  /// False for the first moments, while the camera still changes its exposure on its own.
  var isReadyForPhotos: Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return isSettled
  }

  /// Light gathered per photo in stops, log2(seconds x ISO). Equal values mean equally exposed photos.
  func currentStops() -> Double? {
    stateLock.lock()
    defer { stateLock.unlock() }
    return latestStops
  }

  func exportDictionary() -> [String: Any] {
    stateLock.lock()
    defer { stateLock.unlock() }
    return summary
  }

  private func step(at timestamp: TimeInterval, isTracking: Bool, clip: Float) {
    guard let device = device else { return }
    let light = CMTimeGetSeconds(device.exposureDuration) * Double(device.iso)
    guard light.isFinite, light > 0 else { return }
    stateLock.lock()
    latestStops = log2(light)
    stateLock.unlock()

    let began = startedAt ?? timestamp
    startedAt = began
    if timestamp - began >= Self.maxPhotoWaitSeconds { markSettled() }

    guard let held = lockedLight else {
      samples.append(light)
      clipSamples.append(clip)
      if samples.count > 120 { samples.removeFirst() }
      if clipSamples.count > 120 { clipSamples.removeFirst() }
      guard isTracking, samples.count >= Self.minSamples, timestamp - began >= Self.minAutoSeconds else { return }
      let sorted = samples.sorted()
      // Bright window or sun in the views so far: lock nearer the darker exposures the camera chose
      let bright = (clipSamples.max() ?? 0) > Self.preLockClipShare
      let chosen = sorted[bright ? sorted.count * 35 / 100 : sorted.count / 2]
      hold(chosen * pow(2.0, -Self.highlightStops), on: device, at: timestamp - began, isMove: false)
      if bright {
        stateLock.lock()
        summary["lockedBright"] = true
        stateLock.unlock()
      }
      return
    }

    clipPeak = max(clipPeak, clip)
    clipSum += Double(clip)
    clipCount += 1
    // Much of the view stays blown out: one stop darker, at most twice
    if clip > Self.clipShareLimit && clipMoves < Self.maxClipMoves {
      let since = clipSince ?? timestamp
      clipSince = since
      if timestamp - since >= Self.clipSeconds {
        clipSince = nil
        let first = firstLockedLight ?? held
        let darker = max(first / pow(2.0, Self.maxCorrectionStops), held * 0.5)
        if abs(log2(darker / held)) > 0.1 {
          clipMoves += 1
          hold(darker, on: device, at: timestamp - began, isMove: true)
          stateLock.lock()
          summary["clipMoves"] = clipMoves
          stateLock.unlock()
          return
        }
      }
    } else {
      clipSince = nil
    }
    stateLock.lock()
    summary["clipPeak"] = (Double(clipPeak) * 1000).rounded() / 1000
    summary["clipMean"] = (clipSum / Double(max(1, clipCount)) * 1000).rounded() / 1000
    stateLock.unlock()

    let offset = device.exposureTargetOffset
    guard offset.isFinite, abs(offset) > Self.maxOffsetStops else {
      offsetSince = nil
      return
    }
    guard let since = offsetSince else {
      offsetSince = timestamp
      return
    }
    guard timestamp - since >= Self.maxOffsetSeconds else { return }
    offsetSince = nil
    let first = firstLockedLight ?? held
    let span = pow(2.0, Self.maxCorrectionStops)
    let corrected = max(first / span, min(first * span, held * pow(2.0, -Double(offset) * 0.5)))
    guard abs(log2(corrected / held)) > 0.1 else { return }
    hold(corrected, on: device, at: timestamp - began, isMove: true)
  }

  private func hold(_ light: Double, on device: AVCaptureDevice, at seconds: Double, isMove: Bool) {
    guard device.isExposureModeSupported(.custom) else { return }
    let format = device.activeFormat
    let shortest = CMTimeGetSeconds(format.minExposureDuration)
    let longest = min(Self.longestExposure, CMTimeGetSeconds(format.maxExposureDuration))
    guard shortest.isFinite, longest.isFinite, shortest > 0, longest > shortest else { return }
    let minISO = Double(format.minISO)
    let maxISO = Double(format.maxISO)

    // Keep the shutter the camera chose, and let ISO make up the difference
    var duration = max(shortest, min(longest, CMTimeGetSeconds(device.exposureDuration)))
    if light / duration > maxISO { duration = min(longest, light / maxISO) }
    if light / duration < minISO { duration = max(shortest, light / minISO) }
    let iso = max(minISO, min(maxISO, light / duration))
    let time = CMTimeClampToRange(
      CMTimeMakeWithSeconds(duration, preferredTimescale: 1_000_000_000),
      range: CMTimeRangeFromTimeToTime(start: format.minExposureDuration, end: format.maxExposureDuration)
    )

    do {
      try device.lockForConfiguration()
    } catch {
      return
    }
    device.setExposureModeCustom(duration: time, iso: Float(iso), completionHandler: nil)
    if !isMove && device.isWhiteBalanceModeSupported(.locked) {
      device.whiteBalanceMode = .locked
    }
    device.unlockForConfiguration()
    lockedLight = duration * iso
    if firstLockedLight == nil { firstLockedLight = lockedLight }

    stateLock.lock()
    if isMove {
      summary["moves"] = ((summary["moves"] as? Int) ?? 0) + 1
    } else {
      isSettled = true
      summary["locked"] = true
      summary["lockedAtSec"] = (seconds * 100).rounded() / 100
    }
    summary["shutterSec"] = (duration * 100_000).rounded() / 100_000
    summary["iso"] = iso.rounded()
    stateLock.unlock()
  }

  private func markSettled() {
    stateLock.lock()
    isSettled = true
    stateLock.unlock()
  }

  private func useAutomatic() {
    guard let device = device else { return }
    do {
      try device.lockForConfiguration()
    } catch {
      return
    }
    if device.isExposureModeSupported(.continuousAutoExposure) {
      device.exposureMode = .continuousAutoExposure
    }
    if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) {
      device.whiteBalanceMode = .continuousAutoWhiteBalance
    }
    device.unlockForConfiguration()
  }
}
