import Foundation
import UIKit
import CoreVideo
import CoreGraphics
import ImageIO
import simd

struct CapturedDepthKeyframe {
  let jpegData: Data
  let texWidth: Int
  let texHeight: Int
  let uvIsUnpadded: Bool
  let cropX0: Int
  let gridCols: Int
  let gridRows: Int
  let worldPoints: [SIMD3<Float>]
  let worldNormals: [SIMD3<Float>]
  let depths: [Float]
  let rgbGrid: [SIMD3<Float>]
  let uvGrid: [SIMD2<Float>]
  let cameraPos: SIMD3<Float>
  let cameraFwd: SIMD3<Float>
  let cameraTransform: simd_float4x4
  let invCameraTransform: simd_float4x4
  let intrinsics: simd_float3x3
  let imageWidth: Float
  let imageHeight: Float
  let orientation: CGImagePropertyOrientation
  let fitWidth: Float
  let padX: Float
  let medianRelError: Float

  /// Share of the picture with visible edges: brightness steps between neighbouring blocks of 4 x 4 grid points.
  /// Plain wall and ceiling views score under 0.12.
  func detailScore() -> Float {
    let block = 4
    let cols = gridCols / block
    let rows = gridRows / block
    guard cols >= 2, rows >= 2, rgbGrid.count == gridCols * gridRows else { return 1.0 }
    var luma = [Float](repeating: 0, count: cols * rows)
    let weights = SIMD3<Float>(0.299, 0.587, 0.114) / Float(block * block)
    for gy in 0..<(rows * block) {
      for gx in 0..<(cols * block) {
        luma[(gy / block) * cols + gx / block] += simd_dot(rgbGrid[gy * gridCols + gx], weights)
      }
    }
    var edges = 0
    for r in 0..<(rows - 1) {
      for c in 0..<(cols - 1) {
        let here = luma[r * cols + c]
        let step = max(abs(luma[r * cols + c + 1] - here), abs(luma[(r + 1) * cols + c] - here))
        if step > 0.08 { edges += 1 }
      }
    }
    return Float(edges) / Float((cols - 1) * (rows - 1))
  }

  /// The depth of this view without its photo, at the half-size grid that depth-only frames use.
  func asDepthOnlyFrame() -> CapturedDepthKeyframe {
    let cols = gridCols / 2
    let rows = gridRows / 2
    let picks = (0..<(cols * rows)).map { ($0 / cols) * 2 * gridCols + ($0 % cols) * 2 }
    return CapturedDepthKeyframe(
      jpegData: Data(),
      texWidth: 0,
      texHeight: 0,
      uvIsUnpadded: true,
      cropX0: 0,
      gridCols: cols,
      gridRows: rows,
      worldPoints: picks.map { worldPoints[$0] },
      worldNormals: picks.map { worldNormals[$0] },
      depths: picks.map { depths[$0] },
      rgbGrid: picks.map { rgbGrid[$0] },
      uvGrid: [],
      cameraPos: cameraPos,
      cameraFwd: cameraFwd,
      cameraTransform: cameraTransform,
      invCameraTransform: invCameraTransform,
      intrinsics: intrinsics,
      imageWidth: imageWidth,
      imageHeight: imageHeight,
      orientation: orientation,
      fitWidth: fitWidth,
      padX: padX,
      medianRelError: medianRelError
    )
  }
}

private struct OverlapVoxelKey: Hashable {
  let vx: Int32
  let vy: Int32
  let vz: Int32
}

private struct WallPatchKey: Hashable {
  let wallIdx: Int32
  let uCell: Int32
  let yCell: Int32
}

private struct FloorPatchKey: Hashable {
  let xCell: Int32
  let zCell: Int32
}

private struct WallSegment2D {
  let a: SIMD2<Float>
  let b: SIMD2<Float>
  let dir: SIMD2<Float>
  let len: Float
  let inwardNormal: SIMD2<Float>
}

struct ProjectedPoint {
  let zCam: Float
  let mx: Float
  let my: Float
  let u: Float
  let v: Float
  let fxGrid: Float
  let fyGrid: Float
}

final class ScanMeshBuilder {
  private var keyframes: [CapturedDepthKeyframe] = []
  private let maxKeyframes = 64
  // Photos closer than this to an existing one, in both position and direction, count as the same view.
  private static let keyframeMinSpacingM: Float = 0.45
  private static let keyframeMinAngleCos: Float = cos(Float(18.0 * .pi / 180.0))
  // While many slots are free, a view that mostly waits for a photo may be this close to an existing one.
  private static let neededMinSpacingM: Float = 0.30
  private static let neededMinAngleCos: Float = cos(Float(12.0 * .pi / 180.0))
  private static let neededMinShare: Float = 0.60
  private static let neededMaxKeyframes = 48
  // Photo slots kept for views within 20 degrees of level. Walls at eye height are what people look at.
  private static let eyeLevelSlots = 28
  private static let eyeLevelMaxSin: Float = sin(Float(20.0 * .pi / 180.0))

  // Photos of plain wall or ceiling hold little to see, but the cloud room has a hole where there is no photo at all.
  // They may use free slots. Once the slots are full, all but a few make room for views with more to see.
  private static let blankDetailScore: Float = 0.12
  private static let keptBlankKeyframes = 4
  // Around a view skipped as blank, no new photo is tried. Tighter than the photo spacing: furniture may be just beside it.
  private static let skippedBlankSpacingM: Float = 0.30
  private static let skippedBlankAngleCos: Float = cos(Float(12.0 * .pi / 180.0))
  private var skippedBlankViews: [(pos: SIMD3<Float>, fwd: SIMD3<Float>)] = []

  /// Where the latest view without a photo was taken, and how much of it waits for one.
  private var photoNeed: (pos: SIMD3<Float>, share: Float)?

  private var depthOnlyFrames: [CapturedDepthKeyframe] = []
  private let maxDepthOnlyFrames = 140
  private var cachedMinDepthPairScore: Float = Float.greatestFiniteMagnitude
  private var cachedMinDepthPairI: Int = -1
  private var cachedMinDepthPairJ: Int = -1
  /// Set by `refineOutline`, also used by `refineCeilingHeight`, and cleared by the `buildAndSaveScanMesh` call that follows it.
  private var pendingAlignment: (keyframes: [AlignedKeyframeInput], depthOnly: [AlignedKeyframeInput])?

  var keyframeCount: Int {
    keyframes.count
  }

  var isPhotoLimitReached: Bool {
    keyframes.count >= maxKeyframes
  }

  var depthOnlyFrameCount: Int {
    depthOnlyFrames.count
  }

  func reset() {
    keyframes.removeAll()
    skippedBlankViews.removeAll()
    photoNeed = nil
    depthOnlyFrames.removeAll()
    pendingAlignment = nil
    cachedMinDepthPairScore = Float.greatestFiniteMagnitude
    cachedMinDepthPairI = -1
    cachedMinDepthPairJ = -1
  }

  private func recomputeMinDepthPair() {
    cachedMinDepthPairScore = Float.greatestFiniteMagnitude
    cachedMinDepthPairI = -1
    cachedMinDepthPairJ = -1
    guard depthOnlyFrames.count >= 2 else { return }
    for i in 0..<depthOnlyFrames.count {
      for j in (i + 1)..<depthOnlyFrames.count {
        let score = Self.viewPairDistance(
          posA: depthOnlyFrames[i].cameraPos,
          fwdA: depthOnlyFrames[i].cameraFwd,
          posB: depthOnlyFrames[j].cameraPos,
          fwdB: depthOnlyFrames[j].cameraFwd
        )
        if score < cachedMinDepthPairScore {
          cachedMinDepthPairScore = score
          cachedMinDepthPairI = i
          cachedMinDepthPairJ = j
        }
      }
    }
  }

  private static func viewPairDistance(
    posA: SIMD3<Float>,
    fwdA: SIMD3<Float>,
    posB: SIMD3<Float>,
    fwdB: SIMD3<Float>
  ) -> Float {
    let dist = simd_distance(posA, posB)
    let angle = acos(max(-1.0, min(1.0, simd_dot(fwdA, fwdB))))
    return dist + angle * 1.4
  }

  private static func isEyeLevel(_ fwd: SIMD3<Float>) -> Bool {
    return abs(fwd.y) < eyeLevelMaxSin
  }

  /// With every slot taken: the closest pair of photos, one of which a new view may replace. Eye-level photos are
  /// left out while there are no more than `eyeLevelSlots` of them. `fillsReserve` means the new view is an
  /// eye-level one that is still short of that number, so it goes in even if it is not a far-away view.
  private func closestReplaceablePair(newFwd: SIMD3<Float>) -> (i: Int, j: Int, score: Float, fillsReserve: Bool)? {
    let eyeLevelCount = keyframes.reduce(0) { $0 + (Self.isEyeLevel($1.cameraFwd) ? 1 : 0) }
    let newIsEyeLevel = Self.isEyeLevel(newFwd)
    let fillsReserve = newIsEyeLevel && eyeLevelCount < Self.eyeLevelSlots
    let protectsEyeLevel = fillsReserve || (!newIsEyeLevel && eyeLevelCount <= Self.eyeLevelSlots)
    let pool = keyframes.indices.filter { !(protectsEyeLevel && Self.isEyeLevel(keyframes[$0].cameraFwd)) }

    var best: (i: Int, j: Int, score: Float, fillsReserve: Bool)?
    for a in 0..<pool.count {
      for b in (a + 1)..<pool.count {
        let score = Self.viewPairDistance(
          posA: keyframes[pool[a]].cameraPos,
          fwdA: keyframes[pool[a]].cameraFwd,
          posB: keyframes[pool[b]].cameraPos,
          fwdB: keyframes[pool[b]].cameraFwd
        )
        if score < (best?.score ?? Float.greatestFiniteMagnitude) {
          best = (pool[a], pool[b], score, fillsReserve)
        }
      }
    }
    return best
  }

  func notePhotoNeed(share: Float, at cameraPos: SIMD3<Float>, isPhoto: Bool) {
    photoNeed = isPhoto ? nil : (cameraPos, share)
  }

  /// The photo to replace first when every slot is taken: the spare photo of plain wall closest to any other photo.
  private func spareBlankIndex() -> Int? {
    let blanks = keyframes.indices.filter { Self.isBlank(keyframes[$0]) }
    guard blanks.count > Self.keptBlankKeyframes else { return nil }
    var best: (index: Int, score: Float)?
    for i in blanks {
      for j in keyframes.indices where j != i {
        let score = Self.viewPairDistance(
          posA: keyframes[i].cameraPos,
          fwdA: keyframes[i].cameraFwd,
          posB: keyframes[j].cameraPos,
          fwdB: keyframes[j].cameraFwd
        )
        if score < (best?.score ?? Float.greatestFiniteMagnitude) {
          best = (i, score)
        }
      }
    }
    return best?.index
  }

  func shouldCaptureKeyframe(cameraTransform: simd_float4x4) -> Bool {
    if keyframes.isEmpty {
      return true
    }
    let camPos = SIMD3<Float>(
      cameraTransform.columns.3.x,
      cameraTransform.columns.3.y,
      cameraTransform.columns.3.z
    )
    let rawFwd = SIMD3<Float>(
      -cameraTransform.columns.2.x,
      -cameraTransform.columns.2.y,
      -cameraTransform.columns.2.z
    )
    let fLen = simd_length(rawFwd)
    let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)

    for view in skippedBlankViews
    where simd_distance(camPos, view.pos) < Self.skippedBlankSpacingM
      && simd_dot(camFwd, view.fwd) > Self.skippedBlankAngleCos {
      return false
    }

    var mayTakeCloserView = false
    if let need = photoNeed, keyframes.count < Self.neededMaxKeyframes {
      mayTakeCloserView = need.share >= Self.neededMinShare && simd_distance(need.pos, camPos) < 0.20
    }

