import ExpoModulesCore
import UIKit
import ARKit
import SceneKit
import simd

#if canImport(RoomPlan) && !targetEnvironment(simulator)
import RoomPlan
#endif

/// Events and preview-grid counts collected since the previous `coverageTimeline` row.
private struct CoverageSecond {
  var kfSpeedBlocked = 0
  var kfDuplicate = 0
  var kfRejectedDense = 0
  var kfCalFailed = 0
  var depthOnlySpeedBlocked = 0
  var depthOnlyDuplicate = 0
  var depthOnlyCalFailed = 0
  var poseAlreadyCaptured = 0
  var acceptedCalErrors: [Float] = []
  var live = LiveCoverageCounters()
}

private enum ScanHint {
  case tooClose
  case tooFar
  /// Most of the view is light blue and waits for a photo, or for a second angle.
  case needsPhoto
  case needsAngle
  /// The current view is already saved. `turn` points at a direction without eye-level photos, if there is one.
  case alreadySeen(turn: ScanTurn?)
  case missingDirection(ScanTurn)
}

private enum ScanTurn {
  case here
  case left
  case right
  case around

  var instruction: String {
    switch self {
    case .here: return "Hold the phone level and face this side"
    case .left: return "Turn left and hold the phone level"
    case .right: return "Turn right and hold the phone level"
    case .around: return "Turn around and hold the phone level"
    }
  }
}

private final class CaptureAuditTracker {
  private static let coverageTimelineSchema = [
    "tSec", "tris", "liveCells", "kfs", "depthOnly",
    "kfSpeed", "kfDup", "kfDense", "kfCalFail",
    "doSpeed", "doDup", "doCalFail", "poseSeen",
    "calMed", "calLast", "sector",
    "gridCells", "revealed", "covered", "partBlue", "noCapture",
    "range", "jump", "edge", "grazing", "cap",
    "needPhoto", "needAngle"
  ]
  private static let maxCoverageRows = 300

  private let lock = NSLock()
  private var sessionStartTimestamp: TimeInterval = 0
  private var lastTrajectorySampleAt: TimeInterval = 0
  private var startPosXZ: SIMD2<Float>? = nil
  private var prevWalkPosXZ: SIMD2<Float>? = nil
  private var lastWalkSampleAt: TimeInterval = 0
  private var lastFrameAt: TimeInterval = 0
  private var walkDistanceM: Float = 0
  private var walkRadiusM: Float = 0

  private var totalARFrames: Int = 0
  private var normalFrames: Int = 0
  private var limitedFrames: Int = 0
  private var unavailableFrames: Int = 0

  private var speedSamples: Int = 0
  private var sumLinSpeed: Float = 0
  private var sumAngSpeedDeg: Float = 0
  private var maxLinSpeed: Float = 0
  private var maxAngSpeedDeg: Float = 0

  private var depthGateSkippedNotReady: Int = 0
  private var depthGateSkippedBusy: Int = 0
  private var depthDispatchAttempts: Int = 0
  private var kfWantedCount: Int = 0
  private var kfBlockedBySpeed: Int = 0
  private var kfDispatched: Int = 0
  private var kfCalFailed: Int = 0
  private var kfHighCalError: Int = 0
  private var kfAdded: Int = 0
  private var kfUpgraded: Int = 0
  private var kfDuplicate: Int = 0
  private var kfReplaced: Int = 0
  private var kfRejectedDense: Int = 0
  private var kfBlank: Int = 0

  private var depthOnlyDispatched: Int = 0
  private var depthOnlyCalFailed: Int = 0
  private var depthOnlyHighCalError: Int = 0
  private var depthOnlyAdded: Int = 0
  private var depthOnlyDuplicate: Int = 0

  private var calErrors: [Float] = []
  private var yawPitchVisited = [Int](repeating: 0, count: 36)
  private var yawPitchKeyframes = [Int](repeating: 0, count: 36)
  private var trajectory: [[Double]] = []
  private var pendingEventCode: Int = 0
  private var latestKfCount: Int = 0

  private var coverageTimeline: [[Double]] = []
  private var coverageSecond = CoverageSecond()
  private var lastCoverageRowAt: TimeInterval = 0
  private var latestDepthOnlyCount: Int = 0
  private var latestLiveTriangles: Int = 0
  private var latestLiveCells: Int = 0
  private var latestCalError: Float = -1
  private var latestGridSector: Int = -1
  private var sectorGridCells = [Int](repeating: 0, count: 36)
  private var sectorClearedCells = [Int](repeating: 0, count: 36)
  private var sectorLastClearedPct = [Int](repeating: -1, count: 36)

  // Live hints: smoothed share of the view that is too close or too far, and when a new view was last wanted.
  private var nearShare: Float = 0
  private var farShare: Float = 0
  private var needsPhotoShare: Float = 0
  private var needsAngleShare: Float = 0
  private var lastNewViewAt: TimeInterval = 0

  // Where the first seconds go, on the `trajectory` clock
  private var firstTrackedAt: TimeInterval = 0
  private var firstDepthAt: TimeInterval = 0
  private var firstSavedAt: TimeInterval = 0
  private var limitedReasonFrames: [String: Int] = [:]

  func reset() {
    lock.lock()
    defer { lock.unlock() }
    sessionStartTimestamp = 0
    lastTrajectorySampleAt = 0
    startPosXZ = nil
    prevWalkPosXZ = nil
    lastWalkSampleAt = 0
    lastFrameAt = 0
    walkDistanceM = 0
    walkRadiusM = 0
    totalARFrames = 0
    normalFrames = 0
    limitedFrames = 0
    unavailableFrames = 0
    speedSamples = 0
    sumLinSpeed = 0
    sumAngSpeedDeg = 0
    maxLinSpeed = 0
    maxAngSpeedDeg = 0
    depthGateSkippedNotReady = 0
    depthGateSkippedBusy = 0
    depthDispatchAttempts = 0
    kfWantedCount = 0
    kfBlockedBySpeed = 0
    kfDispatched = 0
    kfCalFailed = 0
    kfHighCalError = 0
    kfAdded = 0
    kfUpgraded = 0
    kfDuplicate = 0
    kfReplaced = 0
    kfRejectedDense = 0
    kfBlank = 0
    depthOnlyDispatched = 0
    depthOnlyCalFailed = 0
    depthOnlyHighCalError = 0
    depthOnlyAdded = 0
    depthOnlyDuplicate = 0
    calErrors.removeAll(keepingCapacity: true)
    yawPitchVisited = [Int](repeating: 0, count: 36)
    yawPitchKeyframes = [Int](repeating: 0, count: 36)
    trajectory.removeAll(keepingCapacity: true)
    pendingEventCode = 0
    latestKfCount = 0
    coverageTimeline.removeAll(keepingCapacity: true)
    coverageSecond = CoverageSecond()
    lastCoverageRowAt = 0
    latestDepthOnlyCount = 0
    latestLiveTriangles = 0
    latestLiveCells = 0
    latestCalError = -1
    latestGridSector = -1
    sectorGridCells = [Int](repeating: 0, count: 36)
    sectorClearedCells = [Int](repeating: 0, count: 36)
    sectorLastClearedPct = [Int](repeating: -1, count: 36)
    nearShare = 0
    farShare = 0
    needsPhotoShare = 0
    needsAngleShare = 0
    lastNewViewAt = 0
    firstTrackedAt = 0
    firstDepthAt = 0
    firstSavedAt = 0
    limitedReasonFrames.removeAll()
  }

  private static func sectorIndex(for camFwd: SIMD3<Float>) -> Int {
    let yawRad = atan2(camFwd.x, -camFwd.z)
    var yawNorm = yawRad / (2.0 * .pi)
    if yawNorm < 0 { yawNorm += 1.0 }
    let yawBin = max(0, min(11, Int(floor(yawNorm * 12.0))))
    let pitchDeg = asin(max(-1.0, min(1.0, camFwd.y))) * 180.0 / .pi
    let pitchBand: Int
    if pitchDeg < -15.0 {
      pitchBand = 0
    } else if pitchDeg <= 15.0 {
      pitchBand = 1
    } else {
      pitchBand = 2
    }
    return pitchBand * 12 + yawBin
  }

  private static func round2(_ v: Double) -> Double {
    v.isFinite ? (Double((v * 100.0).rounded()) / 100.0) : 0.0
  }

  private static func round3(_ v: Double) -> Double {
    v.isFinite ? (Double((v * 1000.0).rounded()) / 1000.0) : 0.0
  }

  func setKeyframeCount(_ count: Int) {
    lock.lock()
    latestKfCount = count
    lock.unlock()
  }

  func currentKeyframeCount() -> Int {
    lock.lock()
    defer { lock.unlock() }
    return latestKfCount
  }

  func currentWalkRadiusM() -> Float {
    lock.lock()
    defer { lock.unlock() }
    return walkRadiusM
  }

  /// What the person should do differently right now, or nil if the scan is going fine.
  func currentHint(camFwd: SIMD3<Float>) -> ScanHint? {
    lock.lock()
    defer { lock.unlock() }
    if nearShare > 0.60 { return .tooClose }
    if farShare > 0.50 { return .tooFar }
    if needsPhotoShare + needsAngleShare > 0.40 {
      return needsPhotoShare >= needsAngleShare ? .needsPhoto : .needsAngle
    }
    guard latestKfCount >= 12 else { return nil }
    let turn = turnToMissingDirection(camFwd: camFwd)
    if lastNewViewAt > 0 && lastFrameAt - lastNewViewAt >= 3.0 {
      return .alreadySeen(turn: turn)
    }
    if latestKfCount >= 24, let turn = turn {
      return .missingDirection(turn)
    }
    return nil
  }

  /// Nearest direction without eye-level photos. One empty 30 degree bin is covered by its neighbours' photos,
  /// so only two or more empty bins side by side count. Caller must hold `lock`.
  private func turnToMissingDirection(camFwd: SIMD3<Float>) -> ScanTurn? {
    let levelPhotos = Array(yawPitchKeyframes[12..<24])
    let yawDeg = atan2(camFwd.x, -camFwd.z) * 180.0 / .pi
    var nearest: Float? = nil
    for bin in 0..<12 where levelPhotos[bin] == 0 {
      guard levelPhotos[(bin + 1) % 12] == 0 || levelPhotos[(bin + 11) % 12] == 0 else { continue }
      var diff = (Float(bin) + 0.5) * 30.0 - yawDeg
      while diff > 180.0 { diff -= 360.0 }
      while diff < -180.0 { diff += 360.0 }
      if abs(diff) < abs(nearest ?? 999.0) { nearest = diff }
    }
    guard let diff = nearest else { return nil }
    if abs(diff) <= 20.0 { return .here }
    if abs(diff) >= 135.0 { return .around }
    return diff > 0 ? .right : .left
  }

  /// Seconds on the `trajectory` / `coverageTimeline` clock, or nil before the first frame.
  func secondsSinceStart(at timestamp: TimeInterval) -> Double? {
    lock.lock()
    defer { lock.unlock() }
    guard sessionStartTimestamp > 0 else { return nil }
    return Self.round2(timestamp - sessionStartTimestamp)
  }

  func recordLiveCoverage(
    _ counters: LiveCoverageCounters,
    camFwd: SIMD3<Float>,
    liveTriangles: Int,
    liveCells: Int,
    depthOnlyCount: Int
  ) {
    lock.lock()
    defer { lock.unlock() }
    latestLiveTriangles = liveTriangles
    latestLiveCells = liveCells
    latestDepthOnlyCount = depthOnlyCount
    guard counters.cells > 0 else { return }

    if counters.depthSamples > 0 {
      let samples = Float(counters.depthSamples)
      nearShare = nearShare * 0.6 + (Float(counters.nearSamples) / samples) * 0.4
      farShare = farShare * 0.6 + (Float(counters.farSamples) / samples) * 0.4
    }

    let cells = Float(counters.cells)
    needsPhotoShare = needsPhotoShare * 0.6 + (Float(counters.needsPhoto) / cells) * 0.4
    needsAngleShare = needsAngleShare * 0.6 + (Float(counters.needsAngle) / cells) * 0.4

    coverageSecond.live.cells += counters.cells
    coverageSecond.live.revealed += counters.revealed
    coverageSecond.live.alreadyCovered += counters.alreadyCovered
    coverageSecond.live.partlyCovered += counters.partlyCovered
    coverageSecond.live.notCaptured += counters.notCaptured
    coverageSecond.live.depthRange += counters.depthRange
    coverageSecond.live.depthJump += counters.depthJump
    coverageSecond.live.longEdge += counters.longEdge
    coverageSecond.live.grazing += counters.grazing
    coverageSecond.live.triangleCap += counters.triangleCap
    coverageSecond.live.needsPhoto += counters.needsPhoto
    coverageSecond.live.needsAngle += counters.needsAngle

    let sec = Self.sectorIndex(for: camFwd)
    let cleared = counters.revealed + counters.alreadyCovered
    latestGridSector = sec
    sectorGridCells[sec] += counters.cells
    sectorClearedCells[sec] += cleared
    sectorLastClearedPct[sec] = (cleared * 100) / counters.cells
  }

