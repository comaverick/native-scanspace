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

  // Guarded by `stateLock`
  private var latestStops: Double?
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
      let canLock = self.device?.isExposureModeSupported(.custom) ?? false
      self.stateLock.lock()
      self.latestStops = nil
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

  /// Call for every AR frame.
  func update(at timestamp: TimeInterval, isTracking: Bool) {
    guard timestamp - lastUpdateAt >= Self.sampleInterval else { return }
    lastUpdateAt = timestamp
    queue.async { [weak self] in
      self?.step(at: timestamp, isTracking: isTracking)
    }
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

  private func step(at timestamp: TimeInterval, isTracking: Bool) {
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
      if samples.count > 120 { samples.removeFirst() }
      guard isTracking, samples.count >= Self.minSamples, timestamp - began >= Self.minAutoSeconds else { return }
      let median = samples.sorted()[samples.count / 2]
      hold(median * pow(2.0, -Self.highlightStops), on: device, at: timestamp - began, isMove: false)
      return
    }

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