    var minNewScore = Float.greatestFiniteMagnitude
    for kf in keyframes {
      let dist = simd_distance(camPos, kf.cameraPos)
      let dot = simd_dot(camFwd, kf.cameraFwd)
      if dist < Self.keyframeMinSpacingM && dot > Self.keyframeMinAngleCos {
        if kf.medianRelError > 0.09 { return true }
        guard mayTakeCloserView,
              dist >= Self.neededMinSpacingM || dot <= Self.neededMinAngleCos else { return false }
      }
      let pairScore = Self.viewPairDistance(posA: camPos, fwdA: camFwd, posB: kf.cameraPos, fwdB: kf.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if keyframes.count < maxKeyframes {
      return true
    }

    if spareBlankIndex() != nil { return true }
    guard let pair = closestReplaceablePair(newFwd: camFwd) else { return false }
    return pair.fillsReserve || minNewScore > pair.score * 1.35
  }

  private static func isBlank(_ kf: CapturedDepthKeyframe) -> Bool {
    return kf.detailScore() < blankDetailScore
  }

  /// Returns "blank" when the photo was skipped for showing only plain wall or ceiling. Its depth is kept.
  @discardableResult
  func addKeyframe(_ kf: CapturedDepthKeyframe) -> String {
    let isBlank = Self.isBlank(kf)
    var minNewScore = Float.greatestFiniteMagnitude
    for i in 0..<keyframes.count {
      let ex = keyframes[i]
      let dist = simd_distance(kf.cameraPos, ex.cameraPos)
      let dot = simd_dot(kf.cameraFwd, ex.cameraFwd)
      if dist < Self.keyframeMinSpacingM && dot > Self.keyframeMinAngleCos {
        if kf.medianRelError < ex.medianRelError * 0.85 && (!isBlank || Self.isBlank(ex)) {
          keyframes[i] = kf
          return "upgraded"
        }
        // `shouldCaptureKeyframe` let this view through because much of it still had no photo
        let isCloserView = dist >= Self.neededMinSpacingM || dot <= Self.neededMinAngleCos
        guard isCloserView, keyframes.count < Self.neededMaxKeyframes else { return "duplicate" }
      }
      let pairScore = Self.viewPairDistance(posA: kf.cameraPos, fwdA: kf.cameraFwd, posB: ex.cameraPos, fwdB: ex.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if isBlank && keyframes.count >= maxKeyframes {
      skippedBlankViews.append((pos: kf.cameraPos, fwd: kf.cameraFwd))
      addDepthFrame(kf.asDepthOnlyFrame())
      return "blank"
    }

    if keyframes.count < maxKeyframes {
      keyframes.append(kf)
      return "added"
    }

    if let spare = spareBlankIndex() {
      addDepthFrame(keyframes[spare].asDepthOnlyFrame())
      keyframes[spare] = kf
      return "replaced"
    }

    guard let pair = closestReplaceablePair(newFwd: kf.cameraFwd),
          pair.fillsReserve || minNewScore > pair.score * 1.20 else { return "rejected_dense" }
    let replaceIdx = keyframes[pair.i].medianRelError >= keyframes[pair.j].medianRelError ? pair.i : pair.j
    keyframes[replaceIdx] = kf
    return "replaced"
  }

  func shouldCaptureDepthFrame(cameraTransform: simd_float4x4) -> Bool {
    if depthOnlyFrames.isEmpty && keyframes.isEmpty {
      return true
    }
    let camPos = SIMD3<Float>(
      cameraTransform.columns.3.x,
      cameraTransform.columns.3.y,
      cameraTransform.columns.3.z
    )
    let rawFwd = SIMD3<Float>(
      -cameraTransform.columns.2.x,
      -cameraTransform.columns.2.y,
      -cameraTransform.columns.2.z
    )
    let fLen = simd_length(rawFwd)
    let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)
    let cos3_5 = cos(Float(3.5 * .pi / 180.0))
    let cos6_5 = cos(Float(6.5 * .pi / 180.0))

    for kf in keyframes {
      let dist = simd_distance(camPos, kf.cameraPos)
      let dot = simd_dot(camFwd, kf.cameraFwd)
      if dist < 0.08 && dot > cos3_5 {
        return false
      }
    }

    var minNewScore = Float.greatestFiniteMagnitude
    for df in depthOnlyFrames {
      let dist = simd_distance(camPos, df.cameraPos)
      let dot = simd_dot(camFwd, df.cameraFwd)
      if dist < 0.15 && dot > cos6_5 {
        return df.medianRelError > 0.075
      }
      let pairScore = Self.viewPairDistance(posA: camPos, fwdA: camFwd, posB: df.cameraPos, fwdB: df.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if depthOnlyFrames.count < maxDepthOnlyFrames {
      return true
    }
    return minNewScore > cachedMinDepthPairScore * 1.25
  }

  @discardableResult
  func addDepthFrame(_ df: CapturedDepthKeyframe) -> String {
    let cos6_5 = cos(Float(6.5 * .pi / 180.0))
    var minNewScore = Float.greatestFiniteMagnitude
    for i in 0..<depthOnlyFrames.count {
      let ex = depthOnlyFrames[i]
      let dist = simd_distance(df.cameraPos, ex.cameraPos)
      let dot = simd_dot(df.cameraFwd, ex.cameraFwd)
      if dist < 0.15 && dot > cos6_5 {
        if df.medianRelError < ex.medianRelError * 0.85 {
          depthOnlyFrames[i] = df
          if depthOnlyFrames.count >= maxDepthOnlyFrames {
            recomputeMinDepthPair()
          }
          return "upgraded"
        }
        return "duplicate"
      }
      let pairScore = Self.viewPairDistance(posA: df.cameraPos, fwdA: df.cameraFwd, posB: ex.cameraPos, fwdB: ex.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if depthOnlyFrames.count < maxDepthOnlyFrames {
      depthOnlyFrames.append(df)
      if depthOnlyFrames.count >= maxDepthOnlyFrames {
        recomputeMinDepthPair()
      }
      return "added"
    }

    guard cachedMinDepthPairI >= 0,
          cachedMinDepthPairJ >= 0,
          cachedMinDepthPairI < depthOnlyFrames.count,
          cachedMinDepthPairJ < depthOnlyFrames.count,
          minNewScore > cachedMinDepthPairScore * 1.15 else {
      return "rejected_dense"
    }
    let replaceIdx = depthOnlyFrames[cachedMinDepthPairI].medianRelError >= depthOnlyFrames[cachedMinDepthPairJ].medianRelError
      ? cachedMinDepthPairI
      : cachedMinDepthPairJ
    depthOnlyFrames[replaceIdx] = df
    recomputeMinDepthPair()
    return "replaced"
  }

  /// Edge-preserving bilateral filter + 1-pixel silhouette erosion around depth jumps.
  private static func filterKeyframeGrid(
    _ kf: CapturedDepthKeyframe
  ) -> (points: [SIMD3<Float>], depths: [Float], validMask: [Bool]) {
    let cols = kf.gridCols
    let rows = kf.gridRows
    let count = cols * rows
    guard count > 0, kf.depths.count == count, kf.worldPoints.count == count else {
      return (kf.worldPoints, kf.depths, [Bool](repeating: false, count: kf.depths.count))
    }

    var curDepths = kf.depths
    var curPoints = kf.worldPoints

    for _ in 0..<2 {
      var nextPoints = curPoints
      var nextDepths = curDepths

      for r in 0..<rows {
        for c in 0..<cols {
          let idx = r * cols + c
          let z = curDepths[idx]
          guard z >= 0.40 && z <= 5.2 else { continue }
          let maxDelta = 0.06 * z
          let sigma = max(1e-4, 0.03 * z)
          var accZ: Float = z * 4.0
          var wSum: Float = 4.0

          for dr in -1...1 {
            let nr = r + dr
            guard nr >= 0 && nr < rows else { continue }
            for dc in -1...1 {
              if dr == 0 && dc == 0 { continue }
              let nc = c + dc
              guard nc >= 0 && nc < cols else { continue }
              let nz = curDepths[nr * cols + nc]
              let dz = abs(nz - z)
              if nz >= 0.40 && nz <= 5.2 && dz <= maxDelta {
                let spatialW: Float = (dr == 0 || dc == 0) ? 2.0 : 1.0
                let rangeRatio = dz / sigma
                let rangeW = exp(-0.5 * rangeRatio * rangeRatio)
                let w = spatialW * rangeW
                accZ += nz * w
                wSum += w
              }
            }
          }

          let smoothZ = accZ / wSum
          nextDepths[idx] = smoothZ
          nextPoints[idx] = kf.cameraPos + (curPoints[idx] - kf.cameraPos) * (smoothZ / z)
        }
      }

      curDepths = nextDepths
      curPoints = nextPoints
    }

    var validMask = [Bool](repeating: true, count: count)

    for r in 0..<rows {
      for c in 0..<cols {
        let idx = r * cols + c
        let z = curDepths[idx]
        if z < 0.40 || z > 5.2 {
          validMask[idx] = false
          continue
        }
        if Float(r) / Float(max(1, rows)) >= 0.88 && z < 0.75 {
          validMask[idx] = false
          continue
        }
        let thresh = 0.14 * z
        var hasJump = false
        for (dr, dc) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
          let nr = r + dr
          let nc = c + dc
          if nr < 0 || nr >= rows || nc < 0 || nc >= cols { continue }
          let nz = curDepths[nr * cols + nc]
          if nz < 0.40 || nz > 5.2 || abs(nz - z) > thresh {
            hasJump = true
            break
          }
        }
        if hasJump {
          validMask[idx] = false
        }
      }
    }

    return (curPoints, curDepths, validMask)
  }

  /// Exact world -> sensor -> model -> texture UV projection matching NeuralDepthEstimator.
  static func projectWorldPoint(
    _ p: SIMD3<Float>,
    into kf: CapturedDepthKeyframe
  ) -> ProjectedPoint? {
    let pCam = kf.invCameraTransform * SIMD4<Float>(p.x, p.y, p.z, 1.0)
    let zCam = -pCam.z
    guard zCam >= 0.30 && zCam <= 5.6 else { return nil }

    let fx = kf.intrinsics[0][0]
    let fy = kf.intrinsics[1][1]
    let cx = kf.intrinsics[2][0]
    let cy = kf.intrinsics[2][1]
    guard fx > 1, fy > 1 else { return nil }

    let su = fx * (pCam.x / zCam) + cx
    let sv = cy - fy * (pCam.y / zCam)
    guard su >= 2.0 && su <= kf.imageWidth - 2.0 &&
          sv >= 2.0 && sv <= kf.imageHeight - 2.0 else {
      return nil
    }

    let mPt = NeuralDepthEstimator.sensorToModel(
      u: su,
      v: sv,
      origW: kf.imageWidth,
      origH: kf.imageHeight,
      orientation: kf.orientation,
      fitW: kf.fitWidth,
      padX: kf.padX
    )
    let mx = mPt.x
    let my = mPt.y
    let modelH = Float(NeuralDepthEstimator.modelHeight)

    let uCoord: Float
    let vCoord: Float
    if kf.uvIsUnpadded {
      uCoord = (mx - kf.padX) / max(1.0, kf.fitWidth)
      vCoord = my / modelH
    } else {
      uCoord = (mx - Float(kf.cropX0)) / max(1.0, Float(kf.texWidth))
      vCoord = my / max(1.0, Float(kf.texHeight))
    }

    let xMin = kf.padX + 8.0
    let xMax = kf.padX + kf.fitWidth - 8.0
    let yMin: Float = 8.0
    let yMax = modelH - 8.0
    let fxGrid = ((mx - xMin) / max(1.0, xMax - xMin)) * Float(kf.gridCols) - 0.5
    let fyGrid = ((my - yMin) / max(1.0, yMax - yMin)) * Float(kf.gridRows) - 0.5

    return ProjectedPoint(
      zCam: zCam,
      mx: mx,
      my: my,
      u: uCoord,
      v: vCoord,
      fxGrid: fxGrid,
      fyGrid: fyGrid
    )
  }

  /// Projection allowing points near or slightly outside image borders so mesh triangles are never dropped.
  static func projectWorldPointAllowEdge(
    _ p: SIMD3<Float>,
    into kf: CapturedDepthKeyframe
  ) -> ProjectedPoint? {
    let pCam = kf.invCameraTransform * SIMD4<Float>(p.x, p.y, p.z, 1.0)
    let zCam = -pCam.z
    guard zCam >= 0.15 && zCam <= 8.0 else { return nil }

    let fx = kf.intrinsics[0][0]
    let fy = kf.intrinsics[1][1]
    let cx = kf.intrinsics[2][0]
    let cy = kf.intrinsics[2][1]
    guard fx > 1, fy > 1 else { return nil }

    let su = fx * (pCam.x / zCam) + cx
    let sv = cy - fy * (pCam.y / zCam)

    let mPt = NeuralDepthEstimator.sensorToModel(
      u: su,
      v: sv,
      origW: kf.imageWidth,
      origH: kf.imageHeight,
      orientation: kf.orientation,
      fitW: kf.fitWidth,
      padX: kf.padX
    )
    let mx = mPt.x
    let my = mPt.y
    let modelH = Float(NeuralDepthEstimator.modelHeight)

    let uCoord: Float
    let vCoord: Float
    if kf.uvIsUnpadded {
      uCoord = (mx - kf.padX) / max(1.0, kf.fitWidth)
      vCoord = my / modelH
    } else {
      uCoord = (mx - Float(kf.cropX0)) / max(1.0, Float(kf.texWidth))
      vCoord = my / max(1.0, Float(kf.texHeight))
    }

    let xMin = kf.padX + 8.0
    let xMax = kf.padX + kf.fitWidth - 8.0
    let yMin: Float = 8.0
    let yMax = modelH - 8.0
    let fxGrid = ((mx - xMin) / max(1.0, xMax - xMin)) * Float(kf.gridCols) - 0.5
    let fyGrid = ((my - yMin) / max(1.0, yMax - yMin)) * Float(kf.gridRows) - 0.5

    return ProjectedPoint(
      zCam: zCam,
      mx: mx,
      my: my,
      u: uCoord,
      v: vCoord,
      fxGrid: fxGrid,
      fyGrid: fyGrid
    )
  }

  /// Generates a 256x256 quantized 16x16x16 RGB color-cube atlas (4x4 tiles) for gap-fill triangles.
  private static func makeColorCubeAtlasJPEG() -> Data? {
    let dim = 256
    let bpr = dim * 4
    var bgra = [UInt8](repeating: 255, count: bpr * dim)

    for b4 in 0..<16 {
      for g4 in 0..<16 {
        for r4 in 0..<16 {
          let tileX = (b4 & 3) * 16 + r4
          let tileY = (b4 >> 2) * 16 + g4
          let rVal = UInt8(r4 * 17)
          let gVal = UInt8(g4 * 17)
          let bVal = UInt8(b4 * 17)
          for py in (tileY * 4)..<(tileY * 4 + 4) {
            let rowBase = py * bpr
            for px in (tileX * 4)..<(tileX * 4 + 4) {
              let off = rowBase + px * 4
              bgra[off] = bVal
              bgra[off + 1] = gVal
              bgra[off + 2] = rVal
              bgra[off + 3] = 255
            }
          }
        }
      }
    }

    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    guard let cgImg: CGImage = bgra.withUnsafeMutableBytes({ rawPtr -> CGImage? in
      guard let ptr = rawPtr.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: dim,
              height: dim,
              bitsPerComponent: 8,
              bytesPerRow: bpr,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else {
        return nil
      }
      return ctx.makeImage()
    }) else {
      return nil
    }

    return UIImage(cgImage: cgImg).jpegData(compressionQuality: 0.90)
  }

  @inline(__always)
  private static func colorCubeUV(for rgb: SIMD3<Float>) -> (Float, Float) {
    let r4 = max(0, min(15, Int(round(max(Float(0.0), min(Float(1.0), rgb.x)) * Float(15.0)))))
    let g4 = max(0, min(15, Int(round(max(Float(0.0), min(Float(1.0), rgb.y)) * Float(15.0)))))
    let b4 = max(0, min(15, Int(round(max(Float(0.0), min(Float(1.0), rgb.z)) * Float(15.0)))))
    let tileX = (b4 & 3) * 16 + r4
    let tileY = (b4 >> 2) * 16 + g4
    return (
      (Float(tileX) * 4.0 + 2.0) / 256.0,
      (Float(tileY) * 4.0 + 2.0) / 256.0
    )
  }

  private static func sampleAlignedDepth(
    kf: CapturedDepthKeyframe,
    depths: [Float],
    validMask: [Bool],
    fxGrid: Float,
    fyGrid: Float
  ) -> Float? {
    let cols = kf.gridCols
    let rows = kf.gridRows
    guard fxGrid >= -0.49 && fxGrid <= Float(cols - 1) + 0.49 &&
          fyGrid >= -0.49 && fyGrid <= Float(rows - 1) + 0.49 else {
      return nil
    }
    let c0 = Int(floor(fxGrid))
    let r0 = Int(floor(fyGrid))
    let c1 = c0 + 1
    let r1 = r0 + 1

    if c0 >= 0 && r0 >= 0 && c1 < cols && r1 < rows {
      let tx = fxGrid - Float(c0)
      let ty = fyGrid - Float(r0)

      let i00 = r0 * cols + c0
      let i10 = r0 * cols + c1
      let i01 = r1 * cols + c0
      let i11 = r1 * cols + c1

      if validMask[i00], validMask[i10], validMask[i01], validMask[i11] {
        let z00 = depths[i00]
        let z10 = depths[i10]
        let z01 = depths[i01]
        let z11 = depths[i11]
        if z00 >= 0.40 && z00 <= 5.2 &&
           z10 >= 0.40 && z10 <= 5.2 &&
           z01 >= 0.40 && z01 <= 5.2 &&
           z11 >= 0.40 && z11 <= 5.2 {
          let minZ = min(min(z00, z10), min(z01, z11))
          let maxZ = max(max(z00, z10), max(z01, z11))
          if (maxZ - minZ) <= 0.16 * minZ {
            let w00 = (1.0 - tx) * (1.0 - ty)
            let w10 = tx * (1.0 - ty)
            let w01 = (1.0 - tx) * ty
            let w11 = tx * ty
            return z00 * w00 + z10 * w10 + z01 * w01 + z11 * w11
          }
        }
      }
    }

    let nc = max(0, min(cols - 1, Int(round(fxGrid))))
    let nr = max(0, min(rows - 1, Int(round(fyGrid))))
    let nIdx = nr * cols + nc
    let nz = depths[nIdx]
    guard validMask[nIdx] && nz >= 0.40 && nz <= 5.2 else {
      return nil
    }
    return nz
  }

  static func sampleKeyframeRGB(
    kf: CapturedDepthKeyframe,
    fxGrid: Float,
    fyGrid: Float
  ) -> SIMD3<Float>? {
    let cols = kf.gridCols
    let rows = kf.gridRows
    guard cols >= 2, rows >= 2, kf.rgbGrid.count == cols * rows,
          fxGrid >= 0.0 && fxGrid < Float(cols - 1) &&
          fyGrid >= 0.0 && fyGrid < Float(rows - 1) else {
      return nil
    }
    let c0 = Int(floor(fxGrid))
    let r0 = Int(floor(fyGrid))
    let tx = fxGrid - Float(c0)
    let ty = fyGrid - Float(r0)
    let i00 = r0 * cols + c0
    let i10 = i00 + 1
    let i01 = i00 + cols
    let i11 = i01 + 1
    let w00 = (1.0 - tx) * (1.0 - ty)
    let w10 = tx * (1.0 - ty)
    let w01 = (1.0 - tx) * ty
    let w11 = tx * ty
    return kf.rgbGrid[i00] * w00 + kf.rgbGrid[i10] * w10 + kf.rgbGrid[i01] * w01 + kf.rgbGrid[i11] * w11
  }

  /// Assumes `inputBuf` (kCVPixelFormatType_32BGRA) is already locked `.readOnly`.
  static func encodeCroppedJPEG(
    inputBuf: CVPixelBuffer,
    padX: Float,
    fitWidth: Float
  ) -> (data: Data, width: Int, height: Int, cropX0: Int)? {
    guard let baseAddr = CVPixelBufferGetBaseAddress(inputBuf) else { return nil }
    let bufW = CVPixelBufferGetWidth(inputBuf)
    let bufH = CVPixelBufferGetHeight(inputBuf)
    let bpr = CVPixelBufferGetBytesPerRow(inputBuf)
    guard bufW >= 32, bufH >= 32 else { return nil }

    let cropX0 = max(0, min(bufW - 16, Int(round(padX))))
    let cropW = max(16, min(bufW - cropX0, Int(round(fitWidth))))
    let cropH = bufH
    let dstBpr = cropW * 4

    var bgra = [UInt8](repeating: 0, count: dstBpr * cropH)
    for row in 0..<cropH {
      let srcRow = baseAddr.advanced(by: row * bpr + cropX0 * 4).assumingMemoryBound(to: UInt8.self)
      bgra.withUnsafeMutableBytes { dstPtr in
        if let dstBase = dstPtr.baseAddress {
          memcpy(dstBase.advanced(by: row * dstBpr), srcRow, dstBpr)
        }
      }
    }

    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    guard let cgImg: CGImage = bgra.withUnsafeMutableBytes({ rawPtr -> CGImage? in
      guard let ptr = rawPtr.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: cropW,
              height: cropH,
              bitsPerComponent: 8,
              bytesPerRow: dstBpr,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else {
        return nil
      }
      return ctx.makeImage()
    }),
    let jpeg = UIImage(cgImage: cgImg).jpegData(compressionQuality: 0.80) else {
      return nil
    }

    return (data: jpeg, width: cropW, height: cropH, cropX0: cropX0)
  }

  /// Encodes the full unpadded BGRA `pixelBuf` (already locked `.readOnly`) as JPEG.
  static func encodeFullJPEG(
    pixelBuf: CVPixelBuffer,
    quality: CGFloat = 0.84
  ) -> (data: Data, width: Int, height: Int)? {
    guard let baseAddr = CVPixelBufferGetBaseAddress(pixelBuf) else { return nil }
    let width = CVPixelBufferGetWidth(pixelBuf)
    let height = CVPixelBufferGetHeight(pixelBuf)
    let srcBpr = CVPixelBufferGetBytesPerRow(pixelBuf)
    guard width >= 32, height >= 32 else { return nil }

    let dstBpr = width * 4
    var bgra = [UInt8](repeating: 0, count: dstBpr * height)
    bgra.withUnsafeMutableBytes { dstPtr in
      guard let dstBase = dstPtr.baseAddress else { return }
      for row in 0..<height {
        let srcRow = baseAddr.advanced(by: row * srcBpr)
        memcpy(dstBase.advanced(by: row * dstBpr), srcRow, dstBpr)
      }
    }

    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    guard let cgImg: CGImage = bgra.withUnsafeMutableBytes({ rawPtr -> CGImage? in
      guard let ptr = rawPtr.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: width,
              height: height,
              bitsPerComponent: 8,
              bytesPerRow: dstBpr,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else {
        return nil
      }
      return ctx.makeImage()
    }),
    let jpeg = UIImage(cgImage: cgImg).jpegData(compressionQuality: quality) else {
      return nil
    }

    return (data: jpeg, width: width, height: height)
  }

  @inline(__always)
  private static func smoothFalloff(_ x: Float, fullBelow a: Float, zeroAbove b: Float) -> Float {
    if x <= a { return 1.0 }
    if x >= b { return 0.0 }
    let t = (x - a) / max(1e-5, b - a)
    return 1.0 - t * t * (3.0 - 2.0 * t)
  }

  private static func signedArea2D(_ poly: [SIMD2<Float>]) -> Float {
    var sum: Float = 0
    for i in 0..<poly.count {
      let a = poly[i]
      let b = poly[(i + 1) % poly.count]
      sum += a.x * b.y - b.x * a.y
    }
    return sum * 0.5
  }

  private static func luma(_ rgb: SIMD3<Float>) -> Float {
    return 0.299 * rgb.x + 0.587 * rgb.y + 0.114 * rgb.z
  }

  private static func pointInsideOrNearPolygon(
    _ p: SIMD2<Float>,
    polygon: [SIMD2<Float>],
    margin: Float
  ) -> Bool {
    guard polygon.count >= 3 else { return true }
    var inside = false
    var j = polygon.count - 1
    let marginSq = margin * margin

    for i in 0..<polygon.count {
      let a = polygon[i]
      let b = polygon[j]
      if ((a.y > p.y) != (b.y > p.y)) &&
          (p.x < (b.x - a.x) * (p.y - a.y) / ((b.y - a.y) + 1e-6) + a.x) {
        inside.toggle()
      }
      j = i
    }
    if inside { return true }

    for i in 0..<polygon.count {
      let a = polygon[i]
      let b = polygon[(i + 1) % polygon.count]
      let ab = b - a
      let lenSq = simd_length_squared(ab)
      let distSq: Float
      if lenSq < 1e-6 {
        distSq = simd_length_squared(p - a)
      } else {
        let t = max(0.0, min(1.0, simd_dot(p - a, ab) / lenSq))
        distSq = simd_length_squared(p - (a + ab * t))
      }
      if distSq <= marginSq {
        return true
      }
    }
    return false
  }

  private static func applySpatialAffineDepthTransform(
    _ kf: CapturedDepthKeyframe,
    points: [SIMD3<Float>],
    depths: [Float],
    s: Float,
    t: Float,
    gu: Float = 0.0,
    gv: Float = 0.0
  ) -> (points: [SIMD3<Float>], depths: [Float]) {
    let cols = max(1, kf.gridCols)
    let rows = max(1, kf.gridRows)
    let denomC = Float(max(1, cols - 1))
    let denomR = Float(max(1, rows - 1))
    let limit = min(depths.count, points.count)
    var outPoints = points
    var outDepths = depths

    for r in 0..<rows {
      let vn = Float(r) / denomR - 0.5
      for c in 0..<cols {
        let i = r * cols + c
        guard i < limit else { continue }
        let z = depths[i]
        guard z >= 0.40 && z <= 5.2 else { continue }
        let un = Float(c) / denomC - 0.5
        let sLocal = max(Float(0.45), min(Float(2.20), s + gu * un + gv * vn))
        let invZNew = sLocal * (1.0 / z) + t
        guard invZNew > 0.14 else { continue }
        let zNew = max(Float(0.38), min(Float(5.4), 1.0 / invZNew))
        outDepths[i] = zNew
        outPoints[i] = kf.cameraPos + (points[i] - kf.cameraPos) * (zNew / z)
      }
    }
    return (outPoints, outDepths)
  }

  private static func solve4x4(_ A: [[Double]], _ b: [Double]) -> [Double]? {
    var M = [[Double]](repeating: [Double](repeating: 0.0, count: 5), count: 4)
    for r in 0..<4 {
      for c in 0..<4 { M[r][c] = A[r][c] }
      M[r][4] = b[r]
    }
    for i in 0..<4 {
      var piv = i
      for r in (i + 1)..<4 {
        if abs(M[r][i]) > abs(M[piv][i]) { piv = r }
      }
      if piv != i { M.swapAt(i, piv) }
      guard abs(M[i][i]) >= 1e-9 else { return nil }
      for r in (i + 1)..<4 {
        let factor = M[r][i] / M[i][i]
        for c in i..<5 { M[r][c] -= factor * M[i][c] }
      }
    }
    var x = [Double](repeating: 0.0, count: 4)
    for i in stride(from: 3, through: 0, by: -1) {
      var sum = M[i][4]
      for c in (i + 1)..<4 { sum -= M[i][c] * x[c] }
      x[i] = sum / M[i][i]
    }
    return x
  }

  /// 2-stage global multi-view alignment:
  /// Stage 1 solves a global log-scale graph anchored strictly to clean flat floor views.
  /// Stage 2 runs 4-DOF Huber-Ridge bundle adjustment over scale, inverse-depth shift, and spatial tilt.
  private static func alignAllKeyframes(
    keyframes: [CapturedDepthKeyframe],
    filtered: [(points: [SIMD3<Float>], depths: [Float], validMask: [Bool])],
    floorY: Float
  ) -> [AlignedKeyframeInput] {
    let kCount = keyframes.count
    let rawPoints = filtered.map(\.points)
    let rawDepths = filtered.map(\.depths)
    let validMasks = filtered.map(\.validMask)
    var alignedPoints = rawPoints
    var alignedDepths = rawDepths

    // Stage 0: Strict flat floor anchors (only keyframes with crisp flat floor views, IQR < 0.15)
    var floorAnchor = [Double](repeating: 0.0, count: kCount)
    var floorWeight = [Double](repeating: 0.0, count: kCount)
    typealias Obs4 = (x0: Double, x1: Double, x2: Double, x3: Double, y: Double, w: Double)
    var floorObsPerKf = [[Obs4]](repeating: [], count: kCount)

    for k in 0..<kCount {
      let kf = keyframes[k]
      let pts = rawPoints[k]
      let dps = rawDepths[k]
      let valid = validMasks[k]
      let count = min(dps.count, min(pts.count, min(valid.count, kf.worldNormals.count)))
      let cols = max(1, kf.gridCols)
      let rows = max(1, kf.gridRows)
      let denomC = Double(max(1, cols - 1))
      let denomR = Double(max(1, rows - 1))
      let cy = kf.cameraPos.y
      var lms: [Double] = []
      var obsList: [Obs4] = []

      var r = 0
      while r < rows {
        let vn = Double(r) / denomR - 0.5
        var c = 0
        while c < cols {
          let i = r * cols + c
          if i < count && valid[i] {
            let z = dps[i]
            if z >= 0.40 && z <= 5.2 {
              let py = pts[i].y
              if kf.worldNormals[i].y > 0.75 && abs(py - floorY) <= 0.45 {
                let dy = cy - py
                let tdy = cy - floorY
                if dy > 0.30 && tdy > 0.30 {
                  let mult = tdy / dy
                  if mult >= 0.65 && mult <= 1.55 {
                    lms.append(log(Double(mult)))
                    let un = Double(c) / denomC - 0.5
                    let iz = 1.0 / Double(z)
                    obsList.append((iz, 1.0, un * iz, vn * iz, 1.0 / Double(z * mult), 1.0))
                  }
                }
              }
            }
          }
          c += 2
        }
        r += 2
      }

      if lms.count >= 400 {
        lms.sort()
        let iqr = lms[(lms.count * 3) / 4] - lms[lms.count / 4]
        if iqr < 0.15 {
          floorAnchor[k] = lms[lms.count / 2]
          floorWeight[k] = 5.0
          floorObsPerKf[k] = obsList
        }
      }
    }

    // Stage 1: Global Log-Scale Graph (2 outer re-projections x 50 Huber Gauss-Seidel passes, occlusion-safe)
    var logM = [Double](repeating: 0.0, count: kCount)
    if kCount >= 2 {
      for _ in 0..<2 {
        var edges: [(a: Int, b: Int, logRatio: Double, w: Double)] = []
        for a in 0..<kCount {
          let kfA = keyframes[a]
          let dpsA = alignedDepths[a]
          let validA = validMasks[a]
          let colsA = kfA.gridCols
          let rowsA = kfA.gridRows
          guard colsA > 0, rowsA > 0,
                kfA.worldNormals.count == colsA * rowsA,
                kfA.rgbGrid.count == colsA * rowsA else {
            continue
          }
          for b in 0..<kCount where b != a {
            let kfB = keyframes[b]
            let camDist = simd_distance(kfA.cameraPos, kfB.cameraPos)
            let fwdDot = simd_dot(kfA.cameraFwd, kfB.cameraFwd)
            guard camDist < 2.8 && fwdDot > -0.65 else { continue }

            let baseProx = 1.0 / (0.35 + Double(camDist * camDist))
            let ptsB = alignedPoints[b]
            let dpsB = alignedDepths[b]
            let validB = validMasks[b]
            let limitB = min(ptsB.count, min(dpsB.count, min(validB.count, min(kfB.worldNormals.count, kfB.rgbGrid.count))))
            var lrs: [Double] = []
            var idx = 0
            while idx < limitB {
              if validB[idx] && dpsB[idx] >= 0.40 && dpsB[idx] <= 5.2 {
                if let proj = projectWorldPoint(ptsB[idx], into: kfA) {
                  let nc = max(0, min(colsA - 1, Int(round(proj.fxGrid))))
                  let nr = max(0, min(rowsA - 1, Int(round(proj.fyGrid))))
                  let idxA = nr * colsA + nc
                  let dn = simd_dot(kfA.worldNormals[idxA], kfB.worldNormals[idx])
                  let lumDiff = abs(Self.luma(kfA.rgbGrid[idxA]) - Self.luma(kfB.rgbGrid[idx]))
                  if dn >= 0.60 && lumDiff <= 0.35,
                     let zA = sampleAlignedDepth(kf: kfA, depths: dpsA, validMask: validA, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                    let ratio = zA / proj.zCam
                    if ratio >= 0.40 && ratio <= 2.50 {
                      lrs.append(log(Double(ratio)))
                    }
                  }
                }
              }
              idx += 10
            }

            if lrs.count >= 25 {
              lrs.sort()
              let med = lrs[lrs.count / 2]
              let iqr = lrs[(lrs.count * 3) / 4] - lrs[lrs.count / 4]
              let edgeW = (min(1.0, Double(lrs.count) / 150.0) / (0.04 + iqr)) * baseProx
              edges.append((a: a, b: b, logRatio: med + (logM[b] - logM[a]), w: edgeW))
            }
          }
        }

        for _ in 0..<50 {
          for k in 0..<kCount {
            var num: Double = 0.0
            var den: Double = 0.04 / (0.02 + Double(max(0.0, keyframes[k].medianRelError)))
            if floorWeight[k] > 0.0 {
              num += floorWeight[k] * floorAnchor[k]
              den += floorWeight[k]
            }
            for e in edges {
              let resid = (logM[e.a] - logM[e.b]) + e.logRatio
              let absR = abs(resid)
              let hw = e.w * (absR <= 0.06 ? 1.0 : (0.06 / absR))
              if e.a == k {
                num += hw * (logM[e.b] - e.logRatio)
                den += hw
              } else if e.b == k {
                num += hw * (logM[e.a] + e.logRatio)
                den += hw
              }
            }
            if den > 1e-6 {
              logM[k] = max(-0.65, min(0.65, num / den))
            }
          }
        }

        for k in 0..<kCount {
          let res = applySpatialAffineDepthTransform(
            keyframes[k],
            points: rawPoints[k],
            depths: rawDepths[k],
            s: Float(exp(-logM[k])),
            t: 0.0,
            gu: 0.0,
            gv: 0.0
          )
          alignedPoints[k] = res.points
          alignedDepths[k] = res.depths
        }
      }
    }

    // Stage 2: 4-DOF Scale+Shift+Tilt Bundle Adjustment (10 Gauss-Seidel passes, up to 16 neighbors)
    var sArr = logM.map { Float(exp(-$0)) }
    var tArr = [Float](repeating: 0.0, count: kCount)
    var guArr = [Float](repeating: 0.0, count: kCount)
    var gvArr = [Float](repeating: 0.0, count: kCount)

    if kCount >= 2 {
      var neighborLists = [[Int]](repeating: [], count: kCount)
      for k in 0..<kCount {
        var scoredNeighbors: [(idx: Int, dist: Float)] = []
        for j in 0..<kCount where j != k {
          let camDist = simd_distance(keyframes[k].cameraPos, keyframes[j].cameraPos)
          let fwdDot = simd_dot(keyframes[k].cameraFwd, keyframes[j].cameraFwd)
          if camDist < 2.8 && fwdDot > -0.65 {
            let clampedDot = max(Float(-1.0), min(Float(1.0), fwdDot))
            let distScore = camDist + acos(clampedDot) * Float(0.6)
            scoredNeighbors.append((idx: j, dist: distScore))
          }
        }
        scoredNeighbors.sort { $0.dist < $1.dist }
        neighborLists[k] = scoredNeighbors.prefix(24).map(\.idx)
      }

      let qualW = keyframes.map { 1.0 / (0.03 + Double(max(0.0, $0.medianRelError))) }

      for _ in 0..<10 {
        for k in 0..<kCount {
          let neighbors = neighborLists[k]
          guard !neighbors.isEmpty else { continue }
          let kf = keyframes[k]
          let rawPts = rawPoints[k]
          let rawDps = rawDepths[k]
          let curDps = alignedDepths[k]
          let valid = validMasks[k]
          let cols = kf.gridCols
          let rows = kf.gridRows
          guard cols > 0, rows > 0,
                kf.worldNormals.count == cols * rows,
                kf.rgbGrid.count == cols * rows else {
            continue
          }
          let denomC = Double(max(1, cols - 1))
          let denomR = Double(max(1, rows - 1))
          var obs: [Obs4] = []
          obs.reserveCapacity(360)
          var nbWSum: Double = 0.0

          for j in neighbors {
            let kfJ = keyframes[j]
            let camDist = simd_distance(kf.cameraPos, kfJ.cameraPos)
            let baseProx = 1.0 / (0.35 + Double(camDist * camDist))
            let ptsJ = alignedPoints[j]
            let dpsJ = alignedDepths[j]
            let validJ = validMasks[j]
            let limitJ = min(ptsJ.count, min(dpsJ.count, min(validJ.count, min(kfJ.worldNormals.count, kfJ.rgbGrid.count))))
            let qW = qualW[j] * baseProx
            var idx = 0
            while idx < limitJ {
              if validJ[idx] && dpsJ[idx] >= 0.40 && dpsJ[idx] <= 5.2 {
                if let proj = projectWorldPoint(ptsJ[idx], into: kf) {
                  let nc = max(0, min(cols - 1, Int(round(proj.fxGrid))))
                  let nr = max(0, min(rows - 1, Int(round(proj.fyGrid))))
                  let idxK = nr * cols + nc
                  let dn = simd_dot(kf.worldNormals[idxK], kfJ.worldNormals[idx])
                  let lumDiff = abs(Self.luma(kf.rgbGrid[idxK]) - Self.luma(kfJ.rgbGrid[idx]))
                  if dn >= 0.60 && lumDiff <= 0.35,
                     let zCur = sampleAlignedDepth(kf: kf, depths: curDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                    let rCur = zCur / proj.zCam
                    if rCur >= 0.55 && rCur <= 1.80,
                       let zRaw = sampleAlignedDepth(kf: kf, depths: rawDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                      let un = Double(max(Float(0.0), min(Float(denomC), proj.fxGrid))) / denomC - 0.5
                      let vn = Double(max(Float(0.0), min(Float(denomR), proj.fyGrid))) / denomR - 0.5
                      let iz = 1.0 / Double(zRaw)
                      obs.append((iz, 1.0, un * iz, vn * iz, 1.0 / Double(proj.zCam), qW))
                      nbWSum += qW
                    }
                  }
                }
              }
              idx += 8
            }
          }

          let fObs = floorObsPerKf[k]
          if !fObs.isEmpty {
            let fw = (0.45 * max(200.0, nbWSum)) / Double(fObs.count)
            for fo in fObs {
              obs.append((fo.x0, fo.x1, fo.x2, fo.x3, fo.y, fw))
            }
          }

          guard obs.count >= 40 else { continue }

          var pS = Double(sArr[k])
          var pT = Double(tArr[k])
          var pU = Double(guArr[k])
          var pV = Double(gvArr[k])
          let sPrior = exp(-logM[k])
          var w = obs.map(\.w)

          for _ in 0..<3 {
            var A = [[Double]](repeating: [Double](repeating: 0.0, count: 4), count: 4)
            var b = [Double](repeating: 0.0, count: 4)
            var sw: Double = 0.0
            for idx in 0..<obs.count {
              let wi = w[idx]
              let o = obs[idx]
              sw += wi
              let ox = [o.x0, o.x1, o.x2, o.x3]
              for r in 0..<4 {
                b[r] += wi * ox[r] * o.y
                for c in 0..<4 {
                  A[r][c] += wi * ox[r] * ox[c]
                }
              }
            }
            guard sw > 1e-6 else { break }
            let lS = sw * 0.004
            let lT = sw * 0.04
            let lG = sw * 0.008
            A[0][0] += lS
            b[0] += lS * sPrior
            A[1][1] += lT
            A[2][2] += lG
            A[3][3] += lG
            guard let sol = solve4x4(A, b) else { break }
            pS = max(0.50, min(1.90, sol[0]))
            pT = max(-0.18, min(0.18, sol[1]))
            pU = max(-0.50, min(0.50, sol[2]))
            pV = max(-0.50, min(0.50, sol[3]))
            for idx in 0..<obs.count {
              let o = obs[idx]
              let resid = abs(o.y - (pS * o.x0 + pT * o.x1 + pU * o.x2 + pV * o.x3))
              w[idx] = o.w * (resid <= 0.035 ? 1.0 : (0.035 / resid))
            }
          }

          let alpha: Float = 0.65
          sArr[k] = max(Float(0.50), min(Float(1.90), sArr[k] + (Float(pS) - sArr[k]) * alpha))
          tArr[k] = max(Float(-0.18), min(Float(0.18), tArr[k] + (Float(pT) - tArr[k]) * alpha))
          guArr[k] = max(Float(-0.50), min(Float(0.50), guArr[k] + (Float(pU) - guArr[k]) * alpha))
          gvArr[k] = max(Float(-0.50), min(Float(0.50), gvArr[k] + (Float(pV) - gvArr[k]) * alpha))

          let res = applySpatialAffineDepthTransform(
            kf,
            points: rawPts,
            depths: rawDps,
            s: sArr[k],
            t: tArr[k],
            gu: guArr[k],
            gv: gvArr[k]
          )
          alignedPoints[k] = res.points
          alignedDepths[k] = res.depths
        }
      }
    }

    return (0..<kCount).map { k in
      AlignedKeyframeInput(
        kf: keyframes[k],
        depths: alignedDepths[k],
        points: alignedPoints[k],
        validMask: validMasks[k]
      )
    }
  }

  /// Fast O(N * 6) 4-DOF Huber-Ridge alignment of lightweight depth-only frames against
  /// already bundle-adjusted textured keyframe anchors, with strict post-fit residual gating.
  private static func alignDepthOnlyFrames(
    depthFrames: [CapturedDepthKeyframe],
    anchorInputs: [AlignedKeyframeInput],
    floorY: Float
  ) -> [AlignedKeyframeInput] {
    guard !depthFrames.isEmpty && !anchorInputs.isEmpty else { return [] }
    typealias Obs4 = (x0: Double, x1: Double, x2: Double, x3: Double, y: Double, w: Double)

    let anchorQualW = anchorInputs.map {
      1.0 / (0.03 + Double(max(0.0, $0.kf.medianRelError)))
    }
    var accepted: [AlignedKeyframeInput] = []
    accepted.reserveCapacity(depthFrames.count)

    for df in depthFrames {
      let cols = df.gridCols
      let rows = df.gridRows
      guard cols > 0, rows > 0,
            df.worldNormals.count == cols * rows,
            df.rgbGrid.count == cols * rows else {
        continue
      }

      let filteredDf = filterKeyframeGrid(df)
      let rawPts = filteredDf.points
      let rawDps = filteredDf.depths
      let valid = filteredDf.validMask

      // Up to 6 nearest already-aligned textured anchor keyframes
      var scoredAnchors: [(idx: Int, score: Float)] = []
      for j in 0..<anchorInputs.count {
        let ak = anchorInputs[j].kf
        let camDist = simd_distance(df.cameraPos, ak.cameraPos)
        let fwdDot = simd_dot(df.cameraFwd, ak.cameraFwd)
        if camDist < 2.8 && fwdDot > -0.55 {
          let clampedDot = max(Float(-1.0), min(Float(1.0), fwdDot))
          let score = camDist + acos(clampedDot) * Float(0.6)
          scoredAnchors.append((idx: j, score: score))
        }
      }
      guard !scoredAnchors.isEmpty else { continue }
      scoredAnchors.sort { $0.score < $1.score }
      let nearbyAnchors = scoredAnchors.prefix(6).map(\.idx)

      // Optional flat floor observations (stride 1 on 48x64 ~= stride 2 on 96x128)
      let denomC = Double(max(1, cols - 1))
      let denomR = Double(max(1, rows - 1))
      let cy = df.cameraPos.y
      let count = min(rawDps.count, min(rawPts.count, min(valid.count, df.worldNormals.count)))
      var lms: [Double] = []
      var floorObs: [Obs4] = []
      for r in 0..<rows {
        let vn = Double(r) / denomR - 0.5
        for c in 0..<cols {
          let i = r * cols + c
          guard i < count && valid[i] else { continue }
          let z = rawDps[i]
          guard z >= 0.40 && z <= 5.2 else { continue }
          let py = rawPts[i].y
          guard df.worldNormals[i].y > 0.75 && abs(py - floorY) <= 0.45 else { continue }
          let dy = cy - py
          let tdy = cy - floorY
          guard dy > 0.30 && tdy > 0.30 else { continue }
          let mult = tdy / dy
          if mult >= 0.65 && mult <= 1.55 {
            lms.append(log(Double(mult)))
            let un = Double(c) / denomC - 0.5
            let iz = 1.0 / Double(z)
            floorObs.append((iz, 1.0, un * iz, vn * iz, 1.0 / Double(z * mult), 1.0))
          }
        }
      }
      var validFloorObs: [Obs4] = []
      if lms.count >= 400 {
        lms.sort()
        let iqr = lms[(lms.count * 3) / 4] - lms[lms.count / 4]
        if iqr < 0.15 {
          validFloorObs = floorObs
        }
      }

      // Pass 1: Median Log-Scale initialization against anchor views
      var initLogs: [Double] = []
      for aIdx in nearbyAnchors {
        let anchor = anchorInputs[aIdx]
        let kfA = anchor.kf
        let ptsA = anchor.points
        let dpsA = anchor.depths
        let validA = anchor.validMask
        let limitA = min(ptsA.count, min(dpsA.count, min(validA.count, min(kfA.worldNormals.count, kfA.rgbGrid.count))))
        var idx = 0
        while idx < limitA {
          if validA[idx] && dpsA[idx] >= 0.40 && dpsA[idx] <= 5.2 {
            if let proj = projectWorldPoint(ptsA[idx], into: df) {
              let nc = max(0, min(cols - 1, Int(round(proj.fxGrid))))
              let nr = max(0, min(rows - 1, Int(round(proj.fyGrid))))
              let idxD = nr * cols + nc
              let dn = simd_dot(df.worldNormals[idxD], kfA.worldNormals[idx])
              let lumDiff = abs(Self.luma(df.rgbGrid[idxD]) - Self.luma(kfA.rgbGrid[idx]))
              if dn >= 0.60 && lumDiff <= 0.35,
                 let zRaw = sampleAlignedDepth(kf: df, depths: rawDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                let ratio = zRaw / proj.zCam
                if ratio >= 0.40 && ratio <= 2.50 {
                  initLogs.append(log(Double(ratio)))
                }
              }
            }
          }
          idx += 10
        }
      }
      guard initLogs.count >= 20 else { continue }
      initLogs.sort()
      let medLog = initLogs[initLogs.count / 2]
      let s0 = Float(max(0.55, min(1.80, exp(medLog))))

      var curScale = s0
      var curT: Float = 0.0
      var curGu: Float = 0.0
      var curGv: Float = 0.0
      var initRes = applySpatialAffineDepthTransform(
        df,
        points: rawPts,
        depths: rawDps,
        s: curScale,
        t: 0.0,
        gu: 0.0,
        gv: 0.0
      )
      var curPts = initRes.points
      var curDps = initRes.depths

      // Pass 2: 2 outer passes x 3 IRLS iterations of 4-DOF Huber-Ridge Fit
      var fitOk = true
      for _ in 0..<2 {
        var obs: [Obs4] = []
        obs.reserveCapacity(260)
        var nbWSum: Double = 0.0

        for aIdx in nearbyAnchors {
          let anchor = anchorInputs[aIdx]
          let kfA = anchor.kf
          let camDist = simd_distance(df.cameraPos, kfA.cameraPos)
          let baseProx = 1.0 / (0.35 + Double(camDist * camDist))
          let qW = anchorQualW[aIdx] * baseProx
          let ptsA = anchor.points
          let dpsA = anchor.depths
          let validA = anchor.validMask
          let limitA = min(ptsA.count, min(dpsA.count, min(validA.count, min(kfA.worldNormals.count, kfA.rgbGrid.count))))
          var idx = 0
          while idx < limitA {
            if validA[idx] && dpsA[idx] >= 0.40 && dpsA[idx] <= 5.2 {
              if let proj = projectWorldPoint(ptsA[idx], into: df) {
                let nc = max(0, min(cols - 1, Int(round(proj.fxGrid))))
                let nr = max(0, min(rows - 1, Int(round(proj.fyGrid))))
                let idxD = nr * cols + nc
                let dn = simd_dot(df.worldNormals[idxD], kfA.worldNormals[idx])
                let lumDiff = abs(Self.luma(df.rgbGrid[idxD]) - Self.luma(kfA.rgbGrid[idx]))
                if dn >= 0.60 && lumDiff <= 0.35,
                   let zCur = sampleAlignedDepth(kf: df, depths: curDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                  let rCur = zCur / proj.zCam
                  if rCur >= 0.55 && rCur <= 1.80,
                     let zRaw = sampleAlignedDepth(kf: df, depths: rawDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                    let un = Double(max(Float(0.0), min(Float(denomC), proj.fxGrid))) / denomC - 0.5
                    let vn = Double(max(Float(0.0), min(Float(denomR), proj.fyGrid))) / denomR - 0.5
                    let iz = 1.0 / Double(zRaw)
                    obs.append((iz, 1.0, un * iz, vn * iz, 1.0 / Double(proj.zCam), qW))
                    nbWSum += qW
                  }
                }
              }
            }
            idx += 8
          }
        }

        if !validFloorObs.isEmpty {
          let fw = (0.45 * max(200.0, nbWSum)) / Double(validFloorObs.count)
          for fo in validFloorObs {
            obs.append((fo.x0, fo.x1, fo.x2, fo.x3, fo.y, fw))
          }
        }

        guard obs.count >= 35 else {
          fitOk = false
          break
        }

        var pS = Double(curScale)
        var pT = Double(curT)
        var pU = Double(curGu)
        var pV = Double(curGv)
        let sPrior = Double(s0)
        var w = obs.map(\.w)

        for _ in 0..<3 {
          var A = [[Double]](repeating: [Double](repeating: 0.0, count: 4), count: 4)
          var b = [Double](repeating: 0.0, count: 4)
          var sw: Double = 0.0
          for i in 0..<obs.count {
            let wi = w[i]
            let o = obs[i]
            sw += wi
            let ox = [o.x0, o.x1, o.x2, o.x3]
            for r in 0..<4 {
              b[r] += wi * ox[r] * o.y
              for c in 0..<4 {
                A[r][c] += wi * ox[r] * ox[c]
              }
            }
          }
          guard sw > 1e-6 else { break }
          let lS = sw * 0.004
          let lT = sw * 0.04
          let lG = sw * 0.008
          A[0][0] += lS
          b[0] += lS * sPrior
          A[1][1] += lT
          A[2][2] += lG
          A[3][3] += lG
          guard let sol = solve4x4(A, b) else { break }
          pS = max(0.55, min(1.80, sol[0]))
          pT = max(-0.15, min(0.15, sol[1]))
          pU = max(-0.40, min(0.40, sol[2]))
          pV = max(-0.40, min(0.40, sol[3]))
          for i in 0..<obs.count {
            let o = obs[i]
            let resid = abs(o.y - (pS * o.x0 + pT * o.x1 + pU * o.x2 + pV * o.x3))
            w[i] = o.w * (resid <= 0.035 ? 1.0 : (0.035 / resid))
          }
        }

        curScale = Float(pS)
        curT = Float(pT)
        curGu = Float(pU)
        curGv = Float(pV)
        initRes = applySpatialAffineDepthTransform(
          df,
          points: rawPts,
          depths: rawDps,
          s: curScale,
          t: curT,
          gu: curGu,
          gv: curGv
        )
        curPts = initRes.points
        curDps = initRes.depths
      }

      guard fitOk else { continue }

      // Post-Alignment Quality Gate against textured anchor keyframes
      var resids: [Float] = []
      resids.reserveCapacity(120)
      for aIdx in nearbyAnchors {
        let anchor = anchorInputs[aIdx]
        let kfA = anchor.kf
        let ptsA = anchor.points
        let dpsA = anchor.depths
        let validA = anchor.validMask
        let limitA = min(ptsA.count, min(dpsA.count, min(validA.count, min(kfA.worldNormals.count, kfA.rgbGrid.count))))
        var idx = 0
        while idx < limitA {
          if validA[idx] && dpsA[idx] >= 0.40 && dpsA[idx] <= 5.2 {
            if let proj = projectWorldPoint(ptsA[idx], into: df) {
              let nc = max(0, min(cols - 1, Int(round(proj.fxGrid))))
              let nr = max(0, min(rows - 1, Int(round(proj.fyGrid))))
              let idxD = nr * cols + nc
              let dn = simd_dot(df.worldNormals[idxD], kfA.worldNormals[idx])
              let lumDiff = abs(Self.luma(df.rgbGrid[idxD]) - Self.luma(kfA.rgbGrid[idx]))
              if dn >= 0.60 && lumDiff <= 0.35,
                 let zAligned = sampleAlignedDepth(kf: df, depths: curDps, validMask: valid, fxGrid: proj.fxGrid, fyGrid: proj.fyGrid) {
                resids.append(abs(zAligned - proj.zCam) / proj.zCam)
              }
            }
          }
          idx += 12
        }
      }
      guard resids.count >= 35 else { continue }
      resids.sort()
      guard resids[resids.count / 2] <= 0.09 else { continue }

      accepted.append(AlignedKeyframeInput(
        kf: df,
        depths: curDps,
        points: curPts,
        validMask: valid,
        weightScale: 0.65
      ))
    }

    return accepted
  }

  /// Drops tiny isolated floating triangle scraps while keeping real furniture/walls intact.
  private static func removeSmallIslands(
    rawIndices: [Int],
    vertexCount: Int,
    minTriangles: Int = 36
  ) -> [Int] {
    let triCount = rawIndices.count / 3
    guard triCount >= 10, vertexCount > 0 else { return [] }

    var vertToTris = [[Int]](repeating: [], count: vertexCount)
    for t in 0..<triCount {
      let base = t * 3
      let v0 = rawIndices[base]
      let v1 = rawIndices[base + 1]
      let v2 = rawIndices[base + 2]
      if v0 >= 0 && v0 < vertexCount { vertToTris[v0].append(t) }
      if v1 >= 0 && v1 < vertexCount { vertToTris[v1].append(t) }
      if v2 >= 0 && v2 < vertexCount { vertToTris[v2].append(t) }
    }

    var visited = [Bool](repeating: false, count: triCount)
    var keepTri = [Bool](repeating: false, count: triCount)
    var largestComponent: [Int] = []
    var queue: [Int] = []
    var component: [Int] = []

    for startTri in 0..<triCount {
      if visited[startTri] { continue }
      visited[startTri] = true
      queue.removeAll(keepingCapacity: true)
      component.removeAll(keepingCapacity: true)
      queue.append(startTri)
      var qHead = 0

      while qHead < queue.count {
        let t = queue[qHead]
        qHead += 1
        component.append(t)
        let base = t * 3
        for k in 0..<3 {
          let v = rawIndices[base + k]
          guard v >= 0 && v < vertexCount else { continue }
          for nb in vertToTris[v] {
            if !visited[nb] {
              visited[nb] = true
              queue.append(nb)
            }
          }
        }
      }

      if component.count >= minTriangles {
        for t in component {
          keepTri[t] = true
        }
      } else if component.count > largestComponent.count {
        largestComponent = component
      }
    }

    let keptAny = keepTri.contains(true)
    if !keptAny && largestComponent.count >= 10 {
      for t in largestComponent {
        keepTri[t] = true
      }
    }

    var filtered: [Int] = []
    filtered.reserveCapacity(rawIndices.count)
    for t in 0..<triCount where keepTri[t] {
      let base = t * 3
      filtered.append(rawIndices[base])
      filtered.append(rawIndices[base + 1])
      filtered.append(rawIndices[base + 2])
    }
    return filtered
  }

  /// Boundary-pinned smoothing helper (keeps open edges anchored so patches never shrink apart).
  private static func smoothMeshVertices(
    positions: [SIMD3<Float>],
    rawIndices: [Int],
    alpha: Float = 0.30
  ) -> [SIMD3<Float>] {
    let vertCount = positions.count
    let triCount = rawIndices.count / 3
    guard vertCount > 0, triCount > 0 else { return positions }

    var edgeTriCount: [UInt64: Int] = [:]
    var sumPos = [SIMD3<Float>](repeating: .zero, count: vertCount)
    var counts = [Int](repeating: 0, count: vertCount)
    var isUsed = [Bool](repeating: false, count: vertCount)

    func accEdge(_ a: Int, _ b: Int) {
      let lo = UInt32(min(a, b))
      let hi = UInt32(max(a, b))
      edgeTriCount[(UInt64(lo) << 32) | UInt64(hi), default: 0] += 1
      let pa = positions[a]
      let pb = positions[b]
      guard simd_distance(pa, pb) <= 0.16 else { return }
      sumPos[a] += pb
      counts[a] += 1
      sumPos[b] += pa
      counts[b] += 1
    }

    for t in 0..<triCount {
      let base = t * 3
      let i0 = rawIndices[base]
      let i1 = rawIndices[base + 1]
      let i2 = rawIndices[base + 2]
      isUsed[i0] = true
      isUsed[i1] = true
      isUsed[i2] = true
      accEdge(i0, i1)
      accEdge(i1, i2)
      accEdge(i2, i0)
    }

    var isBoundary = [Bool](repeating: false, count: vertCount)
    for (ek, c) in edgeTriCount where c == 1 {
      let a = Int(ek >> 32)
      let b = Int(ek & 0xFFFFFFFF)
      if a < vertCount { isBoundary[a] = true }
      if b < vertCount { isBoundary[b] = true }
    }

    var out = positions
    for v in 0..<vertCount where isUsed[v] && !isBoundary[v] && counts[v] > 0 {
      let avg = sumPos[v] / Float(counts[v])
      out[v] = positions[v] * (1.0 - alpha) + avg * alpha
    }
    return out
  }

  private func alignFrames(
    floorY: Float
  ) -> (keyframes: [AlignedKeyframeInput], depthOnly: [AlignedKeyframeInput]) {
    let alignedKeyframes = Self.alignAllKeyframes(
      keyframes: keyframes,
      filtered: keyframes.map { Self.filterKeyframeGrid($0) },
      floorY: floorY
    )
    let alignedDepthOnly = Self.alignDepthOnlyFrames(
      depthFrames: depthOnlyFrames,
      anchorInputs: alignedKeyframes,
      floorY: floorY
    )
    return (alignedKeyframes, alignedDepthOnly)
  }

  private struct OutlineSide {
    let origin: SIMD2<Float>
    let dir: SIMD2<Float>
    let len: Float
    let inward: SIMD2<Float>
    /// Wall area seen at each inward offset: number of 15 cm wall cells, smoothed over neighbouring offsets.
    let support: [Float]
  }

  /// Moves the outline onto the walls of the aligned depth. The outline is found in the live depth, and aligning
  /// the frames with each other moves walls by 10-20 cm, which left real walls outside it. All sides turn together
  /// by at most 4 degrees, so right angles stay; then each side moves to its own wall.
  func refineOutline(_ polygon: [SIMD2<Float>], floorY: Float, ceilingHeight: Double) -> [SIMD2<Float>] {
    guard !keyframes.isEmpty, polygon.count >= 3 else { return polygon }
    let aligned = alignFrames(floorY: floorY)
    pendingAlignment = aligned

    let searchOut: Float = -0.50
    let binM: Float = 0.02
    let binCount = 45
    let cellM: Float = 0.15

    // 1. Wall points above most furniture
    let minY = floorY + 0.80
    let maxY = floorY + Float(ceilingHeight) - 0.15
    guard maxY > minY else { return polygon }
    let yCells = Int((maxY - minY) / cellM) + 1
    var wallPoints: [(pos: SIMD2<Float>, normal: SIMD2<Float>, yCell: Int)] = []
    for input in aligned.keyframes + aligned.depthOnly {
      let normals = input.kf.worldNormals
      let count = min(min(input.points.count, normals.count), min(input.depths.count, input.validMask.count))
      for i in 0..<count where input.validMask[i] && input.depths[i] <= 4.0 {
        let p = input.points[i]
        let n = normals[i]
        guard abs(n.y) < 0.35, p.y > minY, p.y < maxY else { continue }
        let flat = SIMD2<Float>(n.x, n.z)
        let flatLen = simd_length(flat)
        guard flatLen > 1e-4 else { continue }
        wallPoints.append((
          pos: SIMD2<Float>(p.x, p.z),
          normal: flat / flatLen,
          yCell: min(yCells - 1, Int((p.y - minY) / cellM))
        ))
      }
    }
    guard wallPoints.count >= 2000 else { return polygon }

    // 2. How much wall each side sees at every offset, for one rotation of the whole outline
    let cornerCount = polygon.count
    let center = polygon.reduce(SIMD2<Float>(0, 0)) { $0 + $1 } / Float(cornerCount)
    let isCounterClockwise = Self.signedArea2D(polygon) >= 0

    func sides(rotatedBy angle: Float) -> [OutlineSide] {
      let c = cos(angle)
      let s = sin(angle)
      let corners = polygon.map { corner -> SIMD2<Float> in
        let d = corner - center
        return center + SIMD2<Float>(c * d.x - s * d.y, s * d.x + c * d.y)
      }
      var result: [OutlineSide] = []
      for i in 0..<cornerCount {
        let a = corners[i]
        let edge = corners[(i + 1) % cornerCount] - a
        let len = max(1e-4, simd_length(edge))
        let dir = edge / len
        let inward = isCounterClockwise ? SIMD2<Float>(-dir.y, dir.x) : SIMD2<Float>(dir.y, -dir.x)

        let tCells = Int((len + 0.20) / cellM) + 1
        var hits = [UInt8](repeating: 0, count: binCount * tCells * yCells)
        var cellsPerBin = [Float](repeating: 0, count: binCount)
        for wp in wallPoints where simd_dot(wp.normal, inward) > 0.90 {
          let rel = wp.pos - a
          let offset = simd_dot(rel, inward) - searchOut
          let t = simd_dot(rel, dir) + 0.10
          guard offset >= 0, t >= 0, t < len + 0.20 else { continue }
          let bin = Int(offset / binM)
          guard bin < binCount else { continue }
          let slot = (bin * tCells + min(tCells - 1, Int(t / cellM))) * yCells + wp.yCell
          // A cell counts once, when it gets its second point
          if hits[slot] < 2 {
            hits[slot] += 1
            if hits[slot] == 2 { cellsPerBin[bin] += 1 }
          }
        }

        var support = [Float](repeating: 0, count: binCount)
        let kernel: [Float] = [0.25, 0.5, 1.0, 0.5, 0.25]
        for b in 0..<binCount {
          for k in 0..<kernel.count {
            let src = b + k - 2
            if src >= 0 && src < binCount { support[b] += cellsPerBin[src] * kernel[k] }
          }
        }
        result.append(OutlineSide(origin: a, dir: dir, len: len, inward: inward, support: support))
      }
      return result
    }

    // 3. Best rotation: the one where the walls look thinnest, so their cells pile up in few bins
    var best: [OutlineSide] = []
    var bestScore = -Float.greatestFiniteMagnitude
    for step in -8...8 {
      let degrees = Float(step) * 0.5
      let candidate = sides(rotatedBy: degrees * .pi / 180.0)
      var score = -abs(degrees) * 0.01
      for side in candidate {
        score += sqrt(side.support.reduce(Float(0)) { $0 + $1 * $1 })
      }
      if score > bestScore {
        bestScore = score
        best = candidate
      }
    }

    // 4. Move each side to its outermost clear wall
    let cameras = keyframes.map { SIMD2<Float>($0.cameraPos.x, $0.cameraPos.z) }
    var offsets = [Float](repeating: 0, count: best.count)
    for (i, side) in best.enumerated() {
      let top = side.support.max() ?? 0
      guard top >= 25.0 * min(1.0, side.len / 2.0) else { continue }
      let peak = (1..<(binCount - 1)).first { b in
        side.support[b] >= top * 0.5
          && side.support[b] >= side.support[b - 1]
          && side.support[b] >= side.support[b + 1]
      }
      guard let peak = peak else { continue }
      // Median within 12 cm of the peak: steadier than the peak itself
      let lo = max(0, peak - 6)
      let hi = min(binCount - 1, peak + 6)
      let half = side.support[lo...hi].reduce(Float(0), +) * 0.5
      var sum: Float = 0
      var medianBin = peak
      for b in lo...hi {
        sum += side.support[b]
        if sum >= half {
          medianBin = b
          break
        }
      }
      var offset = searchOut + (Float(medianBin) + 0.5) * binM
      if offset > 0 {
        // Never pull a side in past the place the person stood
        let nearestCamera = cameras.map { simd_dot($0 - side.origin, side.inward) }.min() ?? 0
        offset = min(offset, max(0, nearestCamera - 0.10))
      }
      offsets[i] = offset
    }

    // 5. New corners where neighbouring sides meet
    var refined: [SIMD2<Float>] = []
    for i in 0..<best.count {
      let prevIdx = (i + best.count - 1) % best.count
      let prev = best[prevIdx]
      let next = best[i]
      let p = prev.origin + prev.inward * offsets[prevIdx]
      let q = next.origin + next.inward * offsets[i]
      let det = prev.dir.x * next.dir.y - prev.dir.y * next.dir.x
      if abs(det) > 0.25 {
        let d = q - p
        let t = (d.x * next.dir.y - d.y * next.dir.x) / det
        refined.append(p + prev.dir * t)
      } else {
        refined.append(q)
      }
    }

    let oldArea = abs(Self.signedArea2D(polygon))
    let newArea = abs(Self.signedArea2D(refined))
    let maxMove = zip(polygon, refined).map { simd_distance($0, $1) }.max() ?? 0
    guard newArea > oldArea * 0.75, newArea < oldArea * 1.40, maxMove < 1.0 else { return polygon }
    return refined
  }

  /// The ceiling height in the aligned depth: the height with the most downward-facing surface, within 40 cm of the
  /// live value. Aligning the frames moves the ceiling by 5-10 cm. Call after `refineOutline`.
  func refineCeilingHeight(_ ceilingHeight: Double, floorY: Float) -> Double {
    guard let aligned = pendingAlignment else { return ceilingHeight }
    let live = Float(ceilingHeight)
    let binM: Float = 0.02
    let binCount = 40
    let cellM: Float = 0.15
    let lowest = live - 0.40

    var hits: [SIMD3<Int32>: Int] = [:]
    var cellsPerBin = [Float](repeating: 0, count: binCount)
    for input in aligned.keyframes + aligned.depthOnly {
      let normals = input.kf.worldNormals
      let count = min(min(input.points.count, normals.count), min(input.depths.count, input.validMask.count))
      let aboveCamera = input.kf.cameraPos.y + 0.25
      for i in 0..<count where input.validMask[i] && input.depths[i] <= 4.0 && normals[i].y < -0.85 {
        let p = input.points[i]
        let height = p.y - floorY
        guard height > max(1.95, lowest), height < 5.5, p.y > aboveCamera else { continue }
        let bin = Int((height - lowest) / binM)
        guard bin < binCount else { continue }
        let key = SIMD3<Int32>(Int32(floor(p.x / cellM)), Int32(bin), Int32(floor(p.z / cellM)))
        // A cell counts once, when it gets its second point
        let seen = hits[key, default: 0]
        guard seen < 2 else { continue }
        hits[key] = seen + 1
        if seen == 1 { cellsPerBin[bin] += 1 }
      }
    }

    var support = [Float](repeating: 0, count: binCount)
    let kernel: [Float] = [0.25, 0.5, 1.0, 0.5, 0.25]
    for b in 0..<binCount {
      for k in 0..<kernel.count {
        let src = b + k - 2
        if src >= 0 && src < binCount { support[b] += cellsPerBin[src] * kernel[k] }
      }
    }
    // About 1 square metre of ceiling at one height
    guard let top = support.max(), top >= 45, let peak = support.firstIndex(of: top) else { return ceilingHeight }

    let lo = max(0, peak - 6)
    let hi = min(binCount - 1, peak + 6)
    let half = support[lo...hi].reduce(Float(0), +) * 0.5
    var sum: Float = 0
    var medianBin = peak
    for b in lo...hi {
      sum += support[b]
      if sum >= half {
        medianBin = b
        break
      }
    }
    let refined = lowest + (Float(medianBin) + 0.5) * binM
    return max(2.0, min(5.5, Double(round(refined * 100) / 100)))
  }

  /// Grid points next to a jump in depth. A photo that is off by a few pixels paints the wrong object there.
  private static func depthEdgeMask(_ input: AlignedKeyframeInput) -> [Bool] {
    let cols = input.kf.gridCols
    let rows = input.kf.gridRows
    var mask = [Bool](repeating: false, count: cols * rows)
    guard input.depths.count == cols * rows else { return mask }
    for r in 0..<rows {
      for c in 0..<cols {
        var lo = Float.greatestFiniteMagnitude
        var hi: Float = 0
        for y in max(0, r - 1)...min(rows - 1, r + 1) {
          for x in max(0, c - 1)...min(cols - 1, c + 1) {
            let z = input.depths[y * cols + x]
            if z > 0.30 {
              lo = min(lo, z)
              hi = max(hi, z)
            }
          }
        }
        if hi > 0 && hi - lo > 0.03 + 0.08 * lo { mask[r * cols + c] = true }
      }
    }
    return mask
  }

  /// How far in front of the surface a photo's own depth may be. Beyond this it shows another object.
  private static func occlusionTolerance(_ zCam: Float) -> Float {
    return max(Float(0.14), Float(0.085) * zCam)
  }

  func buildAndSaveScanMesh(
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double,
    minX: Float,
    minZ: Float
  ) -> [String: Any]? {
    guard !keyframes.isEmpty, polygon.count >= 3 else { return nil }

    let areaSign: Float = Self.signedArea2D(polygon) >= 0 ? 1.0 : -1.0
    var walls: [WallSegment2D] = []
    walls.reserveCapacity(min(16, polygon.count))

    for i in 0..<min(16, polygon.count) {
      let a = polygon[i]
      let b = polygon[(i + 1) % polygon.count]
      let diff = b - a
      let len = simd_length(diff)
      guard len > 1e-4 else { continue }
      let dir = diff / len
      let inward = areaSign >= 0
        ? SIMD2<Float>(-dir.y, dir.x)
        : SIMD2<Float>(dir.y, -dir.x)
      walls.append(WallSegment2D(a: a, b: b, dir: dir, len: len, inwardNormal: inward))
    }
    guard !walls.isEmpty else { return nil }

    // Step 0: Filter depth grids (bilateral + silhouette erosion) & 2-pass affine alignment
    let aligned = pendingAlignment ?? alignFrames(floorY: floorY)
    pendingAlignment = nil
    let alignedInputs = aligned.keyframes
    let alignedDepthOnly = aligned.depthOnly
    let tsdfInputs = alignedInputs + alignedDepthOnly

    // Step 1: Primary — Unified Volumetric TSDF Fusion + Surface Nets (true 3D geometry)
    if let fusedMesh = TSDFSurfaceReconstructor.reconstruct(
      inputs: TSDFSurfaceReconstructor.dropPointsAboveCeiling(
        tsdfInputs,
        ceilingY: floorY + Float(ceilingHeight)
      ),
      polygon: polygon,
      floorY: floorY,
      ceilingHeight: ceilingHeight
    ),
    fusedMesh.indices.count >= 150,
    let result = buildFusedTexturedMesh(
      fusedMesh: fusedMesh,
      alignedInputs: alignedInputs,
      tsdfFrameCount: tsdfInputs.count,
      depthOnlyFrameCount: alignedDepthOnly.count,
      walls: walls,
      polygon: polygon,
      floorY: floorY,
      ceilingHeight: ceilingHeight,
      minX: minX,
      minZ: minZ
    ) {
      return result
    }

    // Fallback: cleaned legacy per-keyframe export for ultra-short scans
    return buildLegacyPerKeyframeMesh(
      alignedInputs: alignedInputs,
      walls: walls,
      polygon: polygon,
      floorY: floorY,
      ceilingHeight: ceilingHeight,
      minX: minX,
      minZ: minZ
    )
  }

  private func writeRawScanBundle(
    to scanDir: URL,
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double,
    minX: Float,
    minZ: Float
  ) -> (url: URL, bytes: Int)? {
    guard !keyframes.isEmpty else { return nil }
    let estTotal = keyframes.reduce(0) { $0 + $1.jpegData.count + $1.depths.count * 26 }
    let selectedKfs: [CapturedDepthKeyframe]
    if estTotal > 47_000_000 && keyframes.count > 1 {
      let targetCount = max(1, min(keyframes.count, Int(Double(keyframes.count) * 45_000_000.0 / Double(estTotal))))
      selectedKfs = (0..<targetCount).map { i in
        keyframes[min(keyframes.count - 1, (i * keyframes.count) / targetCount)]
      }
    } else {
      selectedKfs = keyframes
    }

    var payload = Data()
    var kfHeaders: [[String: Any]] = []
    kfHeaders.reserveCapacity(selectedKfs.count)

    @inline(__always)
    func appendFloat32LE(_ dst: inout Data, _ val: Float) {
      var le = val.bitPattern.littleEndian
      withUnsafeBytes(of: &le) { dst.append(contentsOf: $0) }
    }

    @inline(__always)
    func appendUInt16LE(_ dst: inout Data, _ val: UInt16) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { dst.append(contentsOf: $0) }
    }

    @inline(__always)
    func packNormByte(_ val: Float) -> UInt8 {
      let clamped = max(-127, min(127, Int(round(val * 127.0))))
      return UInt8(bitPattern: Int8(clamped))
    }

    @inline(__always)
    func packColorByte(_ val: Float) -> UInt8 {
      return UInt8(max(0, min(255, Int(round(val * 255.0)))))
    }

    @inline(__always)
    func packUV16(_ val: Float) -> UInt16 {
      return UInt16(max(0, min(65535, Int(round(val * 65535.0)))))
    }

    for kf in selectedKfs {
      let count = kf.depths.count
      guard kf.worldPoints.count == count,
            kf.worldNormals.count == count,
            kf.rgbGrid.count == count,
            kf.uvGrid.count == count else {
        continue
      }

      let jpegOffset = payload.count
      let jpegLength = kf.jpegData.count
      payload.append(kf.jpegData)

      let gridOffset = payload.count
      let gridLength = count * 26
      var gridBuf = Data(capacity: gridLength)

      for i in 0..<count {
        appendFloat32LE(&gridBuf, kf.depths[i])
      }
      for i in 0..<count {
        let p = kf.worldPoints[i]
        appendFloat32LE(&gridBuf, p.x)
        appendFloat32LE(&gridBuf, p.y)
        appendFloat32LE(&gridBuf, p.z)
      }
      for i in 0..<count {
        let n = kf.worldNormals[i]
        gridBuf.append(packNormByte(n.x))
        gridBuf.append(packNormByte(n.y))
        gridBuf.append(packNormByte(n.z))
      }
      for i in 0..<count {
        let c = kf.rgbGrid[i]
        gridBuf.append(packColorByte(c.x))
        gridBuf.append(packColorByte(c.y))
        gridBuf.append(packColorByte(c.z))
      }
      for i in 0..<count {
        let uv = kf.uvGrid[i]
        appendUInt16LE(&gridBuf, packUV16(uv.x))
        appendUInt16LE(&gridBuf, packUV16(uv.y))
      }
      payload.append(gridBuf)

      let ct = kf.cameraTransform
      let it = kf.invCameraTransform
      let intr = kf.intrinsics

      kfHeaders.append([
        "texWidth": kf.texWidth,
        "texHeight": kf.texHeight,
        "uvIsUnpadded": kf.uvIsUnpadded,
        "cropX0": kf.cropX0,
        "gridCols": kf.gridCols,
        "gridRows": kf.gridRows,
        "cameraPos": [kf.cameraPos.x, kf.cameraPos.y, kf.cameraPos.z],
        "cameraFwd": [kf.cameraFwd.x, kf.cameraFwd.y, kf.cameraFwd.z],
        "cameraTransform": [
          ct.columns.0.x, ct.columns.0.y, ct.columns.0.z, ct.columns.0.w,
          ct.columns.1.x, ct.columns.1.y, ct.columns.1.z, ct.columns.1.w,
          ct.columns.2.x, ct.columns.2.y, ct.columns.2.z, ct.columns.2.w,
          ct.columns.3.x, ct.columns.3.y, ct.columns.3.z, ct.columns.3.w
        ],
        "invCameraTransform": [
          it.columns.0.x, it.columns.0.y, it.columns.0.z, it.columns.0.w,
          it.columns.1.x, it.columns.1.y, it.columns.1.z, it.columns.1.w,
          it.columns.2.x, it.columns.2.y, it.columns.2.z, it.columns.2.w,
          it.columns.3.x, it.columns.3.y, it.columns.3.z, it.columns.3.w
        ],
        "intrinsics": [
          intr.columns.0.x, intr.columns.0.y, intr.columns.0.z,
          intr.columns.1.x, intr.columns.1.y, intr.columns.1.z,
          intr.columns.2.x, intr.columns.2.y, intr.columns.2.z
        ],
        "imageWidth": kf.imageWidth,
        "imageHeight": kf.imageHeight,
        "orientation": Int(kf.orientation.rawValue),
        "fitWidth": kf.fitWidth,
        "padX": kf.padX,
        "medianRelError": kf.medianRelError,
        "jpegOffset": jpegOffset,
        "jpegLength": jpegLength,
        "gridOffset": gridOffset,
        "gridLength": gridLength
      ])
    }

    guard !kfHeaders.isEmpty else { return nil }

    var depthOnlyHeaders: [[String: Any]] = []
    let remainingBytes = 47_000_000 - payload.count - 500_000
    if !depthOnlyFrames.isEmpty && remainingBytes > 100_000 {
      let estDepthTotal = depthOnlyFrames.reduce(0) { $0 + $1.depths.count * 22 }
      let selectedDepth: [CapturedDepthKeyframe]
      if estDepthTotal > remainingBytes && depthOnlyFrames.count > 1 {
        let targetCount = max(1, min(depthOnlyFrames.count, Int(Double(depthOnlyFrames.count) * Double(remainingBytes) / Double(max(1, estDepthTotal)))))
        selectedDepth = (0..<targetCount).map { i in
          depthOnlyFrames[min(depthOnlyFrames.count - 1, (i * depthOnlyFrames.count) / targetCount)]
        }
      } else {
        selectedDepth = depthOnlyFrames
      }
      depthOnlyHeaders.reserveCapacity(selectedDepth.count)

      for df in selectedDepth {
        let count = df.depths.count
        guard count > 0,
              df.worldPoints.count == count,
              df.worldNormals.count == count,
              df.rgbGrid.count == count else {
          continue
        }
        let gridOffset = payload.count
        let gridLength = count * 22
        guard gridOffset + gridLength <= 46_800_000 else { break }
        var gridBuf = Data(capacity: gridLength)

        for i in 0..<count {
          appendFloat32LE(&gridBuf, df.depths[i])
        }
        for i in 0..<count {
          let p = df.worldPoints[i]
          appendFloat32LE(&gridBuf, p.x)
          appendFloat32LE(&gridBuf, p.y)
          appendFloat32LE(&gridBuf, p.z)
        }
        for i in 0..<count {
          let n = df.worldNormals[i]
          gridBuf.append(packNormByte(n.x))
          gridBuf.append(packNormByte(n.y))
          gridBuf.append(packNormByte(n.z))
        }
        for i in 0..<count {
          let c = df.rgbGrid[i]
          gridBuf.append(packColorByte(c.x))
          gridBuf.append(packColorByte(c.y))
          gridBuf.append(packColorByte(c.z))
        }
        payload.append(gridBuf)

        let ct = df.cameraTransform
        let it = df.invCameraTransform
        let intr = df.intrinsics
        depthOnlyHeaders.append([
          "texWidth": 0,
          "texHeight": 0,
          "uvIsUnpadded": true,
          "cropX0": 0,
          "gridCols": df.gridCols,
          "gridRows": df.gridRows,
          "gridStride": 22,
          "cameraPos": [df.cameraPos.x, df.cameraPos.y, df.cameraPos.z],
          "cameraFwd": [df.cameraFwd.x, df.cameraFwd.y, df.cameraFwd.z],
          "cameraTransform": [
            ct.columns.0.x, ct.columns.0.y, ct.columns.0.z, ct.columns.0.w,
            ct.columns.1.x, ct.columns.1.y, ct.columns.1.z, ct.columns.1.w,
            ct.columns.2.x, ct.columns.2.y, ct.columns.2.z, ct.columns.2.w,
            ct.columns.3.x, ct.columns.3.y, ct.columns.3.z, ct.columns.3.w
          ],
          "invCameraTransform": [
            it.columns.0.x, it.columns.0.y, it.columns.0.z, it.columns.0.w,
            it.columns.1.x, it.columns.1.y, it.columns.1.z, it.columns.1.w,
            it.columns.2.x, it.columns.2.y, it.columns.2.z, it.columns.2.w,
            it.columns.3.x, it.columns.3.y, it.columns.3.z, it.columns.3.w
          ],
          "intrinsics": [
            intr.columns.0.x, intr.columns.0.y, intr.columns.0.z,
            intr.columns.1.x, intr.columns.1.y, intr.columns.1.z,
            intr.columns.2.x, intr.columns.2.y, intr.columns.2.z
          ],
          "imageWidth": df.imageWidth,
          "imageHeight": df.imageHeight,
          "orientation": Int(df.orientation.rawValue),
          "fitWidth": df.fitWidth,
          "padX": df.padX,
          "medianRelError": df.medianRelError,
          "jpegOffset": 0,
          "jpegLength": 0,
          "gridOffset": gridOffset,
          "gridLength": gridLength
        ])
      }
    }

    var headerObj: [String: Any] = [
      "version": 1,
      "polygon": polygon.map { [$0.x, $0.y] },
      "floorY": floorY,
      "ceilingHeight": ceilingHeight,
      "minX": minX,
      "minZ": minZ,
      "keyframes": kfHeaders
    ]
    if !depthOnlyHeaders.isEmpty {
      headerObj["depthOnlyFrames"] = depthOnlyHeaders
    }
    guard let headerJsonData = try? JSONSerialization.data(withJSONObject: headerObj, options: []) else {
      return nil
    }

    var fileData = Data(capacity: 12 + headerJsonData.count + payload.count)
    func appendU32(_ v: UInt32) {
      var le = v.littleEndian
      withUnsafeBytes(of: &le) { fileData.append(contentsOf: $0) }
    }
    appendU32(0x53435231) // "SCR1"
    appendU32(1)
    appendU32(UInt32(headerJsonData.count))
    fileData.append(headerJsonData)
    fileData.append(payload)

    let rawURL = scanDir.appendingPathComponent("raw_scan.scraw")
    do {
      try fileData.write(to: rawURL, options: .atomic)
      return (url: rawURL, bytes: fileData.count)
    } catch {
      return nil
    }
  }

  private func buildFusedTexturedMesh(
    fusedMesh: FusedSurfaceMesh,
    alignedInputs: [AlignedKeyframeInput],
    tsdfFrameCount: Int,
    depthOnlyFrameCount: Int,
    walls: [WallSegment2D],
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double,
    minX: Float,
    minZ: Float
  ) -> [String: Any]? {
    let vCount = fusedMesh.vertices.count
    let triCount = fusedMesh.indices.count / 3
    let maxWallY = floorY + Float(ceilingHeight) + 0.15

    // 1. Per-wall dominant base paint RGB & luma from fused vertex colors
    var wallRSamples = [[Float]](repeating: [], count: walls.count)
    var wallGSamples = [[Float]](repeating: [], count: walls.count)
    var wallBSamples = [[Float]](repeating: [], count: walls.count)

    for v in 0..<vCount {
      let p = fusedMesh.vertices[v]
      let n = fusedMesh.normals[v]
      guard p.y >= floorY + 0.35 && p.y <= floorY + Float(ceilingHeight) - 0.08 else { continue }
      guard abs(n.y) < 0.48 else { continue }
      let p2 = SIMD2<Float>(p.x, p.z)
      let n2 = SIMD2<Float>(n.x, n.z)

      var bestWall = -1
      var bestAbsDist: Float = 0.16
      for wIdx in 0..<walls.count {
        let wall = walls[wIdx]
        guard simd_dot(n2, wall.inwardNormal) > 0.35 else { continue }
        let rel = p2 - wall.a
        let proj = simd_dot(rel, wall.dir)
        guard proj >= -0.10 && proj <= wall.len + 0.10 else { continue }
        let dist = abs(simd_dot(rel, wall.inwardNormal))
        if dist <= bestAbsDist {
          bestAbsDist = dist
          bestWall = wIdx
        }
      }
      if bestWall >= 0 {
        let c = fusedMesh.colors[v]
        wallRSamples[bestWall].append(c.x)
        wallGSamples[bestWall].append(c.y)
        wallBSamples[bestWall].append(c.z)
      }
    }

    var wallBaseRGB = [SIMD3<Float>](repeating: SIMD3<Float>(0.886, 0.867, 0.835), count: walls.count)
    var wallBaseLuma = [Float](repeating: 0.85, count: walls.count)
    var wallBaseHex = [String](repeating: "#e2ddd5", count: walls.count)

    for w in 0..<walls.count {
      if wallRSamples[w].count >= 12 {
        wallRSamples[w].sort()
        wallGSamples[w].sort()
        wallBSamples[w].sort()
        let mid = wallRSamples[w].count / 2
        let rgb = SIMD3<Float>(
          wallRSamples[w][mid],
          wallGSamples[w][mid],
          wallBSamples[w][mid]
        )
        wallBaseRGB[w] = rgb
        wallBaseLuma[w] = max(0.18, min(0.95, Self.luma(rgb)))
        let ri = Int(round(max(0.12, min(0.96, rgb.x)) * 255.0))
        let gi = Int(round(max(0.12, min(0.96, rgb.y)) * 255.0))
        let bi = Int(round(max(0.12, min(0.96, rgb.z)) * 255.0))
        wallBaseHex[w] = String(format: "#%02x%02x%02x", ri, gi, bi)
      }
    }

    // 2. Per-vertex paint mask & surface classification + 2-pass mesh adjacency smoothing
    var vertWallIdx = [Int](repeating: -1, count: vCount)
    var rawMask = [Float](repeating: 0.0, count: vCount)
    var vertLuma = [Float](repeating: 0.85, count: vCount)

    for v in 0..<vCount {
      let p = fusedMesh.vertices[v]
      let n = fusedMesh.normals[v]

      if p.y >= floorY + 0.01 && p.y <= maxWallY && abs(n.y) < 0.48 {
        let p2 = SIMD2<Float>(p.x, p.z)
        let n2 = SIMD2<Float>(n.x, n.z)
        var bestWall = -1
        var bestAbsDist: Float = 0.16

        for wIdx in 0..<walls.count {
          let wall = walls[wIdx]
          guard simd_dot(n2, wall.inwardNormal) > 0.35 else { continue }
          let rel = p2 - wall.a
          let proj = simd_dot(rel, wall.dir)
          guard proj >= -0.10 && proj <= wall.len + 0.10 else { continue }
          let absD = abs(simd_dot(rel, wall.inwardNormal))
          if absD <= bestAbsDist {
            bestAbsDist = absD
            bestWall = wIdx
          }
        }

        if bestWall >= 0 {
          vertWallIdx[v] = bestWall
          vertLuma[v] = wallBaseLuma[bestWall]
          let planeFactor = Self.smoothFalloff(bestAbsDist, fullBelow: 0.07, zeroAbove: 0.16)
          let rgb = fusedMesh.colors[v]
          let baseRGB = wallBaseRGB[bestWall]
          let rgbSum = max(0.05, rgb.x + rgb.y + rgb.z)
          let baseSum = max(0.05, baseRGB.x + baseRGB.y + baseRGB.z)
          let chromaDist = simd_length((rgb / rgbSum) - (baseRGB / baseSum))
          let chromaFactor = Self.smoothFalloff(chromaDist, fullBelow: 0.055, zeroAbove: 0.14)
          let lumaFactor = Self.smoothFalloff(abs(Self.luma(rgb) - wallBaseLuma[bestWall]), fullBelow: 0.16, zeroAbove: 0.42)
          rawMask[v] = planeFactor * chromaFactor * lumaFactor
          continue
        }
      }

      if abs(p.y - floorY) <= 0.11 && n.y > 0.72 {
        vertWallIdx[v] = -2
        rawMask[v] = Self.smoothFalloff(abs(p.y - floorY), fullBelow: 0.05, zeroAbove: 0.11)
      }
    }

    var vertNeighbors = [Set<Int>](repeating: [], count: vCount)
    for t in 0..<triCount {
      let base = t * 3
      let a = fusedMesh.indices[base]
      let b = fusedMesh.indices[base + 1]
      let c = fusedMesh.indices[base + 2]
      vertNeighbors[a].insert(b); vertNeighbors[a].insert(c)
      vertNeighbors[b].insert(a); vertNeighbors[b].insert(c)
      vertNeighbors[c].insert(a); vertNeighbors[c].insert(b)
    }

    var smoothedMask = rawMask
    for _ in 0..<2 {
      var nextMask = smoothedMask
      for v in 0..<vCount {
        let wIdx = vertWallIdx[v]
        guard wIdx >= 0 || wIdx == -2 else { continue }
        var acc = smoothedMask[v] * 2.0
        var wSum: Float = 2.0
        for nb in vertNeighbors[v] where vertWallIdx[nb] == wIdx {
          acc += smoothedMask[nb]
          wSum += 1.0
        }
        nextMask[v] = acc / wSum
      }
      smoothedMask = nextMask
    }

    // 3. Projective multi-view texture selection + exposure quality weighting
    struct CandScore {
      let kfIdx: Int
      let score: Float
    }
    var topCandidates = [[CandScore]](repeating: [], count: triCount)
    var assignedKf = [Int](repeating: -1, count: triCount)
    var anyFallbackKf = [Int](repeating: -1, count: triCount)
    var faceNormals = [SIMD3<Float>](repeating: SIMD3<Float>(0, 1, 0), count: triCount)

    let kCount = alignedInputs.count
    var kfExposureWeight = [Float](repeating: 1.0, count: kCount)
    for k in 0..<kCount {
      let rgbGrid = alignedInputs[k].kf.rgbGrid
      guard !rgbGrid.isEmpty else { continue }
      var lumaSum: Float = 0
      var blownCount = 0
      var sampleCount = 0
      var idx = 0
      while idx < rgbGrid.count {
        let l = Self.luma(rgbGrid[idx])
        lumaSum += l
        if l > 0.94 { blownCount += 1 }
        sampleCount += 1
        idx += 4
      }
      guard sampleCount > 0 else { continue }
      let meanLuma = lumaSum / Float(sampleCount)
      let blownFrac = Float(blownCount) / Float(sampleCount)
      var eq: Float = 1.0
      if meanLuma < 0.24 {
        eq *= max(Float(0.55), meanLuma / Float(0.24))
      }
      if blownFrac > 0.12 {
        eq *= max(Float(0.60), Float(1.0) - (blownFrac - Float(0.12)) * Float(1.6))
      }
      kfExposureWeight[k] = eq
    }

    // How well a photo fits a surface point: 1 when its own depth agrees, lower when it does not or an object edge is near
    let edgeMasks = alignedInputs.map { Self.depthEdgeMask($0) }
    func photoFit(_ k: Int, _ proj: ProjectedPoint, _ zKf: Float?) -> Float {
      let kf = alignedInputs[k].kf
      let c = max(0, min(kf.gridCols - 1, Int(round(proj.fxGrid))))
      let r = max(0, min(kf.gridRows - 1, Int(round(proj.fyGrid))))
      let edgeFactor: Float = edgeMasks[k][r * kf.gridCols + c] ? 0.35 : 1.0
      guard let zKf = zKf else { return edgeFactor * 0.5 }
      let tol = Float(0.02) + Float(0.03) * proj.zCam
      let excess = max(Float(0), abs(proj.zCam - zKf) - tol)
      return edgeFactor * max(Float(0.03), Float(1.0) - excess / (Float(2.0) * tol))
    }

    for t in 0..<triCount {
      let base = t * 3
      let i0 = fusedMesh.indices[base]
      let i1 = fusedMesh.indices[base + 1]
      let i2 = fusedMesh.indices[base + 2]
      let p0 = fusedMesh.vertices[i0]
      let p1 = fusedMesh.vertices[i1]
      let p2 = fusedMesh.vertices[i2]
      let c = (p0 + p1 + p2) * (1.0 / 3.0)

      let rawFN = simd_cross(p1 - p0, p2 - p0)
      let fnLen = simd_length(rawFN)
      let faceNormal = fnLen > 1e-6 ? (rawFN / fnLen) : fusedMesh.normals[i0]
      faceNormals[t] = faceNormal

      var strictCands: [CandScore] = []
      var relaxedCands: [CandScore] = []
      var anyBestKf = -1
      var anyBestScore: Float = -Float.greatestFiniteMagnitude

      for k in 0..<kCount {
        let input = alignedInputs[k]
        let kf = input.kf
        let toCamRaw = kf.cameraPos - c
        let toCamLen = simd_length(toCamRaw)
        guard toCamLen > 1e-4 else { continue }
        let cosView = simd_dot(faceNormal, toCamRaw / toCamLen)
        guard cosView >= -0.06 else { continue }

        guard let pr0 = Self.projectWorldPointAllowEdge(p0, into: kf),
              let pr1 = Self.projectWorldPointAllowEdge(p1, into: kf),
              let pr2 = Self.projectWorldPointAllowEdge(p2, into: kf),
              let prC = Self.projectWorldPointAllowEdge(c, into: kf) else {
          continue
        }

        let inBoundsAny =
          prC.u >= 0.0 && prC.u <= 1.0 && prC.v >= 0.0 && prC.v <= 1.0 &&
          pr0.u >= -0.08 && pr0.u <= 1.08 && pr0.v >= -0.08 && pr0.v <= 1.08 &&
          pr1.u >= -0.08 && pr1.u <= 1.08 && pr1.v >= -0.08 && pr1.v <= 1.08 &&
          pr2.u >= -0.08 && pr2.u <= 1.08 && pr2.v >= -0.08 && pr2.v <= 1.08
        guard inBoundsAny else { continue }

        var expW = kfExposureWeight[k]
        if kf.gridCols >= 2 && kf.gridRows >= 2,
           let cRGB = Self.sampleKeyframeRGB(
             kf: kf,
             fxGrid: max(Float(0.0), min(Float(kf.gridCols) - Float(1.001), prC.fxGrid)),
             fyGrid: max(Float(0.0), min(Float(kf.gridRows) - Float(1.001), prC.fyGrid))
           ),
           Self.luma(cRGB) > 0.95 {
          expW *= 0.25
        }
        let centerDist = max(abs(prC.u - 0.5), abs(prC.v - 0.5)) * 2.0
        let centerFactor = max(Float(0.35), Float(1.0) - Float(0.45) * centerDist)
        let calPen = Float(1.0) + kf.medianRelError * Float(2.5)
        var pitchFactor: Float = 1.0
        if abs(faceNormal.y) < 0.50 {
          let absFwdY = abs(kf.cameraFwd.y)
          if absFwdY > 0.38 {
            pitchFactor = max(Float(0.12), Float(1.0) - (absFwdY - Float(0.38)) * Float(2.0))
          }
        } else if faceNormal.y < -0.60 {
          if kf.cameraFwd.y < 0.38 {
            pitchFactor = max(Float(0.06), Float(1.0) - (Float(0.38) - kf.cameraFwd.y) * Float(2.5))
          }
        } else if faceNormal.y > 0.60 {
          if kf.cameraFwd.y > -0.35 {
            pitchFactor = max(Float(0.06), Float(1.0) - (kf.cameraFwd.y + Float(0.35)) * Float(2.2))
          }
        }

        let zKfOpt = Self.sampleAlignedDepth(
          kf: kf,
          depths: input.depths,
          validMask: input.validMask,
          fxGrid: prC.fxGrid,
          fyGrid: prC.fyGrid
        )

        let fit = photoFit(k, prC, zKfOpt)
        var isOccluded = false
        if let zKf = zKfOpt {
          isOccluded = prC.zCam - zKf > Self.occlusionTolerance(prC.zCam)
        }

        if isOccluded {
          // Shows something in front of this surface: the blended colour of all views is better than this photo
        } else if cosView >= 0.04 {
          let obliquePenalty: Float = cosView >= 0.12 ? 1.0 : 0.20
          let anyScore = (max(Float(0.05), cosView + Float(0.20)) * centerFactor * expW * pitchFactor * obliquePenalty) / max(Float(0.5), prC.zCam)
          if fit * anyScore > anyBestScore {
            anyBestScore = fit * anyScore
            anyBestKf = k
          }
        } else if cosView >= -0.06, let zKf = zKfOpt,
                  abs(prC.zCam - zKf) <= max(Float(0.18), Float(0.10) * prC.zCam) {
          let anyScore = (Float(0.05) * centerFactor * expW * pitchFactor * Float(0.08)) / max(Float(0.5), prC.zCam)
          if anyScore > anyBestScore {
            anyBestScore = anyScore
            anyBestKf = k
          }
        }

        let inBoundsStrict =
          pr0.u >= 0.015 && pr0.u <= 0.985 && pr0.v >= 0.015 && pr0.v <= 0.985 &&
          pr1.u >= 0.015 && pr1.u <= 0.985 && pr1.v >= 0.015 && pr1.v <= 0.985 &&
          pr2.u >= 0.015 && pr2.u <= 0.985 && pr2.v >= 0.015 && pr2.v <= 0.985 &&
          pr0.zCam >= 0.35 && pr0.zCam <= 5.4 &&
          pr1.zCam >= 0.35 && pr1.zCam <= 5.4 &&
          pr2.zCam >= 0.35 && pr2.zCam <= 5.4

        if inBoundsStrict && cosView >= 0.15 {
          if let zKf = zKfOpt {
            let occTol = max(Float(0.24), Float(0.15) * prC.zCam)
            if abs(prC.zCam - zKf) <= occTol && (prC.zCam - zKf) <= max(Float(0.24), Float(0.12) * prC.zCam) {
              let score = (pow(cosView, Float(1.8)) * centerFactor * expW * pitchFactor) / (pow(max(Float(0.5), prC.zCam), Float(0.75)) * calPen)
              strictCands.append(CandScore(kfIdx: k, score: fit * score))
              continue
            }
          } else if cosView >= 0.20, kf.gridCols > 0, kf.gridRows > 0, !input.depths.isEmpty {
            let nc = max(0, min(kf.gridCols - 1, Int(round(prC.fxGrid))))
            let nr = max(0, min(kf.gridRows - 1, Int(round(prC.fyGrid))))
            let rawZ = input.depths[nr * kf.gridCols + nc]
            if rawZ >= 0.40 && rawZ <= 5.2 && abs(prC.zCam - rawZ) <= max(Float(0.32), Float(0.20) * prC.zCam) && (prC.zCam - rawZ) <= max(Float(0.26), Float(0.13) * prC.zCam) {
              let score = (Float(0.65) * pow(cosView, Float(1.8)) * centerFactor * expW * pitchFactor) / (pow(max(Float(0.5), prC.zCam), Float(0.75)) * calPen)
              strictCands.append(CandScore(kfIdx: k, score: fit * score))
              continue
            }
          }
        }

        // Relaxed fallback candidate
        let inBoundsRelaxed =
          pr0.u >= -0.03 && pr0.u <= 1.03 && pr0.v >= -0.03 && pr0.v <= 1.03 &&
          pr1.u >= -0.03 && pr1.u <= 1.03 && pr1.v >= -0.03 && pr1.v <= 1.03 &&
          pr2.u >= -0.03 && pr2.u <= 1.03 && pr2.v >= -0.03 && pr2.v <= 1.03 &&
          pr0.zCam >= 0.25 && pr0.zCam <= 6.2 &&
          pr1.zCam >= 0.25 && pr1.zCam <= 6.2 &&
          pr2.zCam >= 0.25 && pr2.zCam <= 6.2
        if cosView >= 0.12 && inBoundsRelaxed {
          var occOk = true
          if let zKf = zKfOpt {
            occOk = abs(prC.zCam - zKf) <= max(Float(0.60), Float(0.35) * prC.zCam) && !isOccluded
          }
          if occOk {
            let score = (pow(cosView, Float(1.8)) * centerFactor * expW * pitchFactor) / (max(Float(0.5), prC.zCam) * calPen)
            relaxedCands.append(CandScore(kfIdx: k, score: fit * score))
          }
        }
      }

      anyFallbackKf[t] = anyBestKf
      if !strictCands.isEmpty {
        strictCands.sort { $0.score > $1.score }
        if strictCands.count > 4 {
          strictCands = Array(strictCands.prefix(4))
        }
        topCandidates[t] = strictCands
        assignedKf[t] = strictCands[0].kfIdx
      } else if !relaxedCands.isEmpty {
        relaxedCands.sort { $0.score > $1.score }
        if relaxedCands.count > 3 {
          relaxedCands = Array(relaxedCands.prefix(3))
        }
        topCandidates[t] = relaxedCands
        assignedKf[t] = relaxedCands[0].kfIdx
      }
    }

    // 4. Edge-based triangle adjacency & 12-pass planar MRF texture label smoothing
    var edgeToTris: [UInt64: (Int, Int)] = [:]
    edgeToTris.reserveCapacity(triCount * 2)
    var triNeighbors = [[Int]](repeating: [], count: triCount)

    @inline(__always)
    func triEdgeKey(_ a: Int, _ b: Int) -> UInt64 {
      let lo = UInt32(min(a, b))
      let hi = UInt32(max(a, b))
      return (UInt64(lo) << 32) | UInt64(hi)
    }

    for t in 0..<triCount {
      let base = t * 3
      let a = fusedMesh.indices[base]
      let b = fusedMesh.indices[base + 1]
      let c = fusedMesh.indices[base + 2]
      for ek in [triEdgeKey(a, b), triEdgeKey(b, c), triEdgeKey(c, a)] {
        if let existing = edgeToTris[ek] {
          if existing.1 < 0 {
            edgeToTris[ek] = (existing.0, t)
            triNeighbors[existing.0].append(t)
            triNeighbors[t].append(existing.0)
          }
        } else {
          edgeToTris[ek] = (t, -1)
        }
      }
    }

    func runMRFPasses(_ passes: Int) {
      for _ in 0..<passes {
        var nextAssigned = assignedKf
        for t in 0..<triCount {
          let cur = assignedKf[t]
          let cands = topCandidates[t]
          guard cur >= 0, !cands.isEmpty else { continue }
          let bestScore = cands[0].score
          let fnT = faceNormals[t]
          var votes: [Int: Int] = [:]
          for nb in triNeighbors[t] {
            let nbKf = assignedKf[nb]
            if nbKf >= 0 {
              let dot = simd_dot(fnT, faceNormals[nb])
              let flatW = dot > 0.72 ? 5 : (dot > 0.35 ? 2 : 1)
              votes[nbKf, default: 0] += flatW
            }
          }
          let curVotes = votes[cur] ?? 0
          var chosen = cur
          var chosenVotes = curVotes
          for cand in cands where cand.score >= bestScore * 0.25 {
            let v = votes[cand.kfIdx] ?? 0
            if v > chosenVotes && (v >= 2 || (curVotes == 0 && v >= 1)) {
              chosen = cand.kfIdx
              chosenVotes = v
            }
          }
          nextAssigned[t] = chosen
        }
        assignedKf = nextAssigned
      }
    }

    func absorbSmallTexturePatches(_ maxPatchTris: Int) {
      var visited = [Bool](repeating: false, count: triCount)
      for startT in 0..<triCount {
        let patchKf = assignedKf[startT]
        if patchKf < 0 || visited[startT] { continue }
        visited[startT] = true
        var comp = [startT]
        var head = 0
        var borderVotes: [Int: Int] = [:]

        while head < comp.count {
          let t = comp[head]
          head += 1
          for nb in triNeighbors[t] {
            let nbKf = assignedKf[nb]
            if nbKf == patchKf {
              if !visited[nb] {
                visited[nb] = true
                comp.append(nb)
              }
            } else if nbKf >= 0 {
              borderVotes[nbKf, default: 0] += 1
            }
          }
        }

        guard comp.count < maxPatchTris, !borderVotes.isEmpty else { continue }
        let sortedNbs = borderVotes.sorted { $0.value > $1.value }

        for t in comp {
          let base = t * 3
          let p0 = fusedMesh.vertices[fusedMesh.indices[base]]
          let p1 = fusedMesh.vertices[fusedMesh.indices[base + 1]]
          let p2 = fusedMesh.vertices[fusedMesh.indices[base + 2]]
          let c = (p0 + p1 + p2) * (1.0 / 3.0)
          let fnT = faceNormals[t]

          for (candKf, _) in sortedNbs {
            let input = alignedInputs[candKf]
            let kf = input.kf
            let toCamRaw = kf.cameraPos - c
            let toCamLen = simd_length(toCamRaw)
            guard toCamLen > 1e-4 else { continue }
            let cosView = simd_dot(fnT, toCamRaw / toCamLen)
            guard cosView >= 0.12 else { continue }

            guard let pr0 = Self.projectWorldPointAllowEdge(p0, into: kf),
                  let pr1 = Self.projectWorldPointAllowEdge(p1, into: kf),
                  let pr2 = Self.projectWorldPointAllowEdge(p2, into: kf),
                  let prC = Self.projectWorldPointAllowEdge(c, into: kf),
                  pr0.u >= -0.01 && pr0.u <= 1.01 && pr0.v >= -0.01 && pr0.v <= 1.01,
                  pr1.u >= -0.01 && pr1.u <= 1.01 && pr1.v >= -0.01 && pr1.v <= 1.01,
                  pr2.u >= -0.01 && pr2.u <= 1.01 && pr2.v >= -0.01 && pr2.v <= 1.01,
                  pr0.zCam >= 0.25 && pr0.zCam <= 6.2,
                  pr1.zCam >= 0.25 && pr1.zCam <= 6.2,
                  pr2.zCam >= 0.25 && pr2.zCam <= 6.2 else {
              continue
            }

            let zKfOpt = Self.sampleAlignedDepth(
              kf: kf,
              depths: input.depths,
              validMask: input.validMask,
              fxGrid: prC.fxGrid,
              fyGrid: prC.fyGrid
            )
            guard photoFit(candKf, prC, zKfOpt) >= 0.5 else { continue }
            if let zKf = zKfOpt, (abs(prC.zCam - zKf) > max(Float(0.55), Float(0.32) * prC.zCam) || (prC.zCam - zKf) > Self.occlusionTolerance(prC.zCam)) {
              continue
            }

            assignedKf[t] = candKf
            break
          }
        }
      }
    }

    runMRFPasses(20)
    absorbSmallTexturePatches(160)

    // Connected neighbor keyframe propagation across up to 24 passes (stopping early, coplanar + depth-gated)
    for _ in 0..<24 {
      var filled = assignedKf
      var changed = false
      for t in 0..<triCount where assignedKf[t] < 0 {
        let base = t * 3
        let p0 = fusedMesh.vertices[fusedMesh.indices[base]]
        let p1 = fusedMesh.vertices[fusedMesh.indices[base + 1]]
        let p2 = fusedMesh.vertices[fusedMesh.indices[base + 2]]
        let c = (p0 + p1 + p2) * (1.0 / 3.0)
        let fnT = faceNormals[t]
        for nb in triNeighbors[t] {
          let nbKf = assignedKf[nb]
          guard nbKf >= 0 else { continue }
          let inputNb = alignedInputs[nbKf]
          let kf = inputNb.kf
          let toCamRaw = kf.cameraPos - c
          let toCamLen = simd_length(toCamRaw)
          guard toCamLen > 1e-4 else { continue }
          let nDot = simd_dot(fnT, faceNormals[nb])
          let cosView = simd_dot(fnT, toCamRaw / toCamLen)
          guard cosView >= (nDot >= 0.35 ? Float(-0.05) : Float(0.12)) else { continue }
          if let pr0 = Self.projectWorldPointAllowEdge(p0, into: kf),
             let pr1 = Self.projectWorldPointAllowEdge(p1, into: kf),
             let pr2 = Self.projectWorldPointAllowEdge(p2, into: kf),
             let prC = Self.projectWorldPointAllowEdge(c, into: kf),
             pr0.u >= -0.04 && pr0.u <= 1.04 && pr0.v >= -0.04 && pr0.v <= 1.04,
             pr1.u >= -0.04 && pr1.u <= 1.04 && pr1.v >= -0.04 && pr1.v <= 1.04,
             pr2.u >= -0.04 && pr2.u <= 1.04 && pr2.v >= -0.04 && pr2.v <= 1.04 {
            if let zKf = Self.sampleAlignedDepth(
              kf: kf,
              depths: inputNb.depths,
              validMask: inputNb.validMask,
              fxGrid: prC.fxGrid,
              fyGrid: prC.fyGrid
            ), (abs(prC.zCam - zKf) > max(Float(0.75), Float(0.42) * prC.zCam) || (prC.zCam - zKf) > Self.occlusionTolerance(prC.zCam)) {
              continue
            }
            filled[t] = nbKf
            changed = true
            break
          }
        }
      }
      assignedKf = filled
      if !changed { break }
    }

    // Any-frustum fallback ONLY after connected propagation, keeping hole_fill strictly for true blind spots
    for t in 0..<triCount where assignedKf[t] < 0 {
      if anyFallbackKf[t] >= 0 {
        assignedKf[t] = anyFallbackKf[t]
      }
    }

    // Front-facing boundary photo inheritance for genuine blind-spot caps
    for _ in 0..<16 {
      var filled = assignedKf
      var changed = false
      for t in 0..<triCount where assignedKf[t] < 0 {
        let base = t * 3
        let p0 = fusedMesh.vertices[fusedMesh.indices[base]]
        let p1 = fusedMesh.vertices[fusedMesh.indices[base + 1]]
        let p2 = fusedMesh.vertices[fusedMesh.indices[base + 2]]
        let c = (p0 + p1 + p2) * (1.0 / 3.0)
        let fnT = faceNormals[t]
        for nb in triNeighbors[t] {
          let nbKf = assignedKf[nb]
          guard nbKf >= 0 else { continue }
          let kf = alignedInputs[nbKf].kf
          let toCamRaw = kf.cameraPos - c
          let toCamLen = simd_length(toCamRaw)
          guard toCamLen > 1e-4 else { continue }
          let cosView = simd_dot(fnT, toCamRaw / toCamLen)
          guard cosView >= 0.02 else { continue }
          if let prC = Self.projectWorldPointAllowEdge(c, into: kf),
             let zKf = Self.sampleAlignedDepth(
               kf: kf,
               depths: alignedInputs[nbKf].depths,
               validMask: alignedInputs[nbKf].validMask,
               fxGrid: prC.fxGrid,
               fyGrid: prC.fyGrid
             ),
             prC.zCam - zKf > Self.occlusionTolerance(prC.zCam) {
            continue
          }
          if let pr0 = Self.projectWorldPointAllowEdge(p0, into: kf),
             let pr1 = Self.projectWorldPointAllowEdge(p1, into: kf),
             let pr2 = Self.projectWorldPointAllowEdge(p2, into: kf),
             pr0.u >= -0.02 && pr0.u <= 1.02 && pr0.v >= -0.02 && pr0.v <= 1.02,
             pr1.u >= -0.02 && pr1.u <= 1.02 && pr1.v >= -0.02 && pr1.v <= 1.02,
             pr2.u >= -0.02 && pr2.u <= 1.02 && pr2.v >= -0.02 && pr2.v <= 1.02,
             pr0.zCam >= 0.22 && pr0.zCam <= 6.5,
             pr1.zCam >= 0.22 && pr1.zCam <= 6.5,
             pr2.zCam >= 0.22 && pr2.zCam <= 6.5 {
            filled[t] = nbKf
            changed = true
            break
          }
        }
      }
      assignedKf = filled
      if !changed { break }
    }

    // Quick 8-pass MRF cleanup + small-patch absorption after propagation so borders stay cohesive
    runMRFPasses(8)
    absorbSmallTexturePatches(110)

    // Compute highlight-safe maximum gain cap per keyframe from 95th-percentile luminance
    var kfMaxSafeGain = [Float](repeating: 1.38, count: kCount)
    for k in 0..<kCount {
      let rgb = alignedInputs[k].kf.rgbGrid
      var lumas: [Float] = []
      lumas.reserveCapacity(rgb.count / 3 + 1)
      var i = 0
      while i < rgb.count {
        lumas.append(Self.luma(rgb[i]))
        i += 3
      }
      if lumas.count >= 20 {
        lumas.sort()
        let p95 = lumas[(lumas.count * 95) / 100]
        kfMaxSafeGain[k] = max(Float(1.0), min(Float(1.38), Float(0.98) / max(Float(0.15), p95)))
      }
    }

    // Global per-keyframe RGB exposure & white-balance equalization across shared texture seams
    struct SeamColorPair {
      let k0: Int
      let k1: Int
      let rgb0: SIMD3<Float>
      let rgb1: SIMD3<Float>
    }
    var seamPairs: [SeamColorPair] = []
    seamPairs.reserveCapacity(2048)

    for (ek, pair) in edgeToTris where pair.1 >= 0 {
      let k0 = assignedKf[pair.0]
      let k1 = assignedKf[pair.1]
      guard k0 >= 0 && k1 >= 0 && k0 != k1 && k0 < kCount && k1 < kCount else { continue }
      let vA = Int(ek >> 32)
      let vB = Int(ek & 0xFFFFFFFF)
      guard vA < vCount && vB < vCount else { continue }
      let pMid = (fusedMesh.vertices[vA] + fusedMesh.vertices[vB]) * 0.5
      let kf0 = alignedInputs[k0].kf
      let kf1 = alignedInputs[k1].kf
      guard let pr0 = Self.projectWorldPointAllowEdge(pMid, into: kf0),
            let pr1 = Self.projectWorldPointAllowEdge(pMid, into: kf1),
            let rgb0 = Self.sampleKeyframeRGB(kf: kf0, fxGrid: pr0.fxGrid, fyGrid: pr0.fyGrid),
            let rgb1 = Self.sampleKeyframeRGB(kf: kf1, fxGrid: pr1.fxGrid, fyGrid: pr1.fyGrid) else {
        continue
      }
      let l0 = Self.luma(rgb0)
      let l1 = Self.luma(rgb1)
      guard l0 >= 0.04 && l0 <= 0.94 && l1 >= 0.04 && l1 <= 0.94 &&
            min(rgb0.x, min(rgb0.y, rgb0.z)) >= 0.03 &&
            min(rgb1.x, min(rgb1.y, rgb1.z)) >= 0.03 else {
        continue
      }
      seamPairs.append(SeamColorPair(k0: k0, k1: k1, rgb0: rgb0, rgb1: rgb1))
      if seamPairs.count >= 40000 { break }
    }

    var keyframeColorGains = [SIMD3<Float>](repeating: SIMD3<Float>(1.0, 1.0, 1.0), count: kCount)
    if seamPairs.count >= 8 {
      var activeKfs = Set<Int>()
      for sp in seamPairs {
        activeKfs.insert(sp.k0)
        activeKfs.insert(sp.k1)
      }
      let reg: Float = 0.25
      for _ in 0..<32 {
        var num = [SIMD3<Float>](repeating: SIMD3<Float>(reg, reg, reg), count: kCount)
        var den = [SIMD3<Float>](repeating: SIMD3<Float>(reg, reg, reg), count: kCount)
        for sp in seamPairs {
          let g0 = keyframeColorGains[sp.k0]
          let g1 = keyframeColorGains[sp.k1]
          let diffX = abs(g0.x * sp.rgb0.x - g1.x * sp.rgb1.x)
          let diffY = abs(g0.y * sp.rgb0.y - g1.y * sp.rgb1.y)
          let diffZ = abs(g0.z * sp.rgb0.z - g1.z * sp.rgb1.z)
          let hw = SIMD3<Float>(
            diffX <= 0.10 ? 1.0 : (0.10 / diffX),
            diffY <= 0.10 ? 1.0 : (0.10 / diffY),
            diffZ <= 0.10 ? 1.0 : (0.10 / diffZ)
          )
          let r0Sq = sp.rgb0 * sp.rgb0
          let r1Sq = sp.rgb1 * sp.rgb1
          let cross = hw * sp.rgb0 * sp.rgb1
          num[sp.k0] += cross * g1
          den[sp.k0] += hw * r0Sq
          num[sp.k1] += cross * g0
          den[sp.k1] += hw * r1Sq
        }
        var nextGains = keyframeColorGains
        var logSum = SIMD3<Float>(0, 0, 0)
        var activeCount: Float = 0
        for k in activeKfs {
          let maxG = kfMaxSafeGain[k]
          let target = SIMD3<Float>(
            num[k].x / max(1e-4, den[k].x),
            num[k].y / max(1e-4, den[k].y),
            num[k].z / max(1e-4, den[k].z)
          )
          let damped = keyframeColorGains[k] * 0.4 + target * 0.6
          let clamped = SIMD3<Float>(
            max(0.58, min(maxG, damped.x)),
            max(0.58, min(maxG, damped.y)),
            max(0.58, min(maxG, damped.z))
          )
          nextGains[k] = clamped
          logSum += SIMD3<Float>(log(clamped.x), log(clamped.y), log(clamped.z))
          activeCount += 1.0
        }
        if activeCount > 0 {
          let meanInv = SIMD3<Float>(
            exp(-logSum.x / activeCount),
            exp(-logSum.y / activeCount),
            exp(-logSum.z / activeCount)
          )
          for k in activeKfs {
            let maxG = kfMaxSafeGain[k]
            let normG = nextGains[k] * meanInv
            let clampedNorm = SIMD3<Float>(
              max(0.58, min(maxG, normG.x)),
              max(0.58, min(maxG, normG.y)),
              max(0.58, min(maxG, normG.z))
            )
            let gLum = Self.luma(clampedNorm)
            let minCh = max(Float(0.58), gLum * Float(0.94))
            let maxCh = min(maxG, gLum * Float(1.06))
            nextGains[k] = SIMD3<Float>(
              max(minCh, min(maxCh, clampedNorm.x)),
              max(minCh, min(maxCh, clampedNorm.y)),
              max(minCh, min(maxCh, clampedNorm.z))
            )
          }
        }
        keyframeColorGains = nextGains
      }
    }

    // 5. Group triangles per keyframe & pack into SCM1 chunks (cull back-facing TSDF back-shells from fallback)
    var camCentroid = SIMD3<Float>(0, 0, 0)
    if kCount > 0 {
      for k in 0..<kCount {
        camCentroid += alignedInputs[k].kf.cameraPos
      }
      camCentroid /= Float(kCount)
    }

    func isBackFacingFallbackTri(_ t: Int) -> Bool {
      let base = t * 3
      let c = (
        fusedMesh.vertices[fusedMesh.indices[base]] +
        fusedMesh.vertices[fusedMesh.indices[base + 1]] +
        fusedMesh.vertices[fusedMesh.indices[base + 2]]
      ) * (1.0 / 3.0)
      let fn = faceNormals[t]

      var hasViewingKf = false
      var bestViewDot: Float = -2.0
      for k in 0..<kCount {
        let kf = alignedInputs[k].kf
        guard let prC = Self.projectWorldPointAllowEdge(c, into: kf),
              prC.u >= 0.0 && prC.u <= 1.0 && prC.v >= 0.0 && prC.v <= 1.0 &&
              prC.zCam >= 0.25 && prC.zCam <= 6.5 else {
          continue
        }
        hasViewingKf = true
        let toCamRaw = kf.cameraPos - c
        let toCamLen = simd_length(toCamRaw)
        if toCamLen > 1e-4 {
          let d = simd_dot(fn, toCamRaw / toCamLen)
          if d > bestViewDot { bestViewDot = d }
        }
      }

      let toCenterRaw = camCentroid - c
      let toCenterLen = max(Float(1e-4), simd_length(toCenterRaw))
      let toCenterDot = simd_dot(fn, toCenterRaw / toCenterLen)
      return (hasViewingKf ? bestViewDot : toCenterDot) < -0.05
    }

    var trisByKf = [[Int]](repeating: [], count: kCount)
    var fallbackTris: [Int] = []
    for t in 0..<triCount {
      let k = assignedKf[t]
      if k >= 0 && k < kCount {
        trisByKf[k].append(t)
      } else if !isBackFacingFallbackTri(t) {
        fallbackTris.append(t)
      }
    }

    struct PackedFusedChunk {
      let kfIdx: Int
      let jpegData: Data
      let texWidth: Int
      let texHeight: Int
      let colorGain: SIMD3<Float>
      let verts8: [Float]
      let localToOrig: [Int]?
      let fallbackVertGains: [Float]?
      let indices: [UInt16]
      let vertexCount: Int
    }

    var packedChunks: [PackedFusedChunk] = []
    packedChunks.reserveCapacity(kCount + 2)

    for k in 0..<kCount {
      let triList = trisByKf[k]
      guard !triList.isEmpty else { continue }
      let kf = alignedInputs[k].kf
      let gain = keyframeColorGains[k]

      var remap = [Int](repeating: -1, count: vCount)
      var localToOrig: [Int] = []
      var chunkFloats: [Float] = []
      var chunkIndices: [UInt16] = []
      var nextVert = 0

      func flushChunk() {
        let triAligned = (chunkIndices.count / 3) * 3
        if triAligned >= 3 && nextVert >= 3 {
          if triAligned < chunkIndices.count {
            chunkIndices.removeLast(chunkIndices.count - triAligned)
          }
          packedChunks.append(PackedFusedChunk(
            kfIdx: k,
            jpegData: kf.jpegData,
            texWidth: kf.texWidth,
            texHeight: kf.texHeight,
            colorGain: gain,
            verts8: chunkFloats,
            localToOrig: localToOrig,
            fallbackVertGains: nil,
            indices: chunkIndices,
            vertexCount: nextVert
          ))
        }
        remap = [Int](repeating: -1, count: vCount)
        localToOrig = []
        chunkFloats = []
        chunkIndices = []
        nextVert = 0
      }

      for t in triList {
        if nextVert + 3 >= 65500 {
          flushChunk()
        }
        let base = t * 3
        let triVerts = [
          fusedMesh.indices[base],
          fusedMesh.indices[base + 1],
          fusedMesh.indices[base + 2]
        ]

        var localIdx: [UInt16] = []
        localIdx.reserveCapacity(3)
        var validTri = true

        for origV in triVerts {
          var mapped = remap[origV]
          if mapped < 0 {
            let p = fusedMesh.vertices[origV]
            guard let proj = Self.projectWorldPointAllowEdge(p, into: kf) else {
              validTri = false
              break
            }
            let uClamped = max(0.002, min(0.998, proj.u))
            let vClamped = max(0.002, min(0.998, proj.v))

            mapped = nextVert
            remap[origV] = mapped
            localToOrig.append(origV)
            nextVert += 1

            chunkFloats.append(p.x - minX)
            chunkFloats.append(max(-0.05, p.y - floorY))
            chunkFloats.append(p.z - minZ)
            chunkFloats.append(uClamped)
            chunkFloats.append(vClamped)
            chunkFloats.append(smoothedMask[origV])
            chunkFloats.append(Float(vertWallIdx[origV]))
            chunkFloats.append(vertLuma[origV])
          }
          localIdx.append(UInt16(mapped))
        }

        if validTri && localIdx.count == 3 {
          chunkIndices.append(localIdx[0])
          chunkIndices.append(localIdx[1])
          chunkIndices.append(localIdx[2])
        } else if !isBackFacingFallbackTri(t) {
          fallbackTris.append(t)
        }
      }

      flushChunk()
    }

    if !fallbackTris.isEmpty, let colorCubeJPEG = Self.makeColorCubeAtlasJPEG() {
      // 6-pass boundary-anchored Laplacian RGB smoothing on untextured hole_fill vertices
      var smoothFbColors = fusedMesh.colors
      var isTexturedVert = [Bool](repeating: false, count: vCount)
      for t in 0..<triCount {
        let k = assignedKf[t]
        if k >= 0 && k < kCount {
          let base = t * 3
          isTexturedVert[fusedMesh.indices[base]] = true
          isTexturedVert[fusedMesh.indices[base + 1]] = true
          isTexturedVert[fusedMesh.indices[base + 2]] = true
        }
      }
      var untexturedSet = Set<Int>()
      for t in fallbackTris {
        let base = t * 3
        for m in 0..<3 {
          let vi = fusedMesh.indices[base + m]
          if !isTexturedVert[vi] {
            untexturedSet.insert(vi)
          }
        }
      }
      let untexturedVerts = Array(untexturedSet)
      for v in untexturedVerts {
        let lum = Self.luma(smoothFbColors[v])
        if lum > 0.80 {
          let over = lum - 0.80
          let targetLum = 0.80 + 0.08 * (over / (0.08 + over))
          smoothFbColors[v] *= (targetLum / max(Float(1e-4), lum))
        }
      }
      for _ in 0..<10 {
        var nextCols = smoothFbColors
        for v in untexturedVerts {
          var sr = smoothFbColors[v].x
          var sg = smoothFbColors[v].y
          var sb = smoothFbColors[v].z
          var wSum: Float = 1.0
          for nb in vertNeighbors[v] {
            sr += smoothFbColors[nb].x
            sg += smoothFbColors[nb].y
            sb += smoothFbColors[nb].z
            wSum += 1.0
          }
          nextCols[v] = SIMD3<Float>(sr / wSum, sg / wSum, sb / wSum)
        }
        smoothFbColors = nextCols
      }

      var chunkFloats: [Float] = []
      var chunkIndices: [UInt16] = []
      var fallbackGains: [Float] = []
      var nextVert = 0

      func flushFallbackChunk() {
        let triAligned = (chunkIndices.count / 3) * 3
        if triAligned >= 3 && nextVert >= 3 {
          if triAligned < chunkIndices.count {
            chunkIndices.removeLast(chunkIndices.count - triAligned)
          }
          packedChunks.append(PackedFusedChunk(
            kfIdx: -1,
            jpegData: colorCubeJPEG,
            texWidth: 256,
            texHeight: 256,
            colorGain: SIMD3<Float>(1.0, 1.0, 1.0),
            verts8: chunkFloats,
            localToOrig: nil,
            fallbackVertGains: fallbackGains,
            indices: chunkIndices,
            vertexCount: nextVert
          ))
        }
        chunkFloats = []
        chunkIndices = []
        fallbackGains = []
        nextVert = 0
      }

      for t in fallbackTris {
        if nextVert + 3 >= 65500 {
          flushFallbackChunk()
        }
        let base = t * 3
        let i0 = fusedMesh.indices[base]
        let i1 = fusedMesh.indices[base + 1]
        let i2 = fusedMesh.indices[base + 2]
        let avgCol = (smoothFbColors[i0] + smoothFbColors[i1] + smoothFbColors[i2]) * (1.0 / 3.0)
        let r4 = max(avgCol.x > 0.02 ? 1 : 0, min(15, Int(round(max(Float(0.0), min(Float(1.0), avgCol.x)) * Float(15.0)))))
        let g4 = max(avgCol.y > 0.02 ? 1 : 0, min(15, Int(round(max(Float(0.0), min(Float(1.0), avgCol.y)) * Float(15.0)))))
        let b4 = max(avgCol.z > 0.02 ? 1 : 0, min(15, Int(round(max(Float(0.0), min(Float(1.0), avgCol.z)) * Float(15.0)))))
        let tileX = (b4 & 3) * 16 + r4
        let tileY = (b4 >> 2) * 16 + g4
        let uTile = (Float(tileX) * Float(4.0) + Float(2.0)) / Float(256.0)
        let vTile = (Float(tileY) * Float(4.0) + Float(2.0)) / Float(256.0)
        let tR = max(Float(1.0 / 15.0), Float(r4) / Float(15.0))
        let tG = max(Float(1.0 / 15.0), Float(g4) / Float(15.0))
        let tB = max(Float(1.0 / 15.0), Float(b4) / Float(15.0))

        for origV in [i0, i1, i2] {
          let p = fusedMesh.vertices[origV]
          let vc = smoothFbColors[origV]
          let vIdx = nextVert
          nextVert += 1
          chunkFloats.append(p.x - minX)
          chunkFloats.append(max(-0.05, p.y - floorY))
          chunkFloats.append(p.z - minZ)
          chunkFloats.append(uTile)
          chunkFloats.append(vTile)
          chunkFloats.append(smoothedMask[origV])
          chunkFloats.append(Float(vertWallIdx[origV]))
          chunkFloats.append(vertLuma[origV])
          fallbackGains.append(max(Float(0.42), min(Float(2.25), vc.x / tR)))
          fallbackGains.append(max(Float(0.42), min(Float(2.25), vc.y / tG)))
          fallbackGains.append(max(Float(0.42), min(Float(2.25), vc.z / tB)))
          chunkIndices.append(UInt16(vIdx))
        }
      }

      flushFallbackChunk()
    }

    guard !packedChunks.isEmpty else { return nil }

    // 6. Waechter Per-Vertex Seam Color Blending (SCM1 v2)
    var chunkLogGains = [[Float]](repeating: [], count: packedChunks.count)
    var chunkIsPinned = [[Bool]](repeating: [], count: packedChunks.count)
    var origVertRefs: [Int: [(Int, Int)]] = [:]
    origVertRefs.reserveCapacity(vCount / 4)

    for cIdx in 0..<packedChunks.count {
      let pc = packedChunks[cIdx]
      chunkLogGains[cIdx] = [Float](repeating: 0.0, count: pc.vertexCount * 3)
      chunkIsPinned[cIdx] = [Bool](repeating: false, count: pc.vertexCount)
      if pc.kfIdx >= 0, let l2o = pc.localToOrig {
        for (lv, ov) in l2o.enumerated() {
          origVertRefs[ov, default: []].append((cIdx, lv))
        }
      }
    }

    let loLog = log(Float(0.58))
    let hiLog = log(Float(1.30))
    for (ov, refs) in origVertRefs where refs.count >= 2 {
      let p = fusedMesh.vertices[ov]
      var samples: [(cIdx: Int, lv: Int, col: SIMD3<Float>, lum: Float)] = []
      samples.reserveCapacity(refs.count)

      for (cIdx, lv) in refs {
        let pc = packedChunks[cIdx]
        let kf = alignedInputs[pc.kfIdx].kf
        guard kf.gridCols >= 2, kf.gridRows >= 2,
              let proj = Self.projectWorldPointAllowEdge(p, into: kf),
              let rgb = Self.sampleKeyframeRGB(
                kf: kf,
                fxGrid: max(Float(0.0), min(Float(kf.gridCols) - Float(1.001), proj.fxGrid)),
                fyGrid: max(Float(0.0), min(Float(kf.gridRows) - Float(1.001), proj.fyGrid))
              ) else {
          continue
        }
        let c = rgb * pc.colorGain
        let lum = Self.luma(c)
        if min(c.x, min(c.y, c.z)) >= 0.03 && lum >= 0.03 && lum <= 0.94 {
          samples.append((cIdx: cIdx, lv: lv, col: c, lum: lum))
        }
      }

      guard samples.count >= 2 else { continue }
      var cMean = SIMD3<Float>(0, 0, 0)
      for s in samples {
        cMean += s.col
      }
      cMean /= Float(samples.count)

      for s in samples {
        chunkIsPinned[s.cIdx][s.lv] = true
        let base = s.lv * 3
        let hiDamp: Float = s.lum > 0.72 ? max(Float(0.0), min(Float(1.0), (Float(0.92) - s.lum) / Float(0.20))) : Float(1.0)
        var rawLogR = log(max(Float(0.04), cMean.x) / max(Float(0.04), s.col.x))
        var rawLogG = log(max(Float(0.04), cMean.y) / max(Float(0.04), s.col.y))
        var rawLogB = log(max(Float(0.04), cMean.z) / max(Float(0.04), s.col.z))
        if rawLogR > 0 { rawLogR *= hiDamp }
        if rawLogG > 0 { rawLogG *= hiDamp }
        if rawLogB > 0 { rawLogB *= hiDamp }
        let mLog = (rawLogR + rawLogG + rawLogB) / Float(3.0)
        let logMinCh = mLog - Float(0.11)
        let logMaxCh = mLog + Float(0.11)
        chunkLogGains[s.cIdx][base] = max(loLog, min(hiLog, max(logMinCh, min(logMaxCh, rawLogR))))
        chunkLogGains[s.cIdx][base + 1] = max(loLog, min(hiLog, max(logMinCh, min(logMaxCh, rawLogG))))
        chunkLogGains[s.cIdx][base + 2] = max(loLog, min(hiLog, max(logMinCh, min(logMaxCh, rawLogB))))
      }
    }

    for cIdx in 0..<packedChunks.count where packedChunks[cIdx].kfIdx >= 0 {
      let pc = packedChunks[cIdx]
      let vCnt = pc.vertexCount
      var adj = [Set<Int>](repeating: [], count: vCnt)
      let iCnt = pc.indices.count
      var i = 0
      while i + 2 < iCnt {
        let a = Int(pc.indices[i])
        let b = Int(pc.indices[i + 1])
        let c = Int(pc.indices[i + 2])
        if a < vCnt && b < vCnt && c < vCnt {
          adj[a].insert(b); adj[a].insert(c)
          adj[b].insert(a); adj[b].insert(c)
          adj[c].insert(a); adj[c].insert(b)
        }
        i += 3
      }
      let pinned = chunkIsPinned[cIdx]
      var cur = chunkLogGains[cIdx]
      for _ in 0..<40 {
        var next = cur
        for v in 0..<vCnt where !pinned[v] {
          let nbs = adj[v]
          guard !nbs.isEmpty else { continue }
          var sr: Float = 0
          var sg: Float = 0
          var sb: Float = 0
          for nb in nbs {
            let off = nb * 3
            sr += cur[off]
            sg += cur[off + 1]
            sb += cur[off + 2]
          }
          let den = Float(nbs.count) + Float(0.008)
          let base = v * 3
          next[base] = sr / den
          next[base + 1] = sg / den
          next[base + 2] = sb / den
        }
        cur = next
      }
      chunkLogGains[cIdx] = cur
    }

    guard let docsURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
      return nil
    }
    let scanDir = docsURL
      .appendingPathComponent("scanspace-meshes", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)

    do {
      try FileManager.default.createDirectory(at: scanDir, withIntermediateDirectories: true)
    } catch {
      return nil
    }

    let totalVerts = packedChunks.reduce(0) { $0 + $1.vertexCount }
    let totalIndices = packedChunks.reduce(0) { $0 + $1.indices.count }

    var binData = Data(capacity: 16 + totalVerts * 11 * 4 + totalIndices * 2)
    func appendUInt32LE(_ val: UInt32) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { binData.append(contentsOf: $0) }
    }

    appendUInt32LE(0x53434D31) // "SCM1"
    appendUInt32LE(2)
    appendUInt32LE(UInt32(totalVerts))
    appendUInt32LE(UInt32(totalIndices))

    for (cIdx, pc) in packedChunks.enumerated() {
      let g = pc.colorGain
      let logs = chunkLogGains[cIdx]
      for v in 0..<pc.vertexCount {
        let b8 = v * 8
        for k in 0..<8 {
          appendUInt32LE(pc.verts8[b8 + k].bitPattern)
        }
        if pc.kfIdx >= 0 {
          let b3 = v * 3
          let gr = max(Float(0.55), min(Float(1.38), g.x * exp(logs[b3])))
          let gg = max(Float(0.55), min(Float(1.38), g.y * exp(logs[b3 + 1])))
          let gb = max(Float(0.55), min(Float(1.38), g.z * exp(logs[b3 + 2])))
          appendUInt32LE(gr.bitPattern)
          appendUInt32LE(gg.bitPattern)
          appendUInt32LE(gb.bitPattern)
        } else if let fGains = pc.fallbackVertGains, v * 3 + 2 < fGains.count {
          let b3 = v * 3
          appendUInt32LE(fGains[b3].bitPattern)
          appendUInt32LE(fGains[b3 + 1].bitPattern)
          appendUInt32LE(fGains[b3 + 2].bitPattern)
        } else {
          appendUInt32LE(Float(1.0).bitPattern)
          appendUInt32LE(Float(1.0).bitPattern)
          appendUInt32LE(Float(1.0).bitPattern)
        }
      }
    }

    for pc in packedChunks {
      for idxVal in pc.indices {
        var le = idxVal.littleEndian
        withUnsafeBytes(of: &le) { binData.append(contentsOf: $0) }
      }
    }

    let meshURL = scanDir.appendingPathComponent("mesh.bin")
    do {
      try binData.write(to: meshURL, options: .atomic)
    } catch {
      return nil
    }

    var writtenTexByKf: [Int: URL] = [:]
    var kfManifests: [[String: Any]] = []
    kfManifests.reserveCapacity(packedChunks.count)
    var vertOffset = 0
    var indexOffset = 0

    for (outIdx, pc) in packedChunks.enumerated() {
      let texURL: URL
      if let existingURL = writtenTexByKf[pc.kfIdx] {
        texURL = existingURL
      } else {
        let filename = pc.kfIdx >= 0 ? "kf_\(pc.kfIdx).jpg" : "hole_fill.jpg"
        let newURL = scanDir.appendingPathComponent(filename)
        do {
          try pc.jpegData.write(to: newURL, options: .atomic)
        } catch {
          return nil
        }
        writtenTexByKf[pc.kfIdx] = newURL
        texURL = newURL
      }

      let gain = pc.colorGain
      kfManifests.append([
        "id": "kf-\(outIdx)",
        "textureUri": texURL.absoluteString,
        "width": pc.texWidth,
        "height": pc.texHeight,
        "vertexOffset": vertOffset,
        "vertexCount": pc.vertexCount,
        "indexOffset": indexOffset,
        "indexCount": pc.indices.count,
        "colorGain": [
          Double(round(gain.x * 1000) / 1000),
          Double(round(gain.y * 1000) / 1000),
          Double(round(gain.z * 1000) / 1000)
        ]
      ])

      vertOffset += pc.vertexCount
      indexOffset += pc.indices.count
    }

    var manifest: [String: Any] = [
      "version": 2,
      "meshUri": meshURL.absoluteString,
      "triangleCount": totalIndices / 3,
      "vertexCount": totalVerts,
      "tsdfFrameCount": tsdfFrameCount,
      "depthOnlyFrameCount": depthOnlyFrameCount,
      "wallBaseColors": wallBaseHex,
      "keyframes": kfManifests
    ]
    if let rawInfo = writeRawScanBundle(
      to: scanDir,
      polygon: polygon,
      floorY: floorY,
      ceilingHeight: ceilingHeight,
      minX: minX,
      minZ: minZ
    ) {
      manifest["rawCaptureUri"] = rawInfo.url.absoluteString
      manifest["rawCaptureBytes"] = rawInfo.bytes
      manifest["rawKeyframeCount"] = keyframes.count
    }
    return manifest
  }

  /// Cleaned legacy per-keyframe fallback when TSDF has too few triangles (e.g. very brief scan).
  private func buildLegacyPerKeyframeMesh(
    alignedInputs: [AlignedKeyframeInput],
    walls: [WallSegment2D],
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double,
    minX: Float,
    minZ: Float
  ) -> [String: Any]? {
    let maxWallY = floorY + Float(ceilingHeight) + 0.15

    var wallRSamples = [[Float]](repeating: [], count: walls.count)
    var wallGSamples = [[Float]](repeating: [], count: walls.count)
    var wallBSamples = [[Float]](repeating: [], count: walls.count)

    for input in alignedInputs {
      let kf = input.kf
      let sPoints = input.points
      let sDepths = input.depths
      for i in 0..<sDepths.count where input.validMask[i] {
        let z = sDepths[i]
        guard z >= 0.42 && z <= 5.2 else { continue }
        let p = sPoints[i]
        let n = kf.worldNormals[i]
        guard p.y >= floorY + 0.35 && p.y <= floorY + Float(ceilingHeight) - 0.08 else { continue }
        guard abs(n.y) < 0.48 else { continue }
        let n2 = SIMD2<Float>(n.x, n.z)
        let p2 = SIMD2<Float>(p.x, p.z)

        var bestWall = -1
        var bestAbsDist: Float = 0.16
        for wIdx in 0..<walls.count {
          let wall = walls[wIdx]
          guard simd_dot(n2, wall.inwardNormal) > 0.35 else { continue }
          let rel = p2 - wall.a
          let proj = simd_dot(rel, wall.dir)
          guard proj >= -0.10 && proj <= wall.len + 0.10 else { continue }
          let dist = abs(simd_dot(rel, wall.inwardNormal))
          if dist <= bestAbsDist {
            bestAbsDist = dist
            bestWall = wIdx
          }
        }
        if bestWall >= 0 {
          let c = kf.rgbGrid[i]
          wallRSamples[bestWall].append(c.x)
          wallGSamples[bestWall].append(c.y)
          wallBSamples[bestWall].append(c.z)
        }
      }
    }

    var wallBaseRGB = [SIMD3<Float>](repeating: SIMD3<Float>(0.886, 0.867, 0.835), count: walls.count)
    var wallBaseLuma = [Float](repeating: 0.85, count: walls.count)
    var wallBaseHex = [String](repeating: "#e2ddd5", count: walls.count)

    for w in 0..<walls.count {
      if wallRSamples[w].count >= 12 {
        wallRSamples[w].sort()
        wallGSamples[w].sort()
        wallBSamples[w].sort()
        let mid = wallRSamples[w].count / 2
        let rgb = SIMD3<Float>(
          wallRSamples[w][mid],
          wallGSamples[w][mid],
          wallBSamples[w][mid]
        )
        wallBaseRGB[w] = rgb
        wallBaseLuma[w] = max(0.18, min(0.95, Self.luma(rgb)))
        let ri = Int(round(max(0.12, min(0.96, rgb.x)) * 255.0))
        let gi = Int(round(max(0.12, min(0.96, rgb.y)) * 255.0))
        let bi = Int(round(max(0.12, min(0.96, rgb.z)) * 255.0))
        wallBaseHex[w] = String(format: "#%02x%02x%02x", ri, gi, bi)
      }
    }

    struct StagedKeyframe {
      let kIdx: Int
      let kf: CapturedDepthKeyframe
      var snappedPos: [SIMD3<Float>]
      let smoothedMask: [Float]
      let vertWallIdx: [Int]
      let vertLuma: [Float]
      let scores: [Float]
      let patchKeys: [WallPatchKey?]
      let floorKeys: [FloorPatchKey?]
      let candidateIndices: [Int]
    }

    let overlapVoxel: Float = 0.08
    let wallPatchCell: Float = 0.12
    let floorPatchCell: Float = 0.14
    var stagedKeyframes: [StagedKeyframe] = []
    stagedKeyframes.reserveCapacity(alignedInputs.count)

    for (kIdx, input) in alignedInputs.enumerated() {
      let kf = input.kf
      let cols = kf.gridCols
      let rows = kf.gridRows
      let sDepths = input.depths
      let sPoints = input.points
      let valid = input.validMask
      let count = cols * rows
      guard count > 0, sDepths.count == count, sPoints.count == count else { continue }

      var snappedPos = sPoints
      var rawMask = [Float](repeating: 0, count: count)
      var vertWallIdx = [Int](repeating: -1, count: count)
      var vertLuma = [Float](repeating: 0.85, count: count)
      var scores = [Float](repeating: 0, count: count)
      var patchKeys = [WallPatchKey?](repeating: nil, count: count)
      var floorKeys = [FloorPatchKey?](repeating: nil, count: count)
      let calFactor = 1.0 + kf.medianRelError * 4.0

      for i in 0..<count where valid[i] {
        let z = sDepths[i]
        guard z >= 0.42 && z <= 5.2 else { continue }
        var p = snappedPos[i]
        let n = kf.worldNormals[i]

        let dirVec = kf.cameraPos - p
        let dLen = simd_length(dirVec)
        let toCam = dLen > 1e-4 ? (dirVec / dLen) : SIMD3<Float>(0, 0, 1)
        scores[i] = (max(0.05, simd_dot(n, toCam)) / max(0.5, z)) / calFactor

        if p.y >= floorY + 0.01 && p.y <= maxWallY && abs(n.y) < 0.48 {
          let p2 = SIMD2<Float>(p.x, p.z)
          let n2 = SIMD2<Float>(n.x, n.z)
          var bestWall = -1
          var bestSignedDist: Float = 0
          var bestAbsDist: Float = 0.16
          var bestProj: Float = 0

          for wIdx in 0..<walls.count {
            let wall = walls[wIdx]
            guard simd_dot(n2, wall.inwardNormal) > 0.40 else { continue }
            let rel = p2 - wall.a
            let proj = simd_dot(rel, wall.dir)
            guard proj >= -0.10 && proj <= wall.len + 0.10 else { continue }
            let signedD = simd_dot(rel, wall.inwardNormal)
            let absD = abs(signedD)
            if absD <= bestAbsDist {
              bestAbsDist = absD
              bestSignedDist = signedD
              bestProj = proj
              bestWall = wIdx
            }
          }

          if bestWall >= 0 {
            let wall = walls[bestWall]
            vertWallIdx[i] = bestWall
            vertLuma[i] = wallBaseLuma[bestWall]

            let planeFactor = Self.smoothFalloff(bestAbsDist, fullBelow: 0.07, zeroAbove: 0.16)
            let rgb = kf.rgbGrid[i]
            let baseRGB = wallBaseRGB[bestWall]
            let rgbSum = max(0.05, rgb.x + rgb.y + rgb.z)
            let baseSum = max(0.05, baseRGB.x + baseRGB.y + baseRGB.z)
            let chromaDist = simd_length((rgb / rgbSum) - (baseRGB / baseSum))
            let chromaFactor = Self.smoothFalloff(chromaDist, fullBelow: 0.055, zeroAbove: 0.14)
            let lumaFactor = Self.smoothFalloff(abs(Self.luma(rgb) - wallBaseLuma[bestWall]), fullBelow: 0.16, zeroAbove: 0.42)
            let maskVal = planeFactor * chromaFactor * lumaFactor
            rawMask[i] = maskVal

            if maskVal > 0.45 {
              p.x -= wall.inwardNormal.x * bestSignedDist * 0.50
              p.z -= wall.inwardNormal.y * bestSignedDist * 0.50
              snappedPos[i] = p
            }

            if abs(n.y) < 0.45 && bestAbsDist <= 0.15 && simd_dot(n2, wall.inwardNormal) > 0.45 {
              patchKeys[i] = WallPatchKey(
                wallIdx: Int32(bestWall),
                uCell: Int32(floor(bestProj / wallPatchCell)),
                yCell: Int32(floor((p.y - floorY) / wallPatchCell))
              )
            }
            continue
          }
        }

        if p.y <= floorY + 0.14 && n.y > 0.72 {
          vertWallIdx[i] = -2
          let floorMask = Self.smoothFalloff(abs(p.y - floorY), fullBelow: 0.06, zeroAbove: 0.14)
          rawMask[i] = floorMask
          if floorMask > 0.45 {
            p.y = p.y * 0.45 + floorY * 0.55
            snappedPos[i] = p
          }
          floorKeys[i] = FloorPatchKey(
            xCell: Int32(floor(p.x / floorPatchCell)),
            zCell: Int32(floor(p.z / floorPatchCell))
          )
        }
      }

      var smoothedMask = rawMask
      for _ in 0..<2 {
        var nextMask = smoothedMask
        for r in 0..<rows {
          for c in 0..<cols {
            let idx = r * cols + c
            let wIdx = vertWallIdx[idx]
            let z = sDepths[idx]
            guard (wIdx >= 0 || wIdx == -2), z >= 0.42 else { continue }
            var acc: Float = smoothedMask[idx] * 2.0
            var wSum: Float = 2.0
            for dr in -1...1 {
              let nr = r + dr
              guard nr >= 0 && nr < rows else { continue }
              for dc in -1...1 {
                if dr == 0 && dc == 0 { continue }
                let nc = c + dc
                guard nc >= 0 && nc < cols else { continue }
                let nIdx = nr * cols + nc
                let nz = sDepths[nIdx]
                if nz >= 0.42 && vertWallIdx[nIdx] == wIdx && abs(z - nz) < 0.14 {
                  acc += smoothedMask[nIdx]
                  wSum += 1.0
                }
              }
            }
            nextMask[idx] = acc / wSum
          }
        }
        smoothedMask = nextMask
      }

      var candidateIndices: [Int] = []
      candidateIndices.reserveCapacity((rows - 1) * (cols - 1) * 6)

      func tryEmitCandidate(_ i0: Int, _ i1: Int, _ i2: Int) {
        guard valid[i0], valid[i1], valid[i2] else { return }
        let z0 = sDepths[i0], z1 = sDepths[i1], z2 = sDepths[i2]
        guard z0 >= 0.42 && z0 <= 5.2 && z1 >= 0.42 && z1 <= 5.2 && z2 >= 0.42 && z2 <= 5.2 else {
          return
        }
        let avgZ = (z0 + z1 + z2) / 3.0
        let minZVal = min(z0, min(z1, z2))
        let maxZVal = max(z0, max(z1, z2))
        guard (maxZVal - minZVal) <= avgZ * 0.08 else { return }

        let p0 = snappedPos[i0], p1 = snappedPos[i1], p2 = snappedPos[i2]
        let maxEdge = max(0.14, avgZ * 0.09)
        guard simd_distance(p0, p1) <= maxEdge,
              simd_distance(p1, p2) <= maxEdge,
              simd_distance(p2, p0) <= maxEdge else {
          return
        }

        let triNormalRaw = simd_cross(p1 - p0, p2 - p0)
        let triArea2 = simd_length(triNormalRaw)
        guard triArea2 > 1e-6 else { return }
        let triNormal = triNormalRaw / triArea2
        let triCenter = (p0 + p1 + p2) * (1.0 / 3.0)
        let toCamRaw = kf.cameraPos - triCenter
        let toCamLen = simd_length(toCamRaw)
        guard toCamLen > 1e-4 else { return }
        let cosView = abs(simd_dot(triNormal, toCamRaw / toCamLen))
        guard cosView >= 0.15 else { return }

        guard Self.pointInsideOrNearPolygon(
          SIMD2<Float>(triCenter.x, triCenter.z),
          polygon: polygon,
          margin: 1.2
        ) else {
          return
        }

        candidateIndices.append(i0)
        candidateIndices.append(i1)
        candidateIndices.append(i2)
      }

      for r in 0..<(rows - 1) {
        for c in 0..<(cols - 1) {
          let tl = r * cols + c
          let tr = tl + 1
          let bl = (r + 1) * cols + c
          let br = bl + 1
          tryEmitCandidate(tl, bl, tr)
          tryEmitCandidate(tr, bl, br)
        }
      }

      candidateIndices = Self.removeSmallIslands(rawIndices: candidateIndices, vertexCount: count, minTriangles: 24)
      guard !candidateIndices.isEmpty else { continue }

      stagedKeyframes.append(StagedKeyframe(
        kIdx: kIdx,
        kf: kf,
        snappedPos: snappedPos,
        smoothedMask: smoothedMask,
        vertWallIdx: vertWallIdx,
        vertLuma: vertLuma,
        scores: scores,
        patchKeys: patchKeys,
        floorKeys: floorKeys,
        candidateIndices: candidateIndices
      ))
    }

    guard !stagedKeyframes.isEmpty else { return nil }

    var voxelBest: [OverlapVoxelKey: (kfIdx: Int, score: Float)] = [:]
    var wallPatchBest: [WallPatchKey: (kfIdx: Int, score: Float)] = [:]
    var wallPatchParticipants: [WallPatchKey: Set<Int>] = [:]
    var floorPatchBest: [FloorPatchKey: (kfIdx: Int, score: Float)] = [:]
    var floorPatchParticipants: [FloorPatchKey: Set<Int>] = [:]

    for staged in stagedKeyframes {
      let sPoints = alignedInputs[staged.kIdx].points
      let triCount = staged.candidateIndices.count / 3
      for t in 0..<triCount {
        let base = t * 3
        let i0 = staged.candidateIndices[base]
        let i1 = staged.candidateIndices[base + 1]
        let i2 = staged.candidateIndices[base + 2]

        var wallCount = 0
        var floorCount = 0
        for vi in [i0, i1, i2] {
          let origP = sPoints[vi]
          let score = staged.scores[vi]
          let vKey = OverlapVoxelKey(
            vx: Int32(floor(origP.x / overlapVoxel)),
            vy: Int32(floor(origP.y / overlapVoxel)),
            vz: Int32(floor(origP.z / overlapVoxel))
          )
          if let cur = voxelBest[vKey] {
            if score > cur.score {
              voxelBest[vKey] = (staged.kIdx, score)
            }
          } else {
            voxelBest[vKey] = (staged.kIdx, score)
          }

          if staged.patchKeys[vi] != nil { wallCount += 1 }
          if staged.floorKeys[vi] != nil { floorCount += 1 }
        }

        if wallCount >= 2 {
          for vi in [i0, i1, i2] {
            if let wKey = staged.patchKeys[vi] {
              let score = staged.scores[vi]
              wallPatchParticipants[wKey, default: []].insert(staged.kIdx)
              if let cur = wallPatchBest[wKey] {
                if score > cur.score {
                  wallPatchBest[wKey] = (staged.kIdx, score)
                }
              } else {
                wallPatchBest[wKey] = (staged.kIdx, score)
              }
            }
          }
        } else if floorCount >= 2 {
          for vi in [i0, i1, i2] {
            if let fKey = staged.floorKeys[vi] {
              let score = staged.scores[vi]
              floorPatchParticipants[fKey, default: []].insert(staged.kIdx)
              if let cur = floorPatchBest[fKey] {
                if score > cur.score {
                  floorPatchBest[fKey] = (staged.kIdx, score)
                }
              } else {
                floorPatchBest[fKey] = (staged.kIdx, score)
              }
            }
          }
        }
      }
    }

    var smoothedWallPatchWinner: [WallPatchKey: Int] = [:]
    for (centerKey, centerVal) in wallPatchBest {
      guard let participants = wallPatchParticipants[centerKey], !participants.isEmpty else { continue }
      var votes: [Int: Int] = [centerVal.kfIdx: 2]
      for du in Int32(-1)...Int32(1) {
        for dy in Int32(-1)...Int32(1) {
          if du == 0 && dy == 0 { continue }
          let nbKey = WallPatchKey(
            wallIdx: centerKey.wallIdx,
            uCell: centerKey.uCell + du,
            yCell: centerKey.yCell + dy
          )
          if let nb = wallPatchBest[nbKey], participants.contains(nb.kfIdx) {
            votes[nb.kfIdx, default: 0] += 1
          }
        }
      }
      var bestKf = centerVal.kfIdx
      var bestVotes = -1
      for (kfIdx, v) in votes {
        if v > bestVotes || (v == bestVotes && kfIdx == centerVal.kfIdx) {
          bestVotes = v
          bestKf = kfIdx
        }
      }
      smoothedWallPatchWinner[centerKey] = bestKf
    }

    var smoothedFloorPatchWinner: [FloorPatchKey: Int] = [:]
    for (centerKey, centerVal) in floorPatchBest {
      guard let participants = floorPatchParticipants[centerKey], !participants.isEmpty else { continue }
      var votes: [Int: Int] = [centerVal.kfIdx: 2]
      for dx in Int32(-1)...Int32(1) {
        for dz in Int32(-1)...Int32(1) {
          if dx == 0 && dz == 0 { continue }
          let nbKey = FloorPatchKey(
            xCell: centerKey.xCell + dx,
            zCell: centerKey.zCell + dz
          )
          if let nb = floorPatchBest[nbKey], participants.contains(nb.kfIdx) {
            votes[nb.kfIdx, default: 0] += 1
          }
        }
      }
      var bestKf = centerVal.kfIdx
      var bestVotes = -1
      for (kfIdx, v) in votes {
        if v > bestVotes || (v == bestVotes && kfIdx == centerVal.kfIdx) {
          bestVotes = v
          bestKf = kfIdx
        }
      }
      smoothedFloorPatchWinner[centerKey] = bestKf
    }

    struct PackedKeyframeMesh {
      let kfIndex: Int
      let kf: CapturedDepthKeyframe
      let floats: [Float]
      let indices: [UInt16]
      let vertexCount: Int
    }

    var packedMeshes: [PackedKeyframeMesh] = []
    packedMeshes.reserveCapacity(stagedKeyframes.count)

    for var staged in stagedKeyframes {
      let count = staged.kf.gridCols * staged.kf.gridRows
      let sPoints = alignedInputs[staged.kIdx].points
      let triCount = staged.candidateIndices.count / 3
      var rawIndices: [Int] = []
      rawIndices.reserveCapacity(staged.candidateIndices.count)

      for t in 0..<triCount {
        let base = t * 3
        let i0 = staged.candidateIndices[base]
        let i1 = staged.candidateIndices[base + 1]
        let i2 = staged.candidateIndices[base + 2]

        var wallPatchCount = 0
        var wallPatchWinner = false
        var floorPatchCount = 0
        var floorPatchWinner = false

        for vi in [i0, i1, i2] {
          if let wKey = staged.patchKeys[vi] {
            wallPatchCount += 1
            let winner = smoothedWallPatchWinner[wKey] ?? wallPatchBest[wKey]?.kfIdx
            if winner == staged.kIdx {
              wallPatchWinner = true
            }
          }
          if let fKey = staged.floorKeys[vi] {
            floorPatchCount += 1
            let winner = smoothedFloorPatchWinner[fKey] ?? floorPatchBest[fKey]?.kfIdx
            if winner == staged.kIdx {
              floorPatchWinner = true
            }
          }
        }

        if wallPatchCount >= 2 {
          guard wallPatchWinner else { continue }
        } else if floorPatchCount >= 2 {
          guard floorPatchWinner else { continue }
        } else {
          var passesOverlap = false
          for vi in [i0, i1, i2] {
            let origP = sPoints[vi]
            let key = OverlapVoxelKey(
              vx: Int32(floor(origP.x / overlapVoxel)),
              vy: Int32(floor(origP.y / overlapVoxel)),
              vz: Int32(floor(origP.z / overlapVoxel))
            )
            let bestS = voxelBest[key]?.score ?? staged.scores[vi]
            if staged.scores[vi] >= bestS * 0.78 {
              passesOverlap = true
              break
            }
          }
          guard passesOverlap else { continue }
        }

        rawIndices.append(i0)
        rawIndices.append(i1)
        rawIndices.append(i2)
      }

      guard !rawIndices.isEmpty else { continue }
      staged.snappedPos = Self.smoothMeshVertices(positions: staged.snappedPos, rawIndices: rawIndices, alpha: 0.25)

      var remap = [Int](repeating: -1, count: count)
      var packedFloats: [Float] = []
      var packedIdx: [UInt16] = []
      packedIdx.reserveCapacity(rawIndices.count)

      var nextVert = 0
      for origIdx in rawIndices {
        var mapped = remap[origIdx]
        if mapped < 0 {
          if nextVert >= 65535 { continue }
          mapped = nextVert
          remap[origIdx] = mapped
          nextVert += 1

          let p = staged.snappedPos[origIdx]
          let uv = staged.kf.uvGrid[origIdx]
          packedFloats.append(p.x - minX)
          packedFloats.append(max(-0.05, p.y - floorY))
          packedFloats.append(p.z - minZ)
          packedFloats.append(uv.x)
          packedFloats.append(uv.y)
          packedFloats.append(staged.smoothedMask[origIdx])
          packedFloats.append(Float(staged.vertWallIdx[origIdx]))
          packedFloats.append(staged.vertLuma[origIdx])
        }
        packedIdx.append(UInt16(mapped))
      }

      let triAligned = (packedIdx.count / 3) * 3
      if triAligned >= 3 && nextVert >= 3 {
        if triAligned < packedIdx.count {
          packedIdx.removeLast(packedIdx.count - triAligned)
        }
        packedMeshes.append(PackedKeyframeMesh(
          kfIndex: staged.kIdx,
          kf: staged.kf,
          floats: packedFloats,
          indices: packedIdx,
          vertexCount: nextVert
        ))
      }
    }

    guard !packedMeshes.isEmpty else { return nil }

    guard let docsURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
      return nil
    }
    let scanDir = docsURL
      .appendingPathComponent("scanspace-meshes", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)

    do {
      try FileManager.default.createDirectory(at: scanDir, withIntermediateDirectories: true)
    } catch {
      return nil
    }

    let totalVerts = packedMeshes.reduce(0) { $0 + $1.vertexCount }
    let totalIndices = packedMeshes.reduce(0) { $0 + $1.indices.count }

    var kfManifests: [[String: Any]] = []
    kfManifests.reserveCapacity(packedMeshes.count)

    var vertOffset = 0
    var indexOffset = 0
    var binData = Data(capacity: 16 + totalVerts * 8 * 4 + totalIndices * 2)

    func appendUInt32LE(_ val: UInt32) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { binData.append(contentsOf: $0) }
    }

    appendUInt32LE(0x53434D31) // "SCM1"
    appendUInt32LE(1)
    appendUInt32LE(UInt32(totalVerts))
    appendUInt32LE(UInt32(totalIndices))

    for pm in packedMeshes {
      for f in pm.floats {
        appendUInt32LE(f.bitPattern)
      }
    }

    for pm in packedMeshes {
      for idxVal in pm.indices {
        var le = idxVal.littleEndian
        withUnsafeBytes(of: &le) { binData.append(contentsOf: $0) }
      }
    }

    let meshURL = scanDir.appendingPathComponent("mesh.bin")
    do {
      try binData.write(to: meshURL, options: .atomic)
    } catch {
      return nil
    }

    for (outIdx, pm) in packedMeshes.enumerated() {
      let texURL = scanDir.appendingPathComponent("kf_\(outIdx).jpg")
      do {
        try pm.kf.jpegData.write(to: texURL, options: .atomic)
      } catch {
        return nil
      }

      kfManifests.append([
        "id": "kf-\(outIdx)",
        "textureUri": texURL.absoluteString,
        "width": pm.kf.texWidth,
        "height": pm.kf.texHeight,
        "vertexOffset": vertOffset,
        "vertexCount": pm.vertexCount,
        "indexOffset": indexOffset,
        "indexCount": pm.indices.count
      ])

      vertOffset += pm.vertexCount
      indexOffset += pm.indices.count
    }

    var manifest: [String: Any] = [
      "version": 1,
      "meshUri": meshURL.absoluteString,
      "triangleCount": totalIndices / 3,
      "vertexCount": totalVerts,
      "wallBaseColors": wallBaseHex,
      "keyframes": kfManifests
    ]
    if let rawInfo = writeRawScanBundle(
      to: scanDir,
      polygon: polygon,
      floorY: floorY,
      ceilingHeight: ceilingHeight,
      minX: minX,
      minZ: minZ
    ) {
      manifest["rawCaptureUri"] = rawInfo.url.absoluteString
      manifest["rawCaptureBytes"] = rawInfo.bytes
      manifest["rawKeyframeCount"] = keyframes.count
    }
    return manifest
  }
}