  /// Caller must hold `lock`.
  private func appendCoverageRow(at timestamp: TimeInterval) {
    lastCoverageRowAt = timestamp
    let s = coverageSecond
    coverageSecond = CoverageSecond()
    guard coverageTimeline.count < Self.maxCoverageRows else { return }
    let sortedErrors = s.acceptedCalErrors.sorted()
    let medianError = sortedErrors.isEmpty ? -1.0 : Self.round3(Double(sortedErrors[sortedErrors.count / 2]))

    var row: [Double] = [Self.round2(max(0.0, timestamp - sessionStartTimestamp))]
    let gauges: [Int] = [latestLiveTriangles, latestLiveCells, latestKfCount, latestDepthOnlyCount]
    let rejects: [Int] = [
      s.kfSpeedBlocked, s.kfDuplicate, s.kfRejectedDense, s.kfCalFailed,
      s.depthOnlySpeedBlocked, s.depthOnlyDuplicate, s.depthOnlyCalFailed, s.poseAlreadyCaptured
    ]
    let live: [Int] = [
      latestGridSector,
      s.live.cells, s.live.revealed, s.live.alreadyCovered, s.live.partlyCovered, s.live.notCaptured,
      s.live.depthRange, s.live.depthJump, s.live.longEdge, s.live.grazing, s.live.triangleCap,
      s.live.needsPhoto, s.live.needsAngle
    ]
    row.append(contentsOf: gauges.map { Double($0) })
    row.append(contentsOf: rejects.map { Double($0) })
    row.append(medianError)
    row.append(Self.round3(Double(latestCalError)))
    row.append(contentsOf: live.map { Double($0) })
    coverageTimeline.append(row)
    latestGridSector = -1
  }

  func recordFrame(
    timestamp: TimeInterval,
    camPos: SIMD3<Float>,
    camFwd: SIMD3<Float>,
    trackingStr: String,
    limitedReason: String?,
    linSpeed: Float?,
    angSpeedRad: Float?,
    exposureStops: Double?
  ) {
    lock.lock()
    defer { lock.unlock() }

    if sessionStartTimestamp == 0 {
      sessionStartTimestamp = timestamp
      lastCoverageRowAt = timestamp
    }
    lastFrameAt = timestamp
    totalARFrames += 1
    switch trackingStr {
    case "normal":
      normalFrames += 1
    case "limited":
      limitedFrames += 1
    default:
      unavailableFrames += 1
    }

    if let reason = limitedReason {
      limitedReasonFrames[reason, default: 0] += 1
    }

    if trackingStr == "normal" {
      if firstTrackedAt == 0 { firstTrackedAt = timestamp }
      let posXZ = SIMD2<Float>(camPos.x, camPos.z)
      if let sPos = startPosXZ, let pPos = prevWalkPosXZ {
        let rDist = simd_distance(posXZ, sPos)
        if rDist > walkRadiusM && rDist < 30.0 {
          walkRadiusM = rDist
        }
        // Sampled at 2 Hz: single-frame steps are only millimetres. Movement under 5 cm stays pending
        // (hand shake), and a jump of 1.5 m or more is a tracking relocalization, not walking.
        if timestamp - lastWalkSampleAt >= 0.5 {
          lastWalkSampleAt = timestamp
          let step = simd_distance(posXZ, pPos)
          if step >= 0.05 {
            if step < 1.5 {
              walkDistanceM += step
            }
            prevWalkPosXZ = posXZ
          }
        }
      } else {
        startPosXZ = posXZ
        prevWalkPosXZ = posXZ
        lastWalkSampleAt = timestamp
      }

      if let ls = linSpeed, let ar = angSpeedRad, ls.isFinite, ar.isFinite {
        let angDeg = ar * 180.0 / .pi
        speedSamples += 1
        sumLinSpeed += ls
        sumAngSpeedDeg += angDeg
        if ls > maxLinSpeed { maxLinSpeed = ls }
        if angDeg > maxAngSpeedDeg { maxAngSpeedDeg = angDeg }
      }

      let sec = Self.sectorIndex(for: camFwd)
      yawPitchVisited[sec] += 1
    }

    if timestamp - lastTrajectorySampleAt >= 0.5 && trajectory.count < 240 {
      lastTrajectorySampleAt = timestamp
      let tSec = Self.round2(max(0.0, timestamp - sessionStartTimestamp))
      let yawDeg = Self.round2(Double(atan2(camFwd.x, -camFwd.z) * 180.0 / .pi))
      let pitchDeg = Self.round2(Double(asin(max(-1.0, min(1.0, camFwd.y))) * 180.0 / .pi))
      let lin = Self.round2(Double(linSpeed ?? 0))
      let ang = Self.round2(Double((angSpeedRad ?? 0) * 180.0 / .pi))
      let trackCode: Double = trackingStr == "normal" ? 1.0 : (trackingStr == "limited" ? 0.0 : -1.0)
      trajectory.append([
        tSec,
        Self.round3(Double(camPos.x)),
        Self.round3(Double(camPos.y)),
        Self.round3(Double(camPos.z)),
        yawDeg,
        pitchDeg,
        lin,
        ang,
        trackCode,
        Double(latestKfCount),
        Double(pendingEventCode),
        Self.round2(exposureStops ?? 0)
      ])
      pendingEventCode = 0
    }

    if timestamp - lastCoverageRowAt >= 1.0 {
      appendCoverageRow(at: timestamp)
    }
  }

  func recordDepthGate(notReady: Bool, busy: Bool) {
    lock.lock()
    defer { lock.unlock() }
    if notReady { depthGateSkippedNotReady += 1 }
    if busy { depthGateSkippedBusy += 1 }
  }

  func recordDepthDispatch(
    kfWantedNow: Bool,
    isSteadyForKf: Bool,
    depthWantedNow: Bool,
    isSteadyForDepth: Bool,
    captureKf: Bool,
    captureDepthOnly: Bool
  ) {
    lock.lock()
    defer { lock.unlock() }
    depthDispatchAttempts += 1
    if !captureKf && depthWantedNow && !isSteadyForDepth {
      coverageSecond.depthOnlySpeedBlocked += 1
    }
    if !kfWantedNow && !depthWantedNow {
      coverageSecond.poseAlreadyCaptured += 1
    } else {
      lastNewViewAt = lastFrameAt
    }
    if kfWantedNow {
      kfWantedCount += 1
      if !isSteadyForKf {
        kfBlockedBySpeed += 1
        coverageSecond.kfSpeedBlocked += 1
        if pendingEventCode == 0 {
          pendingEventCode = 2
        }
      }
    }
    if captureKf { kfDispatched += 1 }
    if captureDepthOnly { depthOnlyDispatched += 1 }
  }

  func recordBatchFailed(captureKf: Bool, captureDepthOnly: Bool) {
    lock.lock()
    defer { lock.unlock() }
    if captureKf {
      kfCalFailed += 1
      coverageSecond.kfCalFailed += 1
      if pendingEventCode == 0 { pendingEventCode = 4 }
    }
    if captureDepthOnly {
      depthOnlyCalFailed += 1
      coverageSecond.depthOnlyCalFailed += 1
    }
  }

  func recordBatchResult(
    calError: Float,
    camFwd: SIMD3<Float>,
    kfOutcome: String?,
    depthOnlyOutcome: String?
  ) {
    lock.lock()
    defer { lock.unlock() }

    if firstDepthAt == 0 { firstDepthAt = lastFrameAt }
    if calError.isFinite && calErrors.count < 400 {
      calErrors.append(calError)
    }
    if calError.isFinite {
      latestCalError = calError
      let saved: Set<String> = ["added", "upgraded", "replaced"]
      let keptFrame = kfOutcome.map { saved.contains($0) } ?? false
      let keptDepth = depthOnlyOutcome.map { saved.contains($0) } ?? false
      if keptFrame || keptDepth {
        if firstSavedAt == 0 { firstSavedAt = lastFrameAt }
        coverageSecond.acceptedCalErrors.append(calError)
      }
    }

    let sec = Self.sectorIndex(for: camFwd)
    if let outcome = kfOutcome {
      switch outcome {
      case "added":
        kfAdded += 1
        yawPitchKeyframes[sec] += 1
        pendingEventCode = 1
      case "upgraded":
        kfUpgraded += 1
        yawPitchKeyframes[sec] += 1
        pendingEventCode = 1
      case "replaced":
        kfReplaced += 1
        yawPitchKeyframes[sec] += 1
        pendingEventCode = 1
      case "duplicate":
        kfDuplicate += 1
        coverageSecond.kfDuplicate += 1
      case "rejected_dense":
        kfRejectedDense += 1
        coverageSecond.kfRejectedDense += 1
      case "blank":
        kfBlank += 1
        // Its depth went to the depth-only frames
        if pendingEventCode == 0 { pendingEventCode = 3 }
      case "high_cal_error", "jpeg_encode_failed":
        kfHighCalError += 1
        coverageSecond.kfCalFailed += 1
        if pendingEventCode == 0 { pendingEventCode = 4 }
      default:
        break
      }
    }

    if let dOutcome = depthOnlyOutcome {
      switch dOutcome {
      case "added", "upgraded", "replaced":
        depthOnlyAdded += 1
        if pendingEventCode == 0 { pendingEventCode = 3 }
      case "duplicate", "rejected_dense":
        depthOnlyDuplicate += 1
        coverageSecond.depthOnlyDuplicate += 1
      case "high_cal_error":
        depthOnlyHighCalError += 1
        coverageSecond.depthOnlyCalFailed += 1
      default:
        break
      }
    }
  }

  func exportDictionary(
    finalKeyframes: Int,
    finalDepthOnly: Int,
    depthFramesProcessed: Int,
    liveTriangles: Int
  ) -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }

    let durationSec = sessionStartTimestamp > 0 && lastFrameAt >= sessionStartTimestamp
      ? Self.round2(lastFrameAt - sessionStartTimestamp)
      : 0.0
    if sessionStartTimestamp > 0 && lastFrameAt > lastCoverageRowAt {
      appendCoverageRow(at: lastFrameAt)
    }
    let avgLin = speedSamples > 0 ? Self.round2(Double(sumLinSpeed / Float(speedSamples))) : 0.0
    let avgAng = speedSamples > 0 ? Self.round2(Double(sumAngSpeedDeg / Float(speedSamples))) : 0.0

    var p50Err = 0.0
    var p90Err = 0.0
    var maxErr = 0.0
    if !calErrors.isEmpty {
      let sorted = calErrors.sorted()
      p50Err = Self.round3(Double(sorted[sorted.count / 2]))
      p90Err = Self.round3(Double(sorted[min(sorted.count - 1, (sorted.count * 9) / 10)]))
      maxErr = Self.round3(Double(sorted.last ?? 0))
    }

    func startupSecond(_ timestamp: TimeInterval) -> Double {
      return timestamp > 0 ? Self.round2(timestamp - sessionStartTimestamp) : -1.0
    }

    var blindVisitedSectors = 0
    for i in 0..<36 {
      if yawPitchVisited[i] >= 15 && yawPitchKeyframes[i] == 0 {
        blindVisitedSectors += 1
      }
    }

    return [
      "version": 2,
      "durationSec": durationSec,
      "walkDistanceM": Self.round2(Double(walkDistanceM)),
      "walkRadiusM": Self.round2(Double(walkRadiusM)),
      "frames": [
        "total": totalARFrames,
        "normal": normalFrames,
        "limited": limitedFrames,
        "unavailable": unavailableFrames
      ],
      "startup": [
        "trackingSec": startupSecond(firstTrackedAt),
        "firstDepthSec": startupSecond(firstDepthAt),
        "firstSavedSec": startupSecond(firstSavedAt),
        "limitedReasonFrames": limitedReasonFrames
      ] as [String: Any],
      "motion": [
        "avgLinearMps": avgLin,
        "maxLinearMps": Self.round2(Double(maxLinSpeed)),
        "avgAngularDps": avgAng,
        "maxAngularDps": Self.round2(Double(maxAngSpeedDeg)),
        "kfBlockedBySpeed": kfBlockedBySpeed
      ],
      "pipeline": [
        "depthGateNotReady": depthGateSkippedNotReady,
        "depthGateBusy": depthGateSkippedBusy,
        "depthDispatched": depthDispatchAttempts,
        "depthFramesProcessed": depthFramesProcessed,
        "kfWanted": kfWantedCount,
        "kfDispatched": kfDispatched,
        "kfCalFailed": kfCalFailed,
        "kfHighCalError": kfHighCalError,
        "kfAdded": kfAdded,
        "kfUpgraded": kfUpgraded,
        "kfDuplicate": kfDuplicate,
        "kfReplaced": kfReplaced,
        "kfRejectedDense": kfRejectedDense,
        "kfBlank": kfBlank,
        "depthOnlyDispatched": depthOnlyDispatched,
        "depthOnlyCalFailed": depthOnlyCalFailed,
        "depthOnlyHighCalError": depthOnlyHighCalError,
        "depthOnlyAdded": depthOnlyAdded,
        "depthOnlyDuplicate": depthOnlyDuplicate,
        "finalKeyframes": finalKeyframes,
        "finalDepthOnly": finalDepthOnly,
        "liveTriangles": liveTriangles
      ],
      "calibrationError": [
        "count": calErrors.count,
        "p50": p50Err,
        "p90": p90Err,
        "max": maxErr
      ],
      "coverageGrid": [
        "yawBins": 12,
        "pitchBands": ["down", "level", "up"],
        "visited": yawPitchVisited,
        "keyframes": yawPitchKeyframes,
        "blindVisitedSectors": blindVisitedSectors
      ],
      "liveSectors": [
        "gridCells": sectorGridCells,
        "clearedCells": sectorClearedCells,
        "lastClearedPct": sectorLastClearedPct
      ],
      "liveTriangleCap": RoomReconstructor.maxLiveTriangles,
      "coverageTimelineSchema": Self.coverageTimelineSchema,
      "coverageTimeline": coverageTimeline,
      "trajectorySchema": ["tSec", "x", "y", "z", "yawDeg", "pitchDeg", "linMps", "angDps", "track", "kfs", "evt", "stops"],
      "trajectory": trajectory
    ]
  }
}

