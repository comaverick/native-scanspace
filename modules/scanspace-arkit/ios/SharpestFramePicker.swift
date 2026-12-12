import Foundation
import ARKit
import simd

/// Picks the sharpest of the frames that arrive within a short moment, so a photo taken while the phone moves is less
/// smeared. It holds on to one camera frame at most.
/// Main thread only.
final class SharpestFramePicker {
  private static let windowSeconds: TimeInterval = 0.30
  /// A frame with less smear than this is taken at once.
  private static let goodSmearPixels: Float = 4.0
  /// Typical distance to what the camera looks at, for the smear caused by moving sideways.
  private static let typicalDistanceM: Float = 1.5

  private struct Candidate {
    let frame: ARFrame
    let sharpness: Float
    let smear: Float
  }

  private var openedAt: TimeInterval?
  private var first: (sharpness: Float, smear: Float)?
  private var best: Candidate?

  // For the scan's audit
  private var photoCount = 0
  private var betterThanFirstCount = 0
  private var totalWait: TimeInterval = 0
  private var firstSmears: [Float] = []
  private var pickedSmears: [Float] = []

  var isOpen: Bool { return openedAt != nil }

  func reset() {
    cancel()
    photoCount = 0
    betterThanFirstCount = 0
    totalWait = 0
    firstSmears = []
    pickedSmears = []
  }

  func cancel() {
    openedAt = nil
    first = nil
    best = nil
  }

  func open(at timestamp: TimeInterval) {
    cancel()
    openedAt = timestamp
  }

  /// Returns the frame to use once one is clearly sharp or the time is up. nil while still looking.
  func offer(_ frame: ARFrame, isSteady: Bool, linearSpeed: Float, angularSpeed: Float) -> ARFrame? {
    guard let openedAt = openedAt else { return nil }
    let smear = Self.smearPixels(of: frame, linearSpeed: linearSpeed, angularSpeed: angularSpeed)
    if isSteady {
      let sharpness = Self.sharpness(of: frame.capturedImage)
      if first == nil { first = (sharpness, smear) }
      if sharpness > (best?.sharpness ?? -1) {
        best = Candidate(frame: frame, sharpness: sharpness, smear: smear)
      }
    }

    let waited = frame.timestamp - openedAt
    let isGoodNow = isSteady && smear < Self.goodSmearPixels
    guard isGoodNow || waited >= Self.windowSeconds else { return nil }
    guard let picked = best, let first = first else {
      cancel()
      return nil
    }

    photoCount += 1
    if picked.sharpness > first.sharpness { betterThanFirstCount += 1 }
    totalWait += waited
    firstSmears.append(first.smear)
    pickedSmears.append(picked.smear)
    cancel()
    return picked.frame
  }

  func exportDictionary() -> [String: Any] {
    func median(_ values: [Float]) -> Double {
      guard !values.isEmpty else { return 0 }
      return (Double(values.sorted()[values.count / 2]) * 10).rounded() / 10
    }
    return [
      "photos": photoCount,
      "betterThanFirst": betterThanFirstCount,
      "avgWaitSec": photoCount > 0 ? (totalWait / Double(photoCount) * 1000).rounded() / 1000 : 0,
      "firstSmearPx": median(firstSmears),
      "pickedSmearPx": median(pickedSmears)
    ]
  }

  /// How far the picture moved across the sensor while the shutter was open, in pixels.
  private static func smearPixels(of frame: ARFrame, linearSpeed: Float, angularSpeed: Float) -> Float {
    let shutter = Float(max(0, min(0.1, frame.camera.exposureDuration)))
    return shutter * (angularSpeed + linearSpeed / typicalDistanceM) * frame.camera.intrinsics.columns.0.x
  }

  /// Strength of fine brightness steps, measured on a sparse grid. Only comparable between frames of the same view.
  private static func sharpness(of image: CVPixelBuffer) -> Float {
    guard CVPixelBufferGetPlaneCount(image) > 0,
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return 0 }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddressOfPlane(image, 0) else { return 0 }
    let luma = base.assumingMemoryBound(to: UInt8.self)
    let rowBytes = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    let width = CVPixelBufferGetWidthOfPlane(image, 0)
    let height = CVPixelBufferGetHeightOfPlane(image, 0)
    guard width > 64, height > 64 else { return 0 }

    // Sums of 2 x 2 pixels, so that camera noise counts for less
    func block(_ offset: Int) -> Int {
      return Int(luma[offset]) + Int(luma[offset + 1]) + Int(luma[offset + rowBytes]) + Int(luma[offset + rowBytes + 1])
    }
    var sum = 0
    var count = 0
    for y in stride(from: 8, to: height - 8, by: 6) {
      for x in stride(from: 8, to: width - 8, by: 6) {
        let offset = y * rowBytes + x
        let here = block(offset)
        let across = block(offset + 2) - here
        let down = block(offset + 2 * rowBytes) - here
        sum += across * across + down * down
        count += 1
      }
    }
    return count > 0 ? Float(sum) / Float(count) : 0
  }
}