public class ScanSpaceARView: ExpoView, ARSCNViewDelegate, ARSessionDelegate {
  let onTelemetry = EventDispatcher()
  let onRoomCaptured = EventDispatcher()
  let onError = EventDispatcher()

  private var requestedMode: String = "auto"
  private var activeMode: String = "arkit-autoscan"
  private var isRunning: Bool = false
  private var currentPhase: String = "corners"

  // Shared ARKit scene view (used by both arkit-autoscan and arkit-measure)
  private var arSceneView: ARSCNView?
  private var lastTelemetryAt: TimeInterval = 0
  private var lastDepthAt: TimeInterval = 0
  private var latestCameraY: Float = 0.0
  /// Set once a piece's chest round is done; stays until the phone goes down to waist height
  private var waistRoundWanted = false
  /// A tall piece against a wall (shelf, cabinet) still wanting close photos: asked once, the banner stays until its
  /// front has close photos from two directions, or a minute has passed
  private var closeTargetCenter: SIMD2<Float>?
  private var closeTargetSince: TimeInterval = 0
  // Furniture prompts stay light: each piece is asked about for at most promptPerPieceS, the waist round once, and all
  // furniture prompts together for at most promptTotalS. Finish is never held back by them.
  private static let promptPerPieceS: TimeInterval = 15
  private static let promptTotalS: TimeInterval = 60
  private static let waistBannerS: TimeInterval = 12
  private var promptTimeByPiece: [SIMD2<Float>: TimeInterval] = [:]
  private var promptTotalTime: TimeInterval = 0
  private var promptLastTick: TimeInterval = 0
  private var waistBannerShownAt: TimeInterval = 0
  private var closeAskedCenters: [SIMD2<Float>] = []

  // Tier 2A: ARKit + CoreML Neural Depth + SLAM Auto-Scan state
  private let depthEstimator = NeuralDepthEstimator.shared
  private let reconstructor = RoomReconstructor()
  private let captureAudit = CaptureAuditTracker()
  private let depthQueue = DispatchQueue(label: "com.anchorhardware.scanspace.depth", qos: .userInitiated)
  private let reconQueue = DispatchQueue(label: "com.anchorhardware.scanspace.recon", qos: .userInitiated)
  private let anchorLock = NSLock()
  private var cachedPlanesForDepth: [PlaneAnchorSnapshot] = []
  private var cachedAnchorsForDepth: [SIMD3<Float>] = []
  private var wantKeyframeForDepth: Bool = true
  private var wantDepthFrameForDepth: Bool = true
  private var inFlightKeyframeCapture: Bool = false
  private var inFlightDepthOnlyCapture: Bool = false
  private var scannedMaskNode: SCNNode?
  private var unscannedVeilNode: SCNNode?
  private var scannedWireNode: SCNNode?
  private var roomPreviewNode: SCNNode?
  private var isReconstructingFrame = false
  private var isFinishingScan = false
  private var sessionGeneration: Int = 0
  private var prevFrameCamPos: SIMD3<Float>? = nil
  private var prevFrameCamFwd: SIMD3<Float>? = nil
  private var prevFrameTimestamp: TimeInterval = 0
  private var latestFrameTimestamp: TimeInterval = 0
  private var recentTooFastUntil: TimeInterval = 0
  private var lastLiveResetToken: Int = -1
  private var isDebugRecordingEnabled = false
  private var debugRecorder: DebugScreenRecorder?
  private let cameraLock = CameraExposureLock()
  private var warmStart: [String: Any] = ["used": false]
  private let photoPicker = SharpestFramePicker()
  private let orbitTracker = FurnitureOrbitTracker()
  private let geometryPhotos = GeometryPhotoRecorder()
  private var seenMaskNode: SCNNode?
  private var lightVeilNode: SCNNode?
  /// Counts as see-through, so it is drawn in the same pass as the veils and `renderingOrder` decides between them.
  private lazy var seenMaskMaterial: SCNMaterial = {
    let mat = SCNMaterial()
    mat.diffuse.contents = UIColor.white
    mat.transparency = 0.5
    mat.colorBufferWriteMask = []
    mat.writesToDepthBuffer = true
    mat.readsFromDepthBuffer = true
    mat.isDoubleSided = true
    mat.lightingModel = .constant
    return mat
  }()
  private lazy var liveMaskMaterial: SCNMaterial = {
    let mat = SCNMaterial()
    mat.diffuse.contents = UIColor.white
    mat.colorBufferWriteMask = []
    mat.writesToDepthBuffer = true
    mat.readsFromDepthBuffer = true
    mat.isDoubleSided = true
    mat.lightingModel = .constant
    return mat
  }()
  private lazy var liveWireMaterial: SCNMaterial = {
    let mat = SCNMaterial()
    mat.diffuse.contents = UIColor(white: 1.0, alpha: 0.72)
    mat.isDoubleSided = true
    mat.lightingModel = .constant
    mat.readsFromDepthBuffer = true
    mat.writesToDepthBuffer = false
    return mat
  }()

  // Tier 2B: ARKit 6-DoF SLAM Tap-to-Measure state (precision corner fallback)
  private var reticleNode: SCNNode?
  private var ceilingGuideNode: SCNNode?
  private var cornerPoints: [SIMD3<Float>] = []
  private var cornerNodes: [SCNNode] = []
  private var segmentNodes: [SCNNode] = []
  private var wallPreviewNodes: [SCNNode] = []
  private var detectedFloorY: Float? = nil
  private var latestFloorHit: SIMD3<Float>? = nil
  private var latestDistanceMeters: Double = 0
  private var measuredCeilingHeight: Double = 2.7
  private var liveCeilingHeight: Double = 2.7

  #if canImport(RoomPlan) && !targetEnvironment(simulator)
  private var roomCaptureViewObj: AnyObject?
  private var roomPlanDelegateObj: AnyObject?
  #endif

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .black
    clipsToBounds = true
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    arSceneView?.frame = bounds
    #if canImport(RoomPlan) && !targetEnvironment(simulator)
    if #available(iOS 16.0, *), let rcView = roomCaptureViewObj as? RoomCaptureView {
      rcView.frame = bounds
    }
    #endif
  }

  public override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil {
      stopAllSessions()
    }
  }

  func setScanMode(_ mode: String) {
    guard requestedMode != mode else { return }
    requestedMode = mode
    if isRunning {
      stopAllSessions()
      startSession()
    }
  }

  func setActive(_ active: Bool) {
    if active && !isRunning {
      isRunning = true
      startSession()
    } else if !active && isRunning {
      isRunning = false
      stopAllSessions()
    }
  }

  /// Test builds only; JS never sets this unless EXPO_PUBLIC_SCAN_DEBUG_RECORDING=1 at build time.
  func setDebugRecording(_ enabled: Bool) {
    isDebugRecordingEnabled = enabled
    if enabled {
      startDebugRecorderIfNeeded()
    } else {
      stopDebugRecorder()
    }
  }

  private func startDebugRecorderIfNeeded() {
    guard isDebugRecordingEnabled, debugRecorder == nil,
          activeMode == "arkit-autoscan", let sceneView = arSceneView else { return }
    debugRecorder = DebugScreenRecorder(sceneView: sceneView)
  }

  private func stopDebugRecorder() {
    debugRecorder?.cancel()
    debugRecorder = nil
  }

  func setPhase(_ phase: String) {
    currentPhase = phase
    if activeMode == "arkit-measure" {
      ceilingGuideNode?.isHidden = (phase != "ceiling")
      reticleNode?.isHidden = (phase != "corners")
    }
  }

  private func resolveEffectiveMode() -> String {
    #if targetEnvironment(simulator)
    return "unsupported"
    #else
    var hasRoomPlan = false
    #if canImport(RoomPlan)
    if #available(iOS 16.0, *) {
      hasRoomPlan = RoomCaptureSession.isSupported
    }
    #endif
    if requestedMode == "roomplan" && hasRoomPlan {
      return "roomplan"
    }
    if requestedMode == "arkit-autoscan" {
      return ARWorldTrackingConfiguration.isSupported ? "arkit-autoscan" : "unsupported"
    }
    if requestedMode == "arkit-measure" {
      return ARWorldTrackingConfiguration.isSupported ? "arkit-measure" : "unsupported"
    }
    // "auto": RoomPlan on LiDAR Pro iPhones, ARKit Live Surface Auto-Scan on ALL non-LiDAR iPhones (e.g. iPhone 14)
    if hasRoomPlan {
      return "roomplan"
    }
    return ARWorldTrackingConfiguration.isSupported ? "arkit-autoscan" : "unsupported"
    #endif
  }

  private func startSession() {
    let mode = resolveEffectiveMode()
    activeMode = mode
    if mode != "arkit-autoscan" {
      WarmTrackingSession.shared.stop()
    }

    if mode == "unsupported" {
      onError(["message": "ARKit world tracking is not available on this device or simulator."])
      return
    }

    if mode == "roomplan" {
      startRoomPlanSession()
    } else if mode == "arkit-autoscan" {
      startARKitAutoScanSession()
    } else {
      startARKitMeasureSession()
    }
  }

  private func bumpSessionGeneration() -> Int {
    anchorLock.lock()
    sessionGeneration += 1
    let gen = sessionGeneration
    anchorLock.unlock()
    return gen
  }

  private func currentSessionGeneration() -> Int {
    anchorLock.lock()
    let gen = sessionGeneration
    anchorLock.unlock()
    return gen
  }

  private func stopAllSessions() {
    _ = bumpSessionGeneration()
    stopDebugRecorder()
    arSceneView?.session.pause()
    arSceneView?.removeFromSuperview()
    arSceneView = nil
    reticleNode = nil
    ceilingGuideNode = nil
    scannedMaskNode = nil
    unscannedVeilNode?.removeFromParentNode()
    unscannedVeilNode = nil
    lightVeilNode?.removeFromParentNode()
    lightVeilNode = nil
    seenMaskNode = nil
    cameraLock.stop()
    photoPicker.cancel()
    scannedWireNode = nil
    roomPreviewNode = nil
    isReconstructingFrame = false
    isFinishingScan = false
    prevFrameCamPos = nil
    prevFrameCamFwd = nil
    prevFrameTimestamp = 0
    latestFrameTimestamp = 0
    recentTooFastUntil = 0
    waistRoundWanted = false
    closeTargetCenter = nil
    promptTimeByPiece = [:]
    promptTotalTime = 0
    promptLastTick = 0
    waistBannerShownAt = 0
    closeAskedCenters = []
    lastLiveResetToken = -1
    depthEstimator.resetSessionFlag()
    captureAudit.reset()

    anchorLock.lock()
    cachedPlanesForDepth.removeAll()
    cachedAnchorsForDepth.removeAll()
    wantKeyframeForDepth = true
    wantDepthFrameForDepth = true
    inFlightKeyframeCapture = false
    inFlightDepthOnlyCapture = false
    anchorLock.unlock()

    reconQueue.async { [weak self] in
      self?.reconstructor.reset()
    }

    #if canImport(RoomPlan) && !targetEnvironment(simulator)
    if #available(iOS 16.0, *), let rcView = roomCaptureViewObj as? RoomCaptureView {
      rcView.captureSession.stop()
      rcView.removeFromSuperview()
    }
    roomCaptureViewObj = nil
    roomPlanDelegateObj = nil
    #endif
  }

  // MARK: - Tier 1: Apple RoomPlan (LiDAR Pro iPhones)

  private func startRoomPlanSession() {
    #if canImport(RoomPlan) && !targetEnvironment(simulator)
    if #available(iOS 16.0, *) {
      let rcView = RoomCaptureView(frame: bounds)
      rcView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      let delegate = RoomPlanBridgeDelegate { [weak self] capturedRoom in
        self?.handleRoomPlanFinished(capturedRoom)
      } onFailure: { [weak self] message in
        self?.onError(["message": message])
      }
      rcView.delegate = delegate
      addSubview(rcView)
      roomCaptureViewObj = rcView
      roomPlanDelegateObj = delegate

      let config = RoomCaptureSession.Configuration()
      rcView.captureSession.run(configuration: config)

      onTelemetry([
        "mode": "roomplan",
        "trackingState": "normal",
        "floorLocked": true,
        "liveDistance": 0,
        "liveCeilingHeight": 2.7,
        "cornerCount": 0,
        "wallCount": 0,
        "surfaceTriangles": 0,
        "estimatedArea": 0,
        "corners": [],
        "guidance": "Pan your iPhone slowly around the room. LiDAR detects walls, doors, windows & furniture automatically."
      ])
      return
    }
    #endif
    startARKitAutoScanSession()
  }

  #if canImport(RoomPlan) && !targetEnvironment(simulator)
  @available(iOS 16.0, *)
  private func handleRoomPlanFinished(_ room: CapturedRoom) {
    var rawEndpoints: [SIMD2<Float>] = []
    var wallHeights: [Float] = []

    for wall in room.walls {
      let center = SIMD2<Float>(wall.transform.columns.3.x, wall.transform.columns.3.z)
      let xAxis = SIMD2<Float>(wall.transform.columns.0.x, wall.transform.columns.0.z)
      let axisLen = max(simd_length(xAxis), 0.0001)
      let dir = xAxis / axisLen
      let half = wall.dimensions.x * 0.5
      rawEndpoints.append(center - dir * half)
      rawEndpoints.append(center + dir * half)
      if wall.dimensions.y >= 1.9 && wall.dimensions.y <= 7.0 {
        wallHeights.append(wall.dimensions.y)
      }
    }

    var uniquePts: [SIMD2<Float>] = []
    for pt in rawEndpoints {
      if let idx = uniquePts.firstIndex(where: { simd_distance($0, pt) < 0.35 }) {
        uniquePts[idx] = (uniquePts[idx] + pt) * 0.5
      } else {
        uniquePts.append(pt)
      }
    }

    let polygon: [SIMD2<Float>]
    if uniquePts.count >= 3 {
      let sum = uniquePts.reduce(SIMD2<Float>(0, 0), +)
      let centroid = sum / Float(uniquePts.count)
      polygon = uniquePts.sorted {
        atan2($0.y - centroid.y, $0.x - centroid.x) < atan2($1.y - centroid.y, $1.x - centroid.x)
      }
    } else {
      let minX = rawEndpoints.map(\.x).min() ?? 0
      let maxX = max((rawEndpoints.map(\.x).max() ?? 4.0), minX + 2.0)
      let minZ = rawEndpoints.map(\.y).min() ?? 0
      let maxZ = max((rawEndpoints.map(\.y).max() ?? 4.0), minZ + 2.0)
      polygon = [
        SIMD2<Float>(minX, minZ),
        SIMD2<Float>(maxX, minZ),
        SIMD2<Float>(maxX, maxZ),
        SIMD2<Float>(minX, maxZ)
      ]
    }

    let minX = polygon.map(\.x).min() ?? 0
    let minZ = polygon.map(\.y).min() ?? 0
    let shifted = polygon.map { pt -> [String: Double] in
      [
        "x": Double(round((pt.x - minX) * 100) / 100),
        "z": Double(round((pt.y - minZ) * 100) / 100)
      ]
    }

    let avgHeight: Double
    if wallHeights.isEmpty {
      avgHeight = 2.7
    } else {
      let mean = Double(wallHeights.reduce(0, +)) / Double(wallHeights.count)
      avgHeight = max(2.0, min(6.0, round(mean * 100) / 100))
    }

    var placedObjects: [[String: Any]] = []
    for (idx, obj) in room.objects.prefix(20).enumerated() {
      let px = Double(round((obj.transform.columns.3.x - minX) * 100) / 100)
      let pz = Double(round((obj.transform.columns.3.z - minZ) * 100) / 100)
      let w = max(0.3, min(4.0, Double(round(obj.dimensions.x * 100) / 100)))
      let h = max(0.2, min(3.0, Double(round(obj.dimensions.y * 100) / 100)))
      let d = max(0.3, min(4.0, Double(round(obj.dimensions.z * 100) / 100)))
      let rot = Double(atan2(obj.transform.columns.0.z, obj.transform.columns.0.x))
      placedObjects.append([
        "id": "rp-obj-\(idx)",
        "name": String(describing: obj.category).capitalized,
        "position": ["x": px, "y": 0.0, "z": pz],
        "rotation": rot,
        "dimensions": ["width": w, "height": h, "depth": d],
        "color": "#a88b6d"
      ])
    }

    onRoomCaptured([
      "mode": "lidar",
      "floorPolygon": shifted,
      "ceilingHeight": avgHeight,
      "placedProducts": placedObjects,
      "openingCount": room.doors.count + room.windows.count,
      "deviceInfo": "Apple RoomPlan LiDAR"
    ])
  }
  #endif

  // MARK: - Tier 2A: ARKit + CoreML Neural Depth + SLAM Room Scanner (Non-LiDAR iPhones e.g. iPhone 14)

  private func startARKitAutoScanSession() {
    _ = bumpSessionGeneration()
    detectedFloorY = nil
    latestCameraY = 0.0
    lastTelemetryAt = 0
    lastDepthAt = 0
    isReconstructingFrame = false
    prevFrameCamPos = nil
    prevFrameCamFwd = nil
    prevFrameTimestamp = 0
    latestFrameTimestamp = 0
    recentTooFastUntil = 0
    waistRoundWanted = false
    closeTargetCenter = nil
    promptTimeByPiece = [:]
    promptTotalTime = 0
    promptLastTick = 0
    waistBannerShownAt = 0
    closeAskedCenters = []
    lastLiveResetToken = -1
    isFinishingScan = false
    depthEstimator.resetSessionFlag()
    depthEstimator.loadModelAsync(on: depthQueue)
    captureAudit.reset()

    anchorLock.lock()
    cachedPlanesForDepth.removeAll()
    cachedAnchorsForDepth.removeAll()
    wantKeyframeForDepth = true
    wantDepthFrameForDepth = true
    inFlightKeyframeCapture = false
    inFlightDepthOnlyCapture = false
    anchorLock.unlock()

    reconQueue.async { [weak self] in
      self?.reconstructor.reset()
    }

    let warm = WarmTrackingSession.shared.take()
    if let warm = warm {
      warmStart = [
        "used": true,
        "seconds": (warm.seconds * 100).rounded() / 100,
        "wasTracking": warm.isTracking
      ]
    } else {
      warmStart = ["used": false]
    }
    let sceneView = warm?.view ?? ARSCNView(frame: bounds)
    sceneView.frame = bounds
    sceneView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    sceneView.delegate = self
    sceneView.session.delegate = self
    sceneView.session.delegateQueue = DispatchQueue.main
    sceneView.automaticallyUpdatesLighting = true
    sceneView.antialiasingMode = .multisampling4X
    addSubview(sceneView)
    arSceneView = sceneView

    let maskNode = SCNNode()
    maskNode.name = "scanspace-scanned-mask"
    maskNode.renderingOrder = -10
    sceneView.scene.rootNode.addChildNode(maskNode)
    scannedMaskNode = maskNode

    // Drawn in this order: finished mask, veil, seen mask, second veil. Finished areas are clear and everything else
    // gets one dark blue: seen-once areas look the same as unseen ones until they are finished. The second veil is kept
    // (fully clear) so the seen/unseen split still exists for telemetry and a later change.
    let lightVeil = Self.makeVeilNode(alpha: 0.5, renderingOrder: -8)
    sceneView.pointOfView?.addChildNode(lightVeil)
    lightVeilNode = lightVeil

    let seenNode = SCNNode()
    seenNode.name = "scanspace-seen-mask"
    seenNode.renderingOrder = -6
    sceneView.scene.rootNode.addChildNode(seenNode)
    seenMaskNode = seenNode

    let strongVeil = Self.makeVeilNode(alpha: 0.0, renderingOrder: 0)
    sceneView.pointOfView?.addChildNode(strongVeil)
    unscannedVeilNode = strongVeil

    let wireNode = SCNNode()
    wireNode.name = "scanspace-scanned-wire"
    wireNode.renderingOrder = 10
    sceneView.scene.rootNode.addChildNode(wireNode)
    scannedWireNode = wireNode

    let previewNode = SCNNode()
    previewNode.name = "scanspace-room-preview"
    previewNode.renderingOrder = 20
    sceneView.scene.rootNode.addChildNode(previewNode)
    roomPreviewNode = previewNode
    startDebugRecorderIfNeeded()

    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.horizontal, .vertical]
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
      config.frameSemantics.insert(.sceneDepth)
    }
    // Without options a warm session keeps the position it already found
    sceneView.session.run(config, options: warm == nil ? [.resetTracking, .removeExistingAnchors] : [])
    cameraLock.start()
    photoPicker.reset()
    orbitTracker.reset()
    geometryPhotos.reset()

    let depthEngine = NeuralDepthEstimator.isModelBundled() ? "neural-depth" : "slam-cloud"
    onTelemetry([
      "mode": "arkit-autoscan",
      "depthEngine": depthEngine,
      "trackingState": "limited",
      "floorLocked": false,
      "liveDistance": 0,
      "liveCeilingHeight": 2.7,
      "roomWidth": 0,
      "roomLength": 0,
      "scannedSurfelCount": 0,
      "cornerCount": 0,
      "wallCount": 0,
      "inferredWallCount": 0,
      "coverage": 0,
      "surfaceTriangles": 0,
      "keyframeCount": 0,
      "estimatedArea": 0,
      "corners": [],
      "wallsInferred": [],
      "cameraPose": ["x": 0.0, "z": 0.0, "dirX": 0.0, "dirZ": -1.0],
      "guidance": Self.trackingGuidance(limitedReason: "initializing")
    ])
  }

  private static func makeVeilNode(alpha: CGFloat, renderingOrder: Int) -> SCNNode {
    let geometry = SCNPlane(width: 60.0, height: 60.0)
    let material = SCNMaterial()
    material.diffuse.contents = UIColor(red: 0.12, green: 0.30, blue: 0.96, alpha: alpha)
    material.lightingModel = .constant
    material.readsFromDepthBuffer = true
    material.writesToDepthBuffer = false
    material.isDoubleSided = true
    geometry.materials = [material]
    let node = SCNNode(geometry: geometry)
    node.position = SCNVector3(0, 0, -12.0)
    node.renderingOrder = renderingOrder
    return node
  }

  private static func limitedReason(of state: ARCamera.TrackingState) -> String? {
    guard case .limited(let reason) = state else { return nil }
    switch reason {
    case .initializing: return "initializing"
    case .excessiveMotion: return "fastMotion"
    case .insufficientFeatures: return "fewFeatures"
    case .relocalizing: return "relocalizing"
    @unknown default: return "other"
    }
  }

  /// What to do while ARKit has no position yet.
  private static func trackingGuidance(limitedReason: String?) -> String {
    switch limitedReason {
    case "fastMotion":
      return "Slow down so the phone can find its position."
    case "fewFeatures":
      return "Point at furniture or something with detail, not a plain wall."
    case "relocalizing":
      return "Lost position. Point back at an area you already scanned."
    default:
      return "Step slowly sideways, facing furniture. Turning on the spot is not enough."
    }
  }

  private func buildPlaneAnchorSnapshot(from planeAnchor: ARPlaneAnchor) -> PlaneAnchorSnapshot {
    let t = planeAnchor.transform
    let boundary = planeAnchor.geometry.boundaryVertices
    var worldXZ: [SIMD2<Float>] = []
    worldXZ.reserveCapacity(boundary.count)
    var minY = Float.greatestFiniteMagnitude
    var maxY = -Float.greatestFiniteMagnitude

    for v in boundary {
      let world = t * SIMD4<Float>(v.x, v.y, v.z, 1.0)
      worldXZ.append(SIMD2<Float>(world.x, world.z))
      if world.y < minY { minY = world.y }
      if world.y > maxY { maxY = world.y }
    }

    let c4 = t * SIMD4<Float>(planeAnchor.center.x, planeAnchor.center.y, planeAnchor.center.z, 1.0)
    let center = SIMD3<Float>(c4.x, c4.y, c4.z)
    if minY == Float.greatestFiniteMagnitude {
      minY = center.y
      maxY = center.y
    }

    let extentW = planeAnchor.planeExtent.width
    let extentH = planeAnchor.planeExtent.height
    let rotY = simd_float4x4(simd_quatf(angle: planeAnchor.planeExtent.rotationOnYAxis, axis: SIMD3<Float>(0, 1, 0)))
    let orientedTransform = t * rotY

    var centeredTransform = orientedTransform
    centeredTransform.columns.3 = c4

    let n4 = orientedTransform * SIMD4<Float>(0, 1, 0, 0)
    let n3 = SIMD3<Float>(n4.x, n4.y, n4.z)
    let nLen = simd_length(n3)
    let normalWorld = nLen > 1e-4 ? (n3 / nLen) : SIMD3<Float>(0, 1, 0)

    return PlaneAnchorSnapshot(
      id: planeAnchor.identifier,
      isVertical: planeAnchor.alignment == .vertical,
      transform: centeredTransform,
      center: center,
      normalWorld: normalWorld,
      width: extentW,
      height: extentH,
      worldBoundaryXZ: worldXZ,
      minY: minY,
      maxY: maxY,
      triangleCount: planeAnchor.geometry.triangleCount
    )
  }

  public func renderer(_ renderer: SCNSceneRenderer, didAdd node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan", let planeAnchor = anchor as? ARPlaneAnchor else { return }
    let snapshot = buildPlaneAnchorSnapshot(from: planeAnchor)
    reconQueue.async { [weak self] in
      guard let self = self else { return }
      self.reconstructor.ingestPlane(snapshot)
      let allPlanes = self.reconstructor.getPlaneSnapshots()
      self.anchorLock.lock()
      self.cachedPlanesForDepth = allPlanes
      self.anchorLock.unlock()
    }
  }

  public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan", let planeAnchor = anchor as? ARPlaneAnchor else { return }
    let snapshot = buildPlaneAnchorSnapshot(from: planeAnchor)
    reconQueue.async { [weak self] in
      guard let self = self else { return }
      self.reconstructor.ingestPlane(snapshot)
      let allPlanes = self.reconstructor.getPlaneSnapshots()
      self.anchorLock.lock()
      self.cachedPlanesForDepth = allPlanes
      self.anchorLock.unlock()
    }
  }

  public func renderer(_ renderer: SCNSceneRenderer, didRemove node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan", let planeAnchor = anchor as? ARPlaneAnchor else { return }
    let id = planeAnchor.identifier
    reconQueue.async { [weak self] in
      guard let self = self else { return }
      self.reconstructor.removePlane(id: id)
      let allPlanes = self.reconstructor.getPlaneSnapshots()
      self.anchorLock.lock()
      self.cachedPlanesForDepth = allPlanes
      self.anchorLock.unlock()
    }
  }

  private func addMask(verts: [SIMD3<Float>], indices: [Int32], material: SCNMaterial, to parent: SCNNode?) {
    guard let parent = parent, !verts.isEmpty, !indices.isEmpty else { return }
    let source = SCNGeometrySource(vertices: verts.map { SCNVector3($0.x, $0.y, $0.z) })
    let element = SCNGeometryElement(indices: indices, primitiveType: .triangles)
    let geometry = SCNGeometry(sources: [source], elements: [element])
    geometry.materials = [material]
    let node = SCNNode(geometry: geometry)
    node.renderingOrder = parent.renderingOrder
    parent.addChildNode(node)
  }

  private func updateAutoScanScenePreview(
    _ snapshot: ReconstructedRoomSnapshot,
    liveDelta: (resetToken: Int, patches: [LivePreviewPatch])
  ) {
    // Blue shows from the first frame, also while ARKit is still finding its position
    for case let veilNode? in [lightVeilNode, unscannedVeilNode] where veilNode.parent == nil {
      arSceneView?.pointOfView?.addChildNode(veilNode)
    }

    if liveDelta.resetToken != lastLiveResetToken {
      scannedMaskNode?.childNodes.forEach { $0.removeFromParentNode() }
      seenMaskNode?.childNodes.forEach { $0.removeFromParentNode() }
      scannedWireNode?.childNodes.forEach { $0.removeFromParentNode() }
      lastLiveResetToken = liveDelta.resetToken
    }

    for patch in liveDelta.patches {
      addMask(verts: patch.seenVerts, indices: patch.seenTriIndices, material: seenMaskMaterial, to: seenMaskNode)
      addMask(verts: patch.maskVerts, indices: patch.triIndices, material: liveMaskMaterial, to: scannedMaskNode)

      if let wireNode = scannedWireNode,
         !patch.wireVerts.isEmpty && !patch.lineIndices.isEmpty {
        let wVerts = patch.wireVerts.map { SCNVector3($0.x, $0.y, $0.z) }
        let wSrc = SCNGeometrySource(vertices: wVerts)
        let wElem = SCNGeometryElement(indices: patch.lineIndices, primitiveType: .line)
        let wGeo = SCNGeometry(sources: [wSrc], elements: [wElem])
        wGeo.materials = [liveWireMaterial]
        let wChild = SCNNode(geometry: wGeo)
        wChild.renderingOrder = 10
        wireNode.addChildNode(wChild)
      }
    }

    if let previewNode = roomPreviewNode {
      previewNode.childNodes.forEach { $0.removeFromParentNode() }
      let poly = snapshot.polygon
      guard poly.count >= 3 else { return }

      let floorY = snapshot.floorY
      let wallH = Float(snapshot.ceilingHeight)

      for i in 0..<poly.count {
        let a2 = poly[i]
        let b2 = poly[(i + 1) % poly.count]
        let isInferred = i < snapshot.wallsInferred.count ? snapshot.wallsInferred[i] : false

        let a = SIMD3<Float>(a2.x, floorY, a2.y)
        let b = SIMD3<Float>(b2.x, floorY, b2.y)
        let diff = b - a
        let len = simd_length(diff)
        guard len > 0.08 else { continue }
        let mid = (a + b) * 0.5
        let yaw = -atan2(diff.z, diff.x)

        // Crisp baseboard perimeter line
        let lineGeo = SCNBox(width: CGFloat(len), height: 0.014, length: 0.018, chamferRadius: 0.004)
        let lineMat = SCNMaterial()
        lineMat.diffuse.contents = isInferred
          ? UIColor(white: 1.0, alpha: 0.38)
          : UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 0.94)
        lineMat.lightingModel = .constant
        lineGeo.materials = [lineMat]
        let lineNode = SCNNode(geometry: lineGeo)
        lineNode.simdPosition = SIMD3<Float>(mid.x, floorY + 0.012, mid.z)
        lineNode.eulerAngles = SCNVector3(0, yaw, 0)
        previewNode.addChildNode(lineNode)

        // Corner post
        let postGeo = SCNCylinder(radius: 0.012, height: CGFloat(wallH))
        let postMat = SCNMaterial()
        postMat.diffuse.contents = UIColor(white: 1.0, alpha: 0.45)
        postMat.lightingModel = .constant
        postGeo.materials = [postMat]
        let postNode = SCNNode(geometry: postGeo)
        postNode.simdPosition = SIMD3<Float>(a.x, floorY + wallH * 0.5, a.z)
        previewNode.addChildNode(postNode)
      }
    }
  }

  private func emitAutoScanTelemetry(trackingStr: String, limitedReason: String?, snapshot: ReconstructedRoomSnapshot) {
    let minX = snapshot.polygon.map(\.x).min() ?? 0
    let minZ = snapshot.polygon.map(\.y).min() ?? 0
    let mappedCorners = snapshot.polygon.map { pt -> [String: Double] in
      [
        "x": Double(round((pt.x - minX) * 100) / 100),
        "z": Double(round((pt.y - minZ) * 100) / 100)
      ]
    }
    let cameraPose: [String: Double] = [
      "x": Double(round((snapshot.cameraPosXZ.x - minX) * 100) / 100),
      "z": Double(round((snapshot.cameraPosXZ.y - minZ) * 100) / 100),
      "dirX": Double(round(snapshot.cameraDirXZ.x * 1000) / 1000),
      "dirZ": Double(round(snapshot.cameraDirXZ.y * 1000) / 1000)
    ]

    let depthEngine = depthEstimator.hasProducedDepth
      ? "neural-depth"
      : (NeuralDepthEstimator.isModelBundled() ? "neural-initializing" : "slam-cloud")

    let hint = captureAudit.currentHint(camFwd: prevFrameCamFwd ?? SIMD3<Float>(0, 0, -1))
    var hintText: String? = nil
    switch hint {
    case .tooClose:
      hintText = "Too close. Step back until the wall is about 1 m away."
    case .tooFar:
      hintText = "Too far. Walk closer, within about 3 m of the wall."
    case .needsPhoto where snapshot.floorLocked:
      hintText = "Light blue needs a photo. Hold still on it for a second."
    case .needsAngle where snapshot.floorLocked:
      hintText = "Light blue needs a second angle. Step to the side and look again."
    case .alreadySeen(let turn) where snapshot.floorLocked:
      if let turn = turn {
        hintText = "This view is already saved. \(turn.instruction)."
      } else if snapshot.inferredWallCount > 0 {
        hintText = "This view is already saved. Step to a new spot."
      }
    case .missingDirection(let turn) where snapshot.floorLocked && snapshot.scannedWallCount >= 2:
      hintText = "\(turn.instruction): no eye-level photos there yet. Or tap Finish."
    default:
      break
    }

    // Furniture: once the walls are mostly done, ask for a slow walk around each piece until its sides are photographed
    let furniture = snapshot.floorLocked
      ? orbitTracker.items(polygon: snapshot.polygon, floorY: snapshot.floorY, now: latestFrameTimestamp)
      : []
    var orbitText: String? = nil
    var focusIndex = -1
    let orbitAllowed: Bool
    switch hint {
    case .none, .some(.alreadySeen), .some(.missingDirection):
      orbitAllowed = snapshot.scannedWallCount >= 2 && snapshot.keyframeCount >= 8
    default:
      orbitAllowed = false
    }
    orbitTracker.setFloorY(snapshot.floorLocked ? snapshot.floorY : nil)
    let phoneHigh = orbitTracker.isHigh(cameraY: latestCameraY)
    let promptDt = promptLastTick > 0 ? min(1.0, max(0, latestFrameTimestamp - promptLastTick)) : 0
    promptLastTick = latestFrameTimestamp
    let promptBudgetLeft = promptTotalTime < Self.promptTotalS
    // Pieces already asked about long enough are left alone (matched by centre within 0.5 m)
    let pieceKey: (SIMD2<Float>) -> SIMD2<Float> = { c in
      self.promptTimeByPiece.keys.first { simd_distance($0, c) < 0.5 } ?? c
    }
    let pieceUsedUp: (SIMD2<Float>) -> Bool = { c in
      (self.promptTimeByPiece[pieceKey(c)] ?? 0) >= Self.promptPerPieceS
    }
    if orbitAllowed, promptBudgetLeft,
       let focus = orbitTracker.focus(items: furniture, cameraPos: snapshot.cameraPosXZ, cameraDir: snapshot.cameraDirXZ, high: phoneHigh),
       !pieceUsedUp(focus.item.center) {
      let key = pieceKey(focus.item.center)
      promptTimeByPiece[key, default: 0] += promptDt
      promptTotalTime += promptDt
      focusIndex = focus.index
      let need = focus.item.neededCount
      let sides = "chest \(focus.item.highCount) of \(need), waist \(focus.item.lowCount) of \(need) sides"
      let height = phoneHigh ? "at chest height" : "at waist height"
      switch focus.step {
      case .left?:
        orbitText = "Walk slowly around this item to your left \(height), keeping it in view (\(sides))."
      case .right?:
        orbitText = "Walk slowly around this item to your right \(height), keeping it in view (\(sides))."
      case .lower?:
        orbitText = "Now lower the phone to waist height and circle this item again (\(sides))."
      case .raise?:
        orbitText = "Now raise the phone to chest height and circle this item again (\(sides))."
      case nil:
        orbitText = "Hold still on this item for a photo, then keep circling it (\(sides))."
      }
      if focus.step == .lower && !waistRoundWanted && waistBannerShownAt == 0 {
        waistRoundWanted = true
        waistBannerShownAt = latestFrameTimestamp
        DispatchQueue.main.async { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
      }
    }
    // The waist round stays asked for, whatever the camera looks at, until the phone is down at waist height
    if !phoneHigh { waistRoundWanted = false }
    // Asked once, for a few seconds: a scan that skips it still finishes as usual
    if waistRoundWanted && latestFrameTimestamp - waistBannerShownAt > Self.waistBannerS { waistRoundWanted = false }
    let showWaistBanner = waistRoundWanted && phoneHigh && snapshot.floorLocked
    if showWaistBanner {
      orbitText = "Lower the phone to waist height (about hip level) and circle the furniture again."
    }
    // Tall pieces against a wall: the walk-around never circles them, so ask for a close look into the shelves
    let tall = snapshot.floorLocked && snapshot.scannedWallCount >= 2 && snapshot.keyframeCount >= 8
      ? orbitTracker.tallItems(polygon: snapshot.polygon, floorY: snapshot.floorY, now: latestFrameTimestamp)
      : []
    if closeTargetCenter == nil, orbitAllowed, orbitText == nil, promptTotalTime < Self.promptTotalS,
       let i = orbitTracker.closeFocus(tall: tall, cameraPos: snapshot.cameraPosXZ, cameraDir: snapshot.cameraDirXZ),
       !closeAskedCenters.contains(where: { simd_distance($0, tall[i].center) < 0.6 }) {
      closeTargetCenter = tall[i].center
      closeAskedCenters.append(tall[i].center)
      closeTargetSince = latestFrameTimestamp
      orbitTracker.noteClosePrompt()
      DispatchQueue.main.async { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    }
    var closeTarget: FurnitureOrbitTracker.TallItem? = nil
    if let c = closeTargetCenter {
      let match = tall.min { simd_distance($0.center, c) < simd_distance($1.center, c) }
      if let m = match, simd_distance(m.center, c) < 0.6, !m.isDone, latestFrameTimestamp - closeTargetSince < Self.promptPerPieceS,
         promptTotalTime < Self.promptTotalS {
        closeTarget = m
        promptTotalTime += promptDt
      } else {
        closeTargetCenter = nil
      }
    }
    let showCloseBanner = closeTarget != nil && !showWaistBanner
    if showCloseBanner, let t = closeTarget {
      let distM = simd_distance(t.center, snapshot.cameraPosXZ)
      orbitText = distM > FurnitureOrbitTracker.closeM + 0.4
        ? "Step in close to this tall piece (about an arm's length) and aim into each shelf."
        : "Now aim into each shelf, then step to one side and look along it (\(Int((t.closeShare * 100).rounded()))% done)."
    }
    orbitTracker.notePrompt(shown: orbitText != nil && trackingStr == "normal", at: latestFrameTimestamp)

    let guidance: String
    if trackingStr != "normal" {
      guidance = Self.trackingGuidance(limitedReason: limitedReason)
    } else if latestFrameTimestamp > 0 && latestFrameTimestamp < recentTooFastUntil {
      guidance = "Slow down. Photos are skipped while you move this fast."
    } else if cameraLock.currentClippedShare() > 0.30 {
      guidance = "Bright window or sunlight in view. Close the curtain if you can, or keep it out of the frame."
    } else if let orbitText = orbitText {
      guidance = orbitText
    } else if let hintText = hintText {
      guidance = hintText
    } else if !snapshot.floorLocked {
      guidance = "Tilt slightly down at the floor and wall edge to lock 3D scale."
    } else if snapshot.scannedWallCount < 2 {
      guidance = "Floor locked! Sweep across each wall until the blue is gone."
    } else if snapshot.scannedWallCount >= 2 && snapshot.inferredWallCount > 0 && snapshot.keyframeCount < 4 {
      guidance = "Pause ~1s facing each wall for sharper 3D textures (\(snapshot.keyframeCount) views)."
    } else if snapshot.scannedWallCount >= 2 && captureAudit.currentWalkRadiusM() < 0.45 && snapshot.keyframeCount >= 8 {
      guidance = "Take 2-3 steps around the room to scan behind furniture (\(snapshot.keyframeCount) views)."
    } else if snapshot.inferredWallCount > 0 {
      guidance = "\(snapshot.scannedWallCount) walls scanned (\(String(format: "%.1f", snapshot.areaSqm)) m²). Sweep remaining blue walls or tap Finish."
    } else {
      guidance = "All \(snapshot.scannedWallCount) walls scanned (\(String(format: "%.1f", snapshot.areaSqm)) m²) — ready to build 3D room!"
    }

    onTelemetry([
      "mode": "arkit-autoscan",
      "depthEngine": depthEngine,
      "trackingState": trackingStr,
      "floorLocked": snapshot.floorLocked,
      "liveDistance": 0,
      "liveCeilingHeight": snapshot.ceilingHeight,
      "roomWidth": snapshot.roomWidth,
      "roomLength": snapshot.roomLength,
      "scannedSurfelCount": snapshot.liveTriangleCount,
      "cornerCount": mappedCorners.count,
      "wallCount": snapshot.scannedWallCount,
      "inferredWallCount": snapshot.inferredWallCount,
      "coverage": snapshot.coverage,
      "surfaceTriangles": snapshot.pointCount,
      "depthFrames": snapshot.depthFrames,
      "keyframeCount": snapshot.keyframeCount,
      "estimatedArea": round(snapshot.areaSqm * 10) / 10,
      "corners": mappedCorners,
      "wallsInferred": snapshot.wallsInferred,
      "cameraPose": cameraPose,
      "furnitureItems": furniture.map { FurnitureOrbitTracker.itemDictionary($0, minX: minX, minZ: minZ) },
      "furnitureFocus": focusIndex,
      "orbitBanner": showWaistBanner ? "lower" : (showCloseBanner ? "closer" : ""),
      "tallItems": tall.map { FurnitureOrbitTracker.tallDictionary($0, minX: minX, minZ: minZ) },
      "guidance": guidance
    ])
  }

  // MARK: - Tier 2B: ARKit 6-DoF SLAM Tap-to-Measure (Precision Fallback)

  private func startARKitMeasureSession() {
    let sceneView = ARSCNView(frame: bounds)
    sceneView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    sceneView.delegate = self
    sceneView.session.delegate = self
    sceneView.session.delegateQueue = DispatchQueue.main
    sceneView.automaticallyUpdatesLighting = true
    sceneView.antialiasingMode = .multisampling4X
    addSubview(sceneView)
    arSceneView = sceneView

    let ring = SCNTorus(ringRadius: 0.055, pipeRadius: 0.006)
    let ringMat = SCNMaterial()
    ringMat.diffuse.contents = UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 0.95)
    ringMat.lightingModel = .constant
    ring.materials = [ringMat]
    let reticle = SCNNode(geometry: ring)
    reticle.isHidden = true
    sceneView.scene.rootNode.addChildNode(reticle)
    reticleNode = reticle

    let cyl = SCNCylinder(radius: 0.008, height: 2.7)
    let cylMat = SCNMaterial()
    cylMat.diffuse.contents = UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 0.9)
    cylMat.lightingModel = .constant
    cyl.materials = [cylMat]
    let guide = SCNNode(geometry: cyl)
    guide.isHidden = true
    sceneView.scene.rootNode.addChildNode(guide)
    ceilingGuideNode = guide

    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.horizontal, .vertical]
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
      config.frameSemantics.insert(.sceneDepth)
    }
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
  }

  public func session(_ session: ARSession, didUpdate frame: ARFrame) {
    latestCameraY = frame.camera.transform.columns.3.y
    let now = frame.timestamp

    if activeMode == "arkit-autoscan" {
      let trackingStr: String
      switch frame.camera.trackingState {
      case .normal:
        trackingStr = "normal"
      case .limited:
        trackingStr = "limited"
      case .notAvailable:
        trackingStr = "unavailable"
      }
      let limitedReason = Self.limitedReason(of: frame.camera.trackingState)
      cameraLock.update(at: now, isTracking: trackingStr == "normal", image: frame.capturedImage)

      let t = frame.camera.transform
      let camPos = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
      let rawFwd = SIMD3<Float>(-t.columns.2.x, -t.columns.2.y, -t.columns.2.z)
      let fLen = simd_length(rawFwd)
      let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)

      var isSteadyForKeyframe = false
      var isSteadyForDepth = false
      var linSpeedSample: Float? = nil
      var angSpeedRadSample: Float? = nil
      if let prevPos = prevFrameCamPos, let prevFwd = prevFrameCamFwd {
        let dt = now - prevFrameTimestamp
        if dt > 0.004 && dt < 0.5 {
          let linearSpeed = simd_distance(camPos, prevPos) / Float(dt)
          let angularSpeed = acos(max(-1.0, min(1.0, simd_dot(camFwd, prevFwd)))) / Float(dt)
          linSpeedSample = linearSpeed
          angSpeedRadSample = angularSpeed
          isSteadyForKeyframe = (linearSpeed < 0.60 && angularSpeed < 0.95)
          isSteadyForDepth = (linearSpeed < 0.90 && angularSpeed < 1.35)
          if trackingStr == "normal" && !isSteadyForKeyframe {
            recentTooFastUntil = now + 1.2
          }
        }
      }
      prevFrameCamPos = camPos
      prevFrameCamFwd = camFwd
      prevFrameTimestamp = now
      latestFrameTimestamp = now

      captureAudit.recordFrame(
        timestamp: now,
        camPos: camPos,
        camFwd: camFwd,
        trackingStr: trackingStr,
        limitedReason: limitedReason,
        linSpeed: linSpeedSample,
        angSpeedRad: angSpeedRadSample,
        exposureStops: cameraLock.currentStops()
      )
      debugRecorder?.captureIfNeeded(at: now)

      let currentGen = currentSessionGeneration()

      // A wanted photo waits up to 0.3 s for the sharpest frame. Depth pauses for that moment, tracking does not.
      var photoFrame: ARFrame? = nil
      if trackingStr != "normal" {
        photoPicker.cancel()
      } else if now - lastDepthAt >= 0.22, depthEstimator.isReady, !depthEstimator.isBusy {
        anchorLock.lock()
        let isPhotoWanted = wantKeyframeForDepth
        anchorLock.unlock()
        if isPhotoWanted && isSteadyForKeyframe && cameraLock.isReadyForPhotos && !photoPicker.isOpen {
          photoPicker.open(at: now)
        }
        photoFrame = photoPicker.offer(
          frame,
          isSteady: isSteadyForKeyframe,
          linearSpeed: linSpeedSample ?? 0,
          angularSpeed: angSpeedRadSample ?? 0
        )
      }

      // Extra photos for the cloud's shape step (to disk, never held): not while a texture photo is being picked
      geometryPhotos.offer(
        frame,
        isTracking: trackingStr == "normal" && cameraLock.isReadyForPhotos,
        isSteady: isSteadyForKeyframe,
        busy: photoPicker.isOpen || photoFrame != nil,
        linearSpeed: linSpeedSample ?? 0,
        angularSpeed: angSpeedRadSample ?? 0
      )

      if trackingStr == "normal", now - lastDepthAt >= 0.22, !photoPicker.isOpen {
        let ready = depthEstimator.isReady
        let busy = depthEstimator.isBusy
        if !ready || busy {
          captureAudit.recordDepthGate(notReady: !ready, busy: busy)
        } else {
          anchorLock.lock()
          let planesSnapshot = cachedPlanesForDepth
          let anchorsSnapshot = cachedAnchorsForDepth
          let kfWantedNow = wantKeyframeForDepth
          let depthWantedNow = wantDepthFrameForDepth
          let captureKf = photoFrame != nil
          if captureKf {
            wantKeyframeForDepth = false
            inFlightKeyframeCapture = true
          }
          let captureDepthOnly = !captureKf && wantDepthFrameForDepth && isSteadyForDepth
          if captureDepthOnly {
            wantDepthFrameForDepth = false
            inFlightDepthOnlyCapture = true
          }
          anchorLock.unlock()

          captureAudit.recordDepthDispatch(
            kfWantedNow: kfWantedNow,
            isSteadyForKf: isSteadyForKeyframe || captureKf,
            depthWantedNow: depthWantedNow,
            isSteadyForDepth: isSteadyForDepth,
            captureKf: captureKf,
            captureDepthOnly: captureDepthOnly
          )

          let sourceFrame = photoFrame ?? frame
          let sourceAxis = sourceFrame.camera.transform.columns.2
          let sourceFwd = simd_normalize(SIMD3<Float>(-sourceAxis.x, -sourceAxis.y, -sourceAxis.z))
          if let packet = depthEstimator.tryPreparePacket(
            from: sourceFrame,
            planeSnapshots: planesSnapshot,
            anchorPoints: anchorsSnapshot,
            captureKeyframe: captureKf,
            captureDepthOnly: captureDepthOnly
          ) {
            lastDepthAt = now
            depthQueue.async { [weak self] in
              guard let self = self else { return }
              if let batch = self.depthEstimator.processPacket(packet) {
                self.reconQueue.async { [weak self] in
                  guard let self = self else { return }
                  guard self.currentSessionGeneration() == currentGen else {
                    return
                  }
                  let outcomes = self.reconstructor.ingestDepthBatch(batch)
                  if let kf = batch.keyframe, ["added", "replaced", "upgraded"].contains(outcomes.kfOutcome ?? "") {
                    self.orbitTracker.ingest(points: kf.worldPoints, cameraPos: kf.cameraPos)
                  }
                  // Depth-only views too: there are many more of them, so both rounds (waist and chest) get counted
                  if let df = batch.depthOnlyFrame {
                    self.orbitTracker.ingest(points: df.worldPoints, cameraPos: df.cameraPos)
                  }
                  let nextNeedKf = self.reconstructor.shouldCaptureKeyframe(cameraTransform: packet.cameraTransform)
                  let nextNeedDepth = self.reconstructor.shouldCaptureDepthFrame(cameraTransform: packet.cameraTransform)
                  self.captureAudit.recordBatchResult(
                    calError: batch.calibrationError,
                    camFwd: sourceFwd,
                    kfOutcome: outcomes.kfOutcome,
                    depthOnlyOutcome: outcomes.depthOnlyOutcome
                  )
                  self.captureAudit.recordLiveCoverage(
                    self.reconstructor.drainLiveCoverageCounters(),
                    camFwd: sourceFwd,
                    liveTriangles: self.reconstructor.liveTriangleCount,
                    liveCells: self.reconstructor.liveCoveredCellCount,
                    depthOnlyCount: self.reconstructor.depthOnlyFrameCount
                  )
                  self.anchorLock.lock()
                  if self.sessionGeneration == currentGen {
                    if captureKf { self.inFlightKeyframeCapture = false }
                    if captureDepthOnly { self.inFlightDepthOnlyCapture = false }
                    if !self.inFlightKeyframeCapture {
                      self.wantKeyframeForDepth = nextNeedKf
                    }
                    if !self.inFlightDepthOnlyCapture {
                      self.wantDepthFrameForDepth = nextNeedDepth
                    }
                  }
                  self.anchorLock.unlock()
                }
              } else {
                self.captureAudit.recordBatchFailed(captureKf: captureKf, captureDepthOnly: captureDepthOnly)
                self.anchorLock.lock()
                let isSameGen = (self.sessionGeneration == currentGen)
                if isSameGen {
                  if captureKf {
                    self.inFlightKeyframeCapture = false
                    self.wantKeyframeForDepth = true
                  }
                  if captureDepthOnly {
                    self.inFlightDepthOnlyCapture = false
                    self.wantDepthFrameForDepth = true
                  }
                }
                self.anchorLock.unlock()
              }
            }
          } else {
            captureAudit.recordBatchFailed(captureKf: captureKf, captureDepthOnly: captureDepthOnly)
            anchorLock.lock()
            if captureKf {
              inFlightKeyframeCapture = false
              wantKeyframeForDepth = true
            }
            if captureDepthOnly {
              inFlightDepthOnlyCapture = false
              wantDepthFrameForDepth = true
            }
            anchorLock.unlock()
          }
        }
      }

      if now - lastTelemetryAt >= 0.16 && !isReconstructingFrame {
        lastTelemetryAt = now
        isReconstructingFrame = true
        let camTransform = frame.camera.transform
        var sampledFeatures: [SIMD3<Float>] = []
        if let raw = frame.rawFeaturePoints?.points, !raw.isEmpty {
          let strideStep = max(1, raw.count / 420)
          sampledFeatures.reserveCapacity(min(raw.count, 420))
          var idx = 0
          while idx < raw.count {
            sampledFeatures.append(raw[idx])
            idx += strideStep
          }
        }

        reconQueue.async { [weak self] in
          guard let self = self, self.currentSessionGeneration() == currentGen else {
            DispatchQueue.main.async { [weak self] in
              self?.isReconstructingFrame = false
            }
            return
          }
          self.reconstructor.ingestCameraAndFeatures(
            transform: camTransform,
            featurePoints: sampledFeatures
          )
          let snapshot = self.reconstructor.reconstruct(cameraTransform: camTransform)
          self.captureAudit.setKeyframeCount(snapshot.keyframeCount)
          let liveDelta = self.reconstructor.drainPendingLivePatches()
          let anchors = self.reconstructor.getVisibleAnchorPoints(cameraTransform: camTransform, maxCount: 200)
          let allPlanes = self.reconstructor.getPlaneSnapshots()
          let needKf = self.reconstructor.shouldCaptureKeyframe(cameraTransform: camTransform)
          let needDepth = self.reconstructor.shouldCaptureDepthFrame(cameraTransform: camTransform)

          self.anchorLock.lock()
          self.cachedAnchorsForDepth = anchors
          self.cachedPlanesForDepth = allPlanes
          if !self.inFlightKeyframeCapture {
            self.wantKeyframeForDepth = needKf
          }
          if !self.inFlightDepthOnlyCapture {
            self.wantDepthFrameForDepth = needDepth
          }
          self.anchorLock.unlock()

          DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.isReconstructingFrame = false
            guard self.currentSessionGeneration() == currentGen,
                  self.activeMode == "arkit-autoscan",
                  self.isRunning else { return }
            self.updateAutoScanScenePreview(snapshot, liveDelta: liveDelta)
            self.emitAutoScanTelemetry(trackingStr: trackingStr, limitedReason: limitedReason, snapshot: snapshot)
          }
        }
      }
      return
    }

    guard activeMode == "arkit-measure", let sceneView = arSceneView else { return }
    guard sceneView.bounds.width > 1 && sceneView.bounds.height > 1 else { return }
    let screenCenter = CGPoint(x: sceneView.bounds.midX, y: sceneView.bounds.midY)

    if detectedFloorY == nil {
      for anchor in frame.anchors {
        if let plane = anchor as? ARPlaneAnchor, plane.alignment == .horizontal {
          let py = plane.transform.columns.3.y
          if py < frame.camera.transform.columns.3.y - 0.5 {
            detectedFloorY = py
            break
          }
        }
      }
    }

    if currentPhase == "corners" {
      if let hit = raycastFloorPoint(in: sceneView, at: screenCenter) {
        latestFloorHit = hit
        reticleNode?.simdPosition = hit
        reticleNode?.isHidden = false
        if let prev = cornerPoints.last {
          latestDistanceMeters = Double(simd_distance(prev, hit))
        } else {
          let camPos = SIMD3<Float>(
            frame.camera.transform.columns.3.x,
            frame.camera.transform.columns.3.y,
            frame.camera.transform.columns.3.z
          )
          latestDistanceMeters = Double(simd_distance(camPos, hit))
        }
      } else {
        latestFloorHit = nil
        reticleNode?.isHidden = true
      }
    } else if currentPhase == "ceiling", let anchorCorner = cornerPoints.last {
      let camTransform = frame.camera.transform
      let camPos = SIMD3<Float>(camTransform.columns.3.x, camTransform.columns.3.y, camTransform.columns.3.z)
      let forward = SIMD3<Float>(-camTransform.columns.2.x, -camTransform.columns.2.y, -camTransform.columns.2.z)
      let horizVec = SIMD2<Float>(anchorCorner.x - camPos.x, anchorCorner.z - camPos.z)
      let horizDist = max(0.4, simd_length(horizVec))
      let forwardHoriz = max(0.08, simd_length(SIMD2<Float>(forward.x, forward.z)))
      let targetY = camPos.y + (forward.y / forwardHoriz) * horizDist
      let floorY = detectedFloorY ?? anchorCorner.y
      let estHeight = max(1.9, min(6.0, Double(targetY - floorY)))
      liveCeilingHeight = round(estHeight * 100) / 100

      if let guide = ceilingGuideNode {
        let h = Float(liveCeilingHeight)
        if let cyl = guide.geometry as? SCNCylinder {
          cyl.height = CGFloat(h)
        }
        guide.simdPosition = SIMD3<Float>(anchorCorner.x, floorY + h * 0.5, anchorCorner.z)
        guide.isHidden = false
      }
    }

    if now - lastTelemetryAt >= 0.1 {
      lastTelemetryAt = now
      emitMeasureTelemetry(frame: frame)
    }
  }

  private func raycastFloorPoint(in sceneView: ARSCNView, at point: CGPoint) -> SIMD3<Float>? {
    if let query = sceneView.raycastQuery(from: point, allowing: .existingPlaneInfinite, alignment: .horizontal),
       let hit = sceneView.session.raycast(query).first {
      let pos = SIMD3<Float>(hit.worldTransform.columns.3.x, hit.worldTransform.columns.3.y, hit.worldTransform.columns.3.z)
      if let floorY = detectedFloorY {
        return SIMD3<Float>(pos.x, floorY, pos.z)
      }
      if pos.y < latestCameraY - 0.45 {
        detectedFloorY = pos.y
        return pos
      }
      return nil
    }
    if let query = sceneView.raycastQuery(from: point, allowing: .estimatedPlane, alignment: .horizontal),
       let hit = sceneView.session.raycast(query).first {
      let pos = SIMD3<Float>(hit.worldTransform.columns.3.x, hit.worldTransform.columns.3.y, hit.worldTransform.columns.3.z)
      if let floorY = detectedFloorY {
        return SIMD3<Float>(pos.x, floorY, pos.z)
      }
      if pos.y < latestCameraY - 0.45 {
        return pos
      }
    }
    return nil
  }

  private func emitMeasureTelemetry(frame: ARFrame) {
    let trackingStr: String
    switch frame.camera.trackingState {
    case .normal:
      trackingStr = "normal"
    case .limited:
      trackingStr = "limited"
    case .notAvailable:
      trackingStr = "unavailable"
    }

    let guidance: String
    if trackingStr != "normal" {
      guidance = "Move your iPhone slowly left and right to calibrate AR tracking."
    } else if currentPhase == "corners" {
      if latestFloorHit == nil {
        guidance = "Point at the floor near a corner until the green ring locks on."
      } else {
        guidance = "Floor plane locked — align green ring on corner and tap Mark Corner."
      }
    } else {
      guidance = "Tilt up to the ceiling line above your last corner and tap Capture Ceiling."
    }

    let origin = cornerPoints.first ?? SIMD3<Float>(0, 0, 0)
    let mappedCorners = cornerPoints.map { pt -> [String: Double] in
      [
        "x": Double(round((pt.x - origin.x) * 100) / 100),
        "z": Double(round((pt.z - origin.z) * 100) / 100)
      ]
    }

    var areaSqm: Double = 0
    if cornerPoints.count >= 3 {
      var sum: Float = 0
      for i in 0..<cornerPoints.count {
        let a = cornerPoints[i]
        let b = cornerPoints[(i + 1) % cornerPoints.count]
        sum += a.x * b.z - b.x * a.z
      }
      areaSqm = Double(abs(sum) * 0.5)
    }

    onTelemetry([
      "mode": "arkit-measure",
      "trackingState": trackingStr,
      "floorLocked": latestFloorHit != nil || detectedFloorY != nil,
      "liveDistance": round(latestDistanceMeters * 100) / 100,
      "liveCeilingHeight": liveCeilingHeight,
      "cornerCount": cornerPoints.count,
      "wallCount": max(0, cornerPoints.count),
      "surfaceTriangles": 0,
      "estimatedArea": round(areaSqm * 10) / 10,
      "corners": mappedCorners,
      "guidance": guidance
    ])
  }

  // MARK: - Imperative Commands from React Native HUD

  func markCorner() {
    guard activeMode == "arkit-measure", let sceneView = arSceneView else { return }
    guard let pt = latestFloorHit else {
      onError(["message": "Point at the floor until the green AR ring appears, then tap Mark Corner."])
      return
    }
    if let prev = cornerPoints.last, simd_distance(prev, pt) < 0.25 {
      onError(["message": "Move to the next room corner before marking."])
      return
    }

    if detectedFloorY == nil {
      detectedFloorY = pt.y
    }
    let lockedPt = SIMD3<Float>(pt.x, detectedFloorY ?? pt.y, pt.z)
    cornerPoints.append(lockedPt)

    let sphere = SCNSphere(radius: 0.032)
    let mat = SCNMaterial()
    mat.diffuse.contents = UIColor(red: 0.91, green: 0.42, blue: 0.20, alpha: 1.0)
    mat.lightingModel = .constant
    sphere.materials = [mat]
    let pin = SCNNode(geometry: sphere)
    pin.simdPosition = lockedPt
    sceneView.scene.rootNode.addChildNode(pin)
    cornerNodes.append(pin)

    if cornerPoints.count >= 2 {
      let a = cornerPoints[cornerPoints.count - 2]
      let b = lockedPt
      addSegmentAndWallPreview(from: a, to: b, in: sceneView)
    }
  }

  private func addSegmentAndWallPreview(from a: SIMD3<Float>, to b: SIMD3<Float>, in sceneView: ARSCNView) {
    let diff = b - a
    let length = simd_length(diff)
    guard length > 0.05 else { return }
    let mid = (a + b) * 0.5
    let yaw = -atan2(diff.z, diff.x)

    let lineGeo = SCNBox(width: CGFloat(length), height: 0.012, length: 0.016, chamferRadius: 0.004)
    let lineMat = SCNMaterial()
    lineMat.diffuse.contents = UIColor(red: 1.0, green: 0.61, blue: 0.45, alpha: 0.95)
    lineMat.lightingModel = .constant
    lineGeo.materials = [lineMat]
    let lineNode = SCNNode(geometry: lineGeo)
    lineNode.simdPosition = SIMD3<Float>(mid.x, mid.y + 0.008, mid.z)
    lineNode.eulerAngles = SCNVector3(0, yaw, 0)
    sceneView.scene.rootNode.addChildNode(lineNode)
    segmentNodes.append(lineNode)

    let wallH = Float(measuredCeilingHeight)
    let wallGeo = SCNPlane(width: CGFloat(length), height: CGFloat(wallH))
    let wallMat = SCNMaterial()
    wallMat.diffuse.contents = UIColor(red: 0.91, green: 0.42, blue: 0.20, alpha: 0.20)
    wallMat.isDoubleSided = true
    wallMat.lightingModel = .constant
    wallGeo.materials = [wallMat]
    let wallNode = SCNNode(geometry: wallGeo)
    wallNode.simdPosition = SIMD3<Float>(mid.x, mid.y + wallH * 0.5, mid.z)
    wallNode.eulerAngles = SCNVector3(0, yaw, 0)
    sceneView.scene.rootNode.addChildNode(wallNode)
    wallPreviewNodes.append(wallNode)
  }

  func undoCorner() {
    guard activeMode == "arkit-measure", !cornerPoints.isEmpty else { return }
    cornerPoints.removeLast()
    cornerNodes.popLast()?.removeFromParentNode()
    segmentNodes.popLast()?.removeFromParentNode()
    wallPreviewNodes.popLast()?.removeFromParentNode()
  }

  func captureCeiling() {
    guard activeMode == "arkit-measure" else { return }
    measuredCeilingHeight = max(1.9, min(6.0, liveCeilingHeight))
    let wallH = Float(measuredCeilingHeight)
    let floorY = detectedFloorY ?? cornerPoints.first?.y ?? 0
    for wallNode in wallPreviewNodes {
      if let plane = wallNode.geometry as? SCNPlane {
        plane.height = CGFloat(wallH)
        wallNode.simdPosition.y = floorY + wallH * 0.5
      }
    }
  }

  /// The shape photos saved so far (sent while the scan goes on).
  func geoPhotoFiles() -> [[String: Any]] {
    return geometryPhotos.writtenFiles()
  }

  func finishScan() {
    if activeMode == "roomplan" {
      #if canImport(RoomPlan) && !targetEnvironment(simulator)
      if #available(iOS 16.0, *), let rcView = roomCaptureViewObj as? RoomCaptureView {
        rcView.captureSession.stop()
      }
      #endif
      return
    }

    if activeMode == "arkit-autoscan" {
      guard !isFinishingScan else { return }
      isFinishingScan = true
      debugRecorder?.setPaused(true)
      let camTransform = arSceneView?.session.currentFrame?.camera.transform ?? matrix_identity_float4x4
      let currentGen = currentSessionGeneration()
      let usedNeuralDepth = depthEstimator.hasProducedDepth
      let photoPickerAudit = photoPicker.exportDictionary()

      reconQueue.async { [weak self] in
        guard let self = self else { return }
        guard self.currentSessionGeneration() == currentGen else {
          DispatchQueue.main.async { [weak self] in
            self?.isFinishingScan = false
          }
          return
        }

        let snap = self.reconstructor.refineOutline(self.reconstructor.reconstruct(cameraTransform: camTransform))
        let minX = snap.polygon.map(\.x).min() ?? 0
        let minZ = snap.polygon.map(\.y).min() ?? 0

        var roundedPts: [SIMD2<Float>] = []
        var roundedInferred: [Bool] = []
        for (idx, pt) in snap.polygon.enumerated() {
          let sx = Float(round((pt.x - minX) * 100) / 100)
          let sz = Float(round((pt.y - minZ) * 100) / 100)
          let candidate = SIMD2<Float>(sx, sz)
          let inf = idx < snap.wallsInferred.count ? snap.wallsInferred[idx] : false
          if let last = roundedPts.last, simd_distance(last, candidate) < 0.22 {
            continue
          }
          roundedPts.append(candidate)
          roundedInferred.append(inf)
        }
        while roundedPts.count > 3,
              let first = roundedPts.first,
              let last = roundedPts.last,
              simd_distance(first, last) < 0.22 {
          roundedPts.removeLast()
          roundedInferred.removeLast()
        }

        let finalArea = RoomReconstructor.polygonArea(roundedPts)
        let valid = (roundedPts.count >= 3 && roundedPts.count <= 32 && finalArea >= 1.0 && snap.areaSqm >= 1.0)
        let worldRoundedPoly = roundedPts.map { SIMD2<Float>($0.x + minX, $0.y + minZ) }
        let capturedMesh = valid
          ? self.reconstructor.exportCapturedMesh(snapshot: snap, minX: minX, minZ: minZ, maxCount: 1400)
          : []
        var builtManifest = valid
          ? self.reconstructor.exportTexturedScanMesh(
              snapshot: snap,
              minX: minX,
              minZ: minZ,
              polygonOverride: worldRoundedPoly
            )
          : nil
        // The extra shape photos, packed beside raw_scan.scraw (same room coordinates)
        if let rawUri = builtManifest?["rawCaptureUri"] as? String, let rawURL = URL(string: rawUri),
           let geo = self.geometryPhotos.writeBundle(to: rawURL.deletingLastPathComponent(), floorY: snap.floorY, minX: minX, minZ: minZ) {
          builtManifest?["rawGeoUri"] = geo.url.absoluteString
          builtManifest?["rawGeoBytes"] = geo.bytes
          builtManifest?["rawGeoCount"] = geo.count
        }
        let scanMeshManifest = builtManifest
        let captureDict = self.captureAudit.exportDictionary(
          finalKeyframes: snap.keyframeCount,
          finalDepthOnly: self.reconstructor.depthOnlyFrameCount,
          depthFramesProcessed: snap.depthFrames,
          liveTriangles: snap.liveTriangleCount
        )
        let cameraDict: [String: Any] = [
          "camera": self.cameraLock.exportDictionary(),
          "warmStart": self.warmStart,
          "photoPicker": photoPickerAudit,
          "geometryPhotos": self.geometryPhotos.exportDictionary(),
          "furnitureOrbit": self.orbitTracker.exportDictionary(polygon: snap.polygon, floorY: snap.floorY, minX: minX, minZ: minZ)
        ]
        let auditDict = captureDict.merging(cameraDict) { _, new in new }

        DispatchQueue.main.async { [weak self] in
          guard let self = self else { return }
          self.isFinishingScan = false
          guard self.currentSessionGeneration() == currentGen,
                self.activeMode == "arkit-autoscan" else {
            return
          }

          guard snap.polygon.count >= 3 && snap.areaSqm >= 1.0 else {
            self.debugRecorder?.setPaused(false)
            self.onError(["message": "Sweep a bit more of your floor and at least 1 wall (min 1 m²), then tap Finish & Build 3D Room."])
            return
          }

          guard valid else {
            self.debugRecorder?.setPaused(false)
            self.onError(["message": "Room outline too small or incomplete. Sweep a bit wider across the room before finishing."])
            return
          }

          let shifted = roundedPts.map { pt -> [String: Double] in
            ["x": Double(pt.x), "z": Double(pt.y)]
          }
          var payload: [String: Any] = [
            "mode": "iphone-ar",
            "floorPolygon": shifted,
            "wallsInferred": roundedInferred,
            "ceilingHeight": snap.ceilingHeight,
            "placedProducts": snap.placedSurfaces,
            "sampledWallColor": snap.sampledWallColor,
            "sampledFloorColor": snap.sampledFloorColor,
            "capturedMesh": capturedMesh,
            "openingCount": 0,
            "depthSupported": usedNeuralDepth,
            "depthFrames": snap.depthFrames,
            "pointCount": snap.pointCount,
            "coverage": snap.coverage,
            "inferredWallCount": roundedInferred.filter { $0 }.count,
            "confidence": snap.confidence,
            "partial": roundedInferred.contains(true),
            "deviceInfo": usedNeuralDepth ? "Apple ARKit + CoreML Neural Depth" : "Apple ARKit 6-DoF SLAM Point Cloud",
            "captureAudit": auditDict
          ]
          if let scanMeshManifest = scanMeshManifest {
            payload["scanMesh"] = scanMeshManifest
          }

          // Test builds only: add the debug video. Without a recorder the scan is delivered right away.
          guard let recorder = self.debugRecorder else {
            self.onRoomCaptured(payload)
            return
          }
          self.debugRecorder = nil
          guard let meshUri = scanMeshManifest?["meshUri"] as? String, let meshURL = URL(string: meshUri) else {
            recorder.cancel()
            self.onRoomCaptured(payload)
            return
          }
          let basePayload = payload
          recorder.finish(into: meshURL.deletingLastPathComponent()) { [weak self] recording in
            guard let self = self, self.currentSessionGeneration() == currentGen else { return }
            var finalPayload = basePayload
            if var info = recording, let startTimestamp = info["startTimestamp"] as? TimeInterval {
              info["startTimestamp"] = nil
              info["startT"] = self.captureAudit.secondsSinceStart(at: startTimestamp) ?? 0.0
              finalPayload["debugRecording"] = info
            }
            self.onRoomCaptured(finalPayload)
          }
        }
      }
      return
    }

    guard cornerPoints.count >= 3 else {
      onError(["message": "Mark at least 3 room corners before building your 3D room."])
      return
    }

    let minX = cornerPoints.map(\.x).min() ?? 0
    let minZ = cornerPoints.map(\.z).min() ?? 0
    let shifted = cornerPoints.map { pt -> [String: Double] in
      [
        "x": Double(round((pt.x - minX) * 100) / 100),
        "z": Double(round((pt.z - minZ) * 100) / 100)
      ]
    }

    onRoomCaptured([
      "mode": "iphone-ar",
      "floorPolygon": shifted,
      "ceilingHeight": measuredCeilingHeight,
      "placedProducts": [],
      "openingCount": 0,
      "deviceInfo": "Apple ARKit 6-DoF SLAM"
    ])
  }

  func resetScan() {
    reconQueue.async { [weak self] in
      self?.reconstructor.reset()
    }
    anchorLock.lock()
    cachedPlanesForDepth.removeAll()
    cachedAnchorsForDepth.removeAll()
    wantKeyframeForDepth = true
    wantDepthFrameForDepth = true
    inFlightKeyframeCapture = false
    inFlightDepthOnlyCapture = false
    anchorLock.unlock()
    prevFrameCamPos = nil
    prevFrameCamFwd = nil
    prevFrameTimestamp = 0
    latestFrameTimestamp = 0
    recentTooFastUntil = 0
    waistRoundWanted = false
    closeTargetCenter = nil
    promptTimeByPiece = [:]
    promptTotalTime = 0
    promptLastTick = 0
    waistBannerShownAt = 0
    closeAskedCenters = []
    lastLiveResetToken = -1
    isFinishingScan = false
    depthEstimator.resetSessionFlag()
    captureAudit.reset()
    photoPicker.reset()
    orbitTracker.reset()
    geometryPhotos.reset()

    cornerPoints.removeAll()
    cornerNodes.forEach { $0.removeFromParentNode() }
    cornerNodes.removeAll()
    segmentNodes.forEach { $0.removeFromParentNode() }
    segmentNodes.removeAll()
    wallPreviewNodes.forEach { $0.removeFromParentNode() }
    wallPreviewNodes.removeAll()
    detectedFloorY = nil
    latestFloorHit = nil
    measuredCeilingHeight = 2.7
    currentPhase = "corners"
    if isRunning {
      stopAllSessions()
      startSession()
    }
  }
}

#if canImport(RoomPlan) && !targetEnvironment(simulator)
@available(iOS 16.0, *)
final class RoomPlanBridgeDelegate: NSObject, RoomCaptureViewDelegate {
  private let onFinished: (CapturedRoom) -> Void
  private let onFailure: (String) -> Void

  init(onFinished: @escaping (CapturedRoom) -> Void, onFailure: @escaping (String) -> Void) {
    self.onFinished = onFinished
    self.onFailure = onFailure
  }

  func encode(with coder: NSCoder) {}
  required init?(coder: NSCoder) { return nil }

  func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: (any Error)?) -> Bool {
    if let error = error {
      onFailure(error.localizedDescription)
      return false
    }
    return true
  }

  func captureView(didPresent processedResult: CapturedRoom, error: (any Error)?) {
    if let error = error {
      onFailure(error.localizedDescription)
      return
    }
    onFinished(processedResult)
  }
}
#endif
