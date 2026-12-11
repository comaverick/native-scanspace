import Foundation
import simd

enum SurfaceKind: UInt8 {
  case floor = 0
  case wall = 1
  case ceiling = 2
  case surface = 3
}

struct PlaneAnchorSnapshot {
  let id: UUID
  let isVertical: Bool
  let transform: simd_float4x4
  let center: SIMD3<Float>
  let normalWorld: SIMD3<Float>
  let width: Float
  let height: Float
  let worldBoundaryXZ: [SIMD2<Float>]
  let minY: Float
  let maxY: Float
  let triangleCount: Int
}

struct DepthPointSample {
  let position: SIMD3<Float>
  let normal: SIMD3<Float>
  let color: SIMD3<Float>
  let kind: SurfaceKind
  let confidence: Float
}

struct CalibratedDepthBatch {
  let samples: [DepthPointSample]
  let calibrationError: Float
  let inlierCount: Int
  let keyframe: CapturedDepthKeyframe?
  let depthOnlyFrame: CapturedDepthKeyframe?
  let previewGrid: LiveDepthPreviewGrid?
  let kfRejectedReason: String?
  let depthOnlyRejectedReason: String?

  init(
    samples: [DepthPointSample],
    calibrationError: Float,
    inlierCount: Int,
    keyframe: CapturedDepthKeyframe? = nil,
    depthOnlyFrame: CapturedDepthKeyframe? = nil,
    previewGrid: LiveDepthPreviewGrid? = nil,
    kfRejectedReason: String? = nil,
    depthOnlyRejectedReason: String? = nil
  ) {
    self.samples = samples
    self.calibrationError = calibrationError
    self.inlierCount = inlierCount
    self.keyframe = keyframe
    self.depthOnlyFrame = depthOnlyFrame
    self.previewGrid = previewGrid
    self.kfRejectedReason = kfRejectedReason
    self.depthOnlyRejectedReason = depthOnlyRejectedReason
  }
}

struct LiveDepthPreviewGrid {
  let cols: Int
  let rows: Int
  let worldPoints: [SIMD3<Float>]
  let worldNormals: [SIMD3<Float>]
  let depths: [Float]
  let cameraPos: SIMD3<Float>
}

struct LivePreviewPatch {
  let id: Int
  /// Seen but not finished: these hide the strong blue and leave the light blue.
  let seenVerts: [SIMD3<Float>]
  let seenTriIndices: [Int32]
  /// Finished: these hide all blue.
  let maskVerts: [SIMD3<Float>]
  let triIndices: [Int32]
  let wireVerts: [SIMD3<Float>]
  let lineIndices: [Int32]

  var triangleCount: Int {
    triIndices.count / 3
  }
}

/// Why preview-grid cells did or did not turn from blue to scanned. Counts only; drained after each depth batch.
struct LiveCoverageCounters {
  var cells = 0
  var revealed = 0
  var alreadyCovered = 0
  /// Skipped although a small part (under 35%) of the quad was still blue.
  var partlyCovered = 0
  /// Still blue and clearable, but no photo or depth frame was saved for this batch.
  var notCaptured = 0
  var depthRange = 0
  var depthJump = 0
  var longEdge = 0
  var grazing = 0
  var triangleCap = 0
  /// Light blue: saved at least once, but a photo or a second angle is still missing.
  var needsPhoto = 0
  var needsAngle = 0
  /// Depth samples in the frame, and how many are too close or too far for a sharp, accurate scan.
  var depthSamples = 0
  var nearSamples = 0
  var farSamples = 0
}

struct PreviewSurfel {
  let position: SIMD3<Float>
  let normal: SIMD3<Float>
  let color: SIMD3<Float>
  let kind: UInt8
}

struct ReconstructedRoomSnapshot {
  var polygon: [SIMD2<Float>]
  let wallsInferred: [Bool]
  var areaSqm: Double
  let roomWidth: Double
  let roomLength: Double
  let floorY: Float
  let floorLocked: Bool
  var ceilingHeight: Double
  let scannedWallCount: Int
  let inferredWallCount: Int
  let coverage: Int
  let depthFrames: Int
  let keyframeCount: Int
  let pointCount: Int
  let confidence: Double
  let liveTriangleCount: Int
  let sampledWallColor: String
  let sampledFloorColor: String
  var placedSurfaces: [[String: Any]]
  let cameraPosXZ: SIMD2<Float>
  let cameraDirXZ: SIMD2<Float>
}

private struct VoxelKey: Hashable {
  let x: Int32
  let y: Int32
  let z: Int32
}

private struct VoxelCell {
  var sumPos: SIMD3<Float>
  var sumNormal: SIMD3<Float>
  var sumColor: SIMD3<Float>
  var weight: Float
  var maxY: Float

  var position: SIMD3<Float> {
    sumPos / max(weight, 1e-4)
  }

  var normal: SIMD3<Float> {
    let len = simd_length(sumNormal)
    return len > 1e-4 ? (sumNormal / len) : SIMD3<Float>(0, 1, 0)
  }

  var color: SIMD3<Float> {
    sumColor / max(weight, 1e-4)
  }
}

private struct Wall2DObservation {
  let pos: SIMD2<Float>
  let normal: SIMD2<Float>?
  let weight: Float
  let maxY: Float
}

private struct DetectedWallLine {
  var normal: SIMD2<Float>       // points inward toward room interior
  var offset: Float              // dot(normal, p) == offset
  var support: Float
  var span: Float
  var minT: Float
  var maxT: Float
  var maxY: Float
  var hasVerticalPlane: Bool
}

final class RoomReconstructor {
  static let maxLiveTriangles = 120000
  private static let maxSeenTriangles = 80000

  // Live coverage is tracked on the surface in 2.5 cm cells, 7.5 cm deep along the surface's main axis.
  private static let coverageCellM: Float = 0.025
  private static let coverageDepthM: Float = 0.075
  /// A quad is drawn when at least this share of it is still blue.
  private static let coverageMinNewShare: Float = 0.35
  /// 2x2 preview quads up to this size are drawn as one, so close-up frames stay cheap.
  private static let coverageMergeEdgeM: Float = 0.15
  private static let coverageMergeEdgeNearCapM: Float = 0.45
  /// Two views count as different angles on a spot when the camera moved this far, or turned this much around it.
  private static let secondViewDistanceM: Float = 0.25
  private static let secondViewAngleCos: Float = cos(Float(12.0 * .pi / 180.0))

  private let voxelSize: Float = 0.10
  private var planes: [UUID: PlaneAnchorSnapshot] = [:]

  private var depthFloorVoxels: [VoxelKey: VoxelCell] = [:]
  private var depthWallVoxels: [VoxelKey: VoxelCell] = [:]
  private var depthCeilingVoxels: [VoxelKey: VoxelCell] = [:]
  private var depthSurfaceVoxels: [VoxelKey: VoxelCell] = [:]
  private var slamVoxels: [VoxelKey: VoxelCell] = [:]

  private struct CellViews {
    /// Index into `coverageViewpoints`
    let firstView: Int32
    var hasSecondAngle = false
    var hasPhoto = false
  }

  private var cellViews: [UInt64: CellViews] = [:]
  private var coverageViewpoints: [SIMD3<Float>] = []
  /// Cells under a drawn "seen" square and under a drawn "finished" square.
  private var liveSeenCells: Set<UInt64> = []
  private var liveCoveredCells: Set<UInt64> = []
  private var liveOutline: [SIMD2<Float>] = []
  private var liveFloorY: Float?
  private var pendingLivePatches: [LivePreviewPatch] = []
  private var totalLiveTriangles: Int = 0
  private var totalSeenTriangles: Int = 0
  private var liveCoverageCounters = LiveCoverageCounters()
  private var nextLivePatchId: Int = 1
  private var liveResetToken: Int = 0

  private var cameraPathXZ: [SIMD2<Float>] = []
  private var latestCameraY: Float = 0.0
  private var minCameraY: Float = 0.0
  private var hasCameraPose = false
  private var depthFrameCount: Int = 0
  private let scanMeshBuilder = ScanMeshBuilder()

  func reset() {
    planes.removeAll()
    depthFloorVoxels.removeAll()
    depthWallVoxels.removeAll()
    depthCeilingVoxels.removeAll()
    depthSurfaceVoxels.removeAll()
    slamVoxels.removeAll()
    cellViews.removeAll()
    coverageViewpoints.removeAll()
    liveSeenCells.removeAll()
    liveCoveredCells.removeAll()
    liveOutline.removeAll()
    liveFloorY = nil
    pendingLivePatches.removeAll()
    totalLiveTriangles = 0
    totalSeenTriangles = 0
    liveCoverageCounters = LiveCoverageCounters()
    nextLivePatchId = 1
    liveResetToken += 1
    cameraPathXZ.removeAll()
    latestCameraY = 0.0
    minCameraY = 0.0
    hasCameraPose = false
    depthFrameCount = 0
    scanMeshBuilder.reset()
  }

  func ingestPlane(_ snapshot: PlaneAnchorSnapshot) {
    planes[snapshot.id] = snapshot
  }

  func removePlane(id: UUID) {
    planes.removeValue(forKey: id)
  }

  func getPlaneSnapshots() -> [PlaneAnchorSnapshot] {
    return Array(planes.values)
  }

  func ingestCameraAndFeatures(transform: simd_float4x4, featurePoints: [SIMD3<Float>]) {
    let camPos = SIMD3<Float>(transform.columns.3.x, transform.columns.3.y, transform.columns.3.z)
    latestCameraY = camPos.y
    if !hasCameraPose {
      minCameraY = camPos.y
      hasCameraPose = true
    } else {
      minCameraY = min(minCameraY, camPos.y)
    }

    let camXZ = SIMD2<Float>(camPos.x, camPos.z)
    if let last = cameraPathXZ.last {
      if simd_distance(last, camXZ) >= 0.12 && cameraPathXZ.count < 500 {
        cameraPathXZ.append(camXZ)
      }
    } else {
      cameraPathXZ.append(camXZ)
    }

    for pt in featurePoints {
      let dist = simd_distance(pt, camPos)
      guard dist >= 0.35 && dist <= 5.5 else { continue }
      let key = voxelKey(for: pt)
      accumulateVoxel(
        in: &slamVoxels,
        key: key,
        pos: pt,
        normal: SIMD3<Float>(0, 1, 0),
        color: SIMD3<Float>(0.82, 0.80, 0.77),
        weight: 0.65,
        cap: 12000
      )
    }
  }

  @discardableResult
  func ingestDepthBatch(_ batch: CalibratedDepthBatch) -> (kfOutcome: String?, depthOnlyOutcome: String?) {
    depthFrameCount += 1
    var kfOutcome: String? = batch.kfRejectedReason
    var depthOnlyOutcome: String? = batch.depthOnlyRejectedReason
    if let kf = batch.keyframe {
      kfOutcome = scanMeshBuilder.addKeyframe(kf)
    }
    if let df = batch.depthOnlyFrame {
      depthOnlyOutcome = scanMeshBuilder.addDepthFrame(df)
    }
    if let grid = batch.previewGrid {
      let isCaptured = batch.keyframe != nil || batch.depthOnlyFrame != nil
      let before = liveCoverageCounters
      appendLivePreviewGrid(grid, reveal: isCaptured, isPhoto: batch.keyframe != nil)
      let cells = liveCoverageCounters.cells - before.cells
      let waiting = liveCoverageCounters.needsPhoto - before.needsPhoto
        + liveCoverageCounters.notCaptured - before.notCaptured
      scanMeshBuilder.notePhotoNeed(
        share: cells > 0 ? Float(waiting) / Float(cells) : 0,
        at: grid.cameraPos,
        isPhoto: batch.keyframe != nil
      )
    }
    for s in batch.samples {
      let key = voxelKey(for: s.position)
      switch s.kind {
      case .floor:
        accumulateVoxel(in: &depthFloorVoxels, key: key, pos: s.position, normal: s.normal, color: s.color, weight: s.confidence, cap: 16000)
      case .wall:
        accumulateVoxel(in: &depthWallVoxels, key: key, pos: s.position, normal: s.normal, color: s.color, weight: s.confidence, cap: 24000)
      case .ceiling:
        accumulateVoxel(in: &depthCeilingVoxels, key: key, pos: s.position, normal: s.normal, color: s.color, weight: s.confidence, cap: 8000)
      case .surface:
        accumulateVoxel(in: &depthSurfaceVoxels, key: key, pos: s.position, normal: s.normal, color: s.color, weight: s.confidence, cap: 10000)
      }
    }
    return (kfOutcome, depthOnlyOutcome)
  }

  func drainPendingLivePatches() -> (resetToken: Int, patches: [LivePreviewPatch]) {
    let drained = pendingLivePatches
    pendingLivePatches.removeAll(keepingCapacity: true)
    return (liveResetToken, drained)
  }

  var liveTriangleCount: Int { totalLiveTriangles + totalSeenTriangles }

  var liveCoveredCellCount: Int { liveCoveredCells.count }

  func drainLiveCoverageCounters() -> LiveCoverageCounters {
    let drained = liveCoverageCounters
    liveCoverageCounters = LiveCoverageCounters()
    return drained
  }

  private struct CoverageCell {
    let key: UInt64
    /// The cells just in front and behind. Depth noise moves a surface by a few cm between frames.
    let nearerKey: UInt64
    let fartherKey: UInt64
  }

  private static func contains(_ cell: CoverageCell, in drawn: Set<UInt64>) -> Bool {
    return drawn.contains(cell.key) || drawn.contains(cell.nearerKey) || drawn.contains(cell.fartherKey)
  }

  /// The key this spot was first stored under, if it was seen before.
  private func viewKey(for cell: CoverageCell) -> UInt64? {
    if cellViews[cell.key] != nil { return cell.key }
    if cellViews[cell.nearerKey] != nil { return cell.nearerKey }
    if cellViews[cell.fartherKey] != nil { return cell.fartherKey }
    return nil
  }

  private func recordView(_ view: Int32, isPhoto: Bool, of cell: CoverageCell, at center: SIMD3<Float>) {
    guard let key = viewKey(for: cell), var seen = cellViews[key] else {
      cellViews[cell.key] = CellViews(firstView: view, hasSecondAngle: false, hasPhoto: isPhoto)
      return
    }
    if isPhoto { seen.hasPhoto = true }
    if !seen.hasSecondAngle && seen.firstView != view {
      let first = coverageViewpoints[Int(seen.firstView)]
      let now = coverageViewpoints[Int(view)]
      if simd_distance(first, now) >= Self.secondViewDistanceM {
        seen.hasSecondAngle = true
      } else {
        let a = first - center
        let b = now - center
        let lengths = simd_length(a) * simd_length(b)
        seen.hasSecondAngle = lengths > 1e-4 && simd_dot(a, b) / lengths <= Self.secondViewAngleCos
      }
    }
    cellViews[key] = seen
  }

  /// Floor, ceiling and bare wall: one photo shows all there is. Everything else needs a second angle.
  private func isFlatRoomSurface(center: SIMD3<Float>, normal n: SIMD3<Float>, cameraY: Float) -> Bool {
    if n.y < -0.85 { return center.y > cameraY }
    guard let floorY = liveFloorY else { return false }
    let height = center.y - floorY
    if n.y > 0.85 { return abs(height) < 0.12 }
    guard abs(n.y) < 0.35 else { return false }
    if height > 1.5 { return true }
    let p = SIMD2<Float>(center.x, center.z)
    let flatNormal = SIMD2<Float>(n.x, n.z)
    for i in liveOutline.indices {
      let a = liveOutline[i]
      let edge = liveOutline[(i + 1) % liveOutline.count] - a
      let len = simd_length(edge)
      guard len > 0.05 else { continue }
      let dir = edge / len
      let side = SIMD2<Float>(-dir.y, dir.x)
      let along = simd_dot(p - a, dir)
      if along > -0.10 && along < len + 0.10
        && abs(simd_dot(p - a, side)) < 0.20
        && abs(simd_dot(flatNormal, side)) > 0.80 {
        return true
      }
    }
    return false
  }

  /// The coverage cells under one preview quad, without duplicates.
  private static func coverageFootprint(
    pTL: SIMD3<Float>, pTR: SIMD3<Float>, pBL: SIMD3<Float>, pBR: SIMD3<Float>,
    uSpan: Float, vSpan: Float, normal n: SIMD3<Float>
  ) -> [CoverageCell] {
    let ax = abs(n.x), ay = abs(n.y), az = abs(n.z)
    let axis: Int
    if ax >= ay && ax >= az {
      axis = 0
    } else if ay >= ax && ay >= az {
      axis = 1
    } else {
      axis = 2
    }
    let facing = UInt64(axis * 2 + (n[axis] >= 0 ? 0 : 1))
    var cellSize = SIMD3<Float>(repeating: coverageCellM)
    cellSize[axis] = coverageDepthM
    var depthStep = SIMD3<Int64>(repeating: 0)
    depthStep[axis] = 1

    // 20 bits per axis: +-13 km at 2.5 cm
    func packed(_ g: SIMD3<Int64>) -> UInt64 {
      let x = UInt64(bitPattern: g.x) & 0xFFFFF
      let y = UInt64(bitPattern: g.y) & 0xFFFFF
      let z = UInt64(bitPattern: g.z) & 0xFFFFF
      return (facing << 60) | (x << 40) | (y << 20) | z
    }

    let nu = max(1, Int(ceil(uSpan / coverageCellM)))
    let nv = max(1, Int(ceil(vSpan / coverageCellM)))
    var seen: Set<UInt64> = []
    var cells: [CoverageCell] = []
    cells.reserveCapacity(nu * nv)
    for i in 0..<nu {
      let u = (Float(i) + 0.5) / Float(nu)
      let top = pTL + (pTR - pTL) * u
      let bottom = pBL + (pBR - pBL) * u
      for j in 0..<nv {
        let v = (Float(j) + 0.5) / Float(nv)
        let q = (top + (bottom - top) * v) / cellSize
        let g = SIMD3<Int64>(Int64(floor(q.x)), Int64(floor(q.y)), Int64(floor(q.z)))
        let key = packed(g)
        guard seen.insert(key).inserted else { continue }
        cells.append(CoverageCell(key: key, nearerKey: packed(g &- depthStep), fartherKey: packed(g &+ depthStep)))
      }
    }
    return cells
  }

  /// Strong blue: not saved yet. Light blue: saved, but a photo is missing, or a second angle on furniture.
  /// Clear: done. `reveal: false` only counts what is still blue (capture audit); it adds no geometry.
  private func appendLivePreviewGrid(_ grid: LiveDepthPreviewGrid, reveal: Bool, isPhoto: Bool) {
    let cols = grid.cols
    let rows = grid.rows
    let count = cols * rows
    guard cols >= 2, rows >= 2,
          grid.worldPoints.count == count,
          grid.worldNormals.count == count,
          grid.depths.count == count else {
      return
    }
    let gridCells = (rows - 1) * (cols - 1)
    liveCoverageCounters.cells += gridCells
    for z in grid.depths where z > 0.30 {
      liveCoverageCounters.depthSamples += 1
      if z < 0.70 {
        liveCoverageCounters.nearSamples += 1
      } else if z > 3.50 {
        liveCoverageCounters.farSamples += 1
      }
    }
    guard totalLiveTriangles < Self.maxLiveTriangles else {
      liveCoverageCounters.triangleCap += gridCells
      return
    }

    var viewIndex: Int32 = -1
    if reveal {
      viewIndex = Int32(coverageViewpoints.count)
      coverageViewpoints.append(grid.cameraPos)
    }
    // With every photo slot taken, depth alone has to do, or the blue could never clear.
    let photoSlotsFull = scanMeshBuilder.isPhotoLimitReached

    var patchSeenVerts: [SIMD3<Float>] = []
    var patchSeenIndices: [Int32] = []
    var patchMaskVerts: [SIMD3<Float>] = []
    var patchTriIndices: [Int32] = []
    var patchWireVerts: [SIMD3<Float>] = []
    var patchLineIndices: [Int32] = []
    var localWireRemap = [Int32](repeating: -1, count: count)
    var emittedEdges: Set<UInt64> = []

    func mapWireVert(_ gridIdx: Int) -> Int32 {
      let existing = localWireRemap[gridIdx]
      if existing >= 0 {
        return existing
      }
      let p = grid.worldPoints[gridIdx]
      let n = grid.worldNormals[gridIdx]
      let outIdx = Int32(patchWireVerts.count)
      patchWireVerts.append(p + n * 0.005)
      localWireRemap[gridIdx] = outIdx
      return outIdx
    }

    func emitWireEdge(_ a: Int32, _ b: Int32) {
      let lo = min(a, b)
      let hi = max(a, b)
      let key = (UInt64(UInt32(bitPattern: lo)) << 32) | UInt64(UInt32(bitPattern: hi))
      if emittedEdges.insert(key).inserted {
        patchLineIndices.append(a)
        patchLineIndices.append(b)
      }
    }

    /// Expanded slightly around its center so adjacent squares seal tightly without thin blue cracks.
    func appendMaskQuad(
      _ corners: [SIMD3<Float>], center: SIMD3<Float>, normal: SIMD3<Float>,
      verts: inout [SIMD3<Float>], indices: inout [Int32]
    ) {
      let base = Int32(verts.count)
      let offset = normal * 0.012
      for corner in corners {
        verts.append(center + (corner - center) * 1.18 - offset)
      }
      let order: [Int32] = [0, 2, 1, 1, 2, 3]
      for index in order {
        indices.append(base + index)
      }
    }

    var addedTris = 0
    var addedSeenTris = 0

    /// Notes the new view for the quad that spans `step` grid squares, and draws it if enough of it changed.
    /// Returns true when the quad was drawn. `maxFinishedEdge` limits finished quads, which also show the white grid.
    func processQuad(r: Int, c: Int, step: Int, maxMergedEdge: Float?, maxFinishedEdge: Float) -> Bool {
      let tl = r * cols + c
      let tr = tl + step
      let bl = (r + step) * cols + c
      let br = bl + step
      // Merged quads are only a first try: their squares are counted one by one afterwards if this one fails.
      let counts = maxMergedEdge == nil
      let stepF = Float(step)

      let z0 = grid.depths[tl], z1 = grid.depths[tr], z2 = grid.depths[bl], z3 = grid.depths[br]
      guard z0 >= 0.38 && z0 <= 5.0 &&
            z1 >= 0.38 && z1 <= 5.0 &&
            z2 >= 0.38 && z2 <= 5.0 &&
            z3 >= 0.38 && z3 <= 5.0 else {
        if counts { liveCoverageCounters.depthRange += 1 }
        return false
      }

      let avgZ = (z0 + z1 + z2 + z3) * 0.25
      let minZ = min(min(z0, z1), min(z2, z3))
      let maxZ = max(max(z0, z1), max(z2, z3))
      guard (maxZ - minZ) <= avgZ * 0.16 * stepF else {
        if counts { liveCoverageCounters.depthJump += 1 }
        return false
      }

      let pTL = grid.worldPoints[tl]
      let pTR = grid.worldPoints[tr]
      let pBL = grid.worldPoints[bl]
      let pBR = grid.worldPoints[br]

      let topEdge = simd_distance(pTL, pTR)
      let rightEdge = simd_distance(pTR, pBR)
      let bottomEdge = simd_distance(pBR, pBL)
      let leftEdge = simd_distance(pBL, pTL)
      let longestEdge = max(max(topEdge, rightEdge), max(bottomEdge, leftEdge))
      guard longestEdge <= (maxMergedEdge ?? max(0.22, avgZ * 0.14)) else {
        if counts { liveCoverageCounters.longEdge += 1 }
        return false
      }

      let nSum = grid.worldNormals[tl] + grid.worldNormals[tr] + grid.worldNormals[bl] + grid.worldNormals[br]
      let nLen = simd_length(nSum)
      guard nLen > 1e-4 else {
        if counts { liveCoverageCounters.grazing += 1 }
        return false
      }
      let n = nSum / nLen

      let center = (pTL + pTR + pBL + pBR) * 0.25
      let toCamRaw = grid.cameraPos - center
      let toCamLen = simd_length(toCamRaw)
      guard toCamLen > 1e-4, abs(simd_dot(n, toCamRaw / toCamLen)) >= 0.16 else {
        if counts { liveCoverageCounters.grazing += 1 }
        return false
      }

      let footprint = Self.coverageFootprint(
        pTL: pTL, pTR: pTR, pBL: pBL, pBR: pBR,
        uSpan: max(topEdge, bottomEdge), vSpan: max(leftEdge, rightEdge), normal: n
      )
      let isFlat = isFlatRoomSurface(center: center, normal: n, cameraY: grid.cameraPos.y)
      var strongBlue = 0
      var justFinished = 0
      var finished = 0
      var lacksPhoto = 0
      var lacksAngle = 0
      for cell in footprint {
        if Self.contains(cell, in: liveCoveredCells) {
          finished += 1
          continue
        }
        if reveal {
          recordView(viewIndex, isPhoto: isPhoto, of: cell, at: center)
        }
        if let key = viewKey(for: cell), let seen = cellViews[key] {
          let photoOk = seen.hasPhoto || photoSlotsFull
          let angleOk = seen.hasSecondAngle || isFlat
          if photoOk && angleOk {
            justFinished += 1
          } else if !photoOk {
            lacksPhoto += 1
          } else {
            lacksAngle += 1
          }
        }
        if !Self.contains(cell, in: liveSeenCells) {
          strongBlue += 1
        }
      }

      let minShare = Float(footprint.count) * Self.coverageMinNewShare
      let drawsFinished = reveal
        && Float(justFinished) >= minShare
        && (finished + justFinished) * 2 >= footprint.count
      if !drawsFinished {
        guard Float(strongBlue) >= minShare else {
          if counts {
            if lacksPhoto + lacksAngle > footprint.count / 2 {
              if lacksPhoto >= lacksAngle {
                liveCoverageCounters.needsPhoto += 1
              } else {
                liveCoverageCounters.needsAngle += 1
              }
            } else if finished < footprint.count {
              liveCoverageCounters.partlyCovered += 1
            } else {
              liveCoverageCounters.alreadyCovered += 1
            }
          }
          return false
        }
        guard reveal else {
          if counts { liveCoverageCounters.notCaptured += 1 }
          return false
        }
        guard totalSeenTriangles + addedSeenTris < Self.maxSeenTriangles else {
          if counts { liveCoverageCounters.triangleCap += 1 }
          return false
        }
        for cell in footprint {
          liveSeenCells.insert(cell.key)
        }
        if lacksPhoto >= lacksAngle {
          liveCoverageCounters.needsPhoto += step * step
        } else {
          liveCoverageCounters.needsAngle += step * step
        }
        appendMaskQuad([pTL, pTR, pBL, pBR], center: center, normal: n, verts: &patchSeenVerts, indices: &patchSeenIndices)
        addedSeenTris += 2
        return true
      }

      // A big merged square is fine for the seen layer only. Its small squares are tried one by one afterwards.
      guard longestEdge <= maxFinishedEdge else { return false }
      for cell in footprint {
        liveSeenCells.insert(cell.key)
        liveCoveredCells.insert(cell.key)
      }
      liveCoverageCounters.revealed += step * step
      appendMaskQuad([pTL, pTR, pBL, pBR], center: center, normal: n, verts: &patchMaskVerts, indices: &patchTriIndices)

      // Pure orthogonal square quad edges (no diagonal triangle slash) for Polycam grid style
      let wTL = mapWireVert(tl)
      let wTR = mapWireVert(tr)
      let wBL = mapWireVert(bl)
      let wBR = mapWireVert(br)
      emitWireEdge(wTL, wTR)
      emitWireEdge(wTR, wBR)
      emitWireEdge(wBR, wBL)
      emitWireEdge(wBL, wTL)
      addedTris += 2
      return true
    }

    // 1. Merged 2x2 squares where they are small enough. Near the triangle cap bigger ones are merged too.
    var drawnInMergedQuad = [Bool](repeating: false, count: count)
    if reveal {
      let nearCap = totalLiveTriangles > Self.maxLiveTriangles * 3 / 4
      let mergeEdge = nearCap ? Self.coverageMergeEdgeNearCapM : Self.coverageMergeEdgeM
      for r in stride(from: 0, to: rows - 2, by: 2) {
        for c in stride(from: 0, to: cols - 2, by: 2) {
          guard totalLiveTriangles + addedTris < Self.maxLiveTriangles else { break }
          if processQuad(
            r: r, c: c, step: 2, maxMergedEdge: Self.coverageMergeEdgeNearCapM, maxFinishedEdge: mergeEdge
          ) {
            let tl = r * cols + c
            drawnInMergedQuad[tl] = true
            drawnInMergedQuad[tl + 1] = true
            drawnInMergedQuad[tl + cols] = true
            drawnInMergedQuad[tl + cols + 1] = true
          }
        }
      }
    }

    // 2. Single squares for everything that is left.
    for r in 0..<(rows - 1) {
      for c in 0..<(cols - 1) where !drawnInMergedQuad[r * cols + c] {
        guard totalLiveTriangles + addedTris < Self.maxLiveTriangles else {
          liveCoverageCounters.triangleCap += 1
          continue
        }
        _ = processQuad(r: r, c: c, step: 1, maxMergedEdge: nil, maxFinishedEdge: Float.greatestFiniteMagnitude)
      }
    }

    if !patchTriIndices.isEmpty || !patchSeenIndices.isEmpty {
      let patchId = nextLivePatchId
      nextLivePatchId += 1
      totalLiveTriangles += addedTris
      totalSeenTriangles += addedSeenTris
      pendingLivePatches.append(LivePreviewPatch(
        id: patchId,
        seenVerts: patchSeenVerts,
        seenTriIndices: patchSeenIndices,
        maskVerts: patchMaskVerts,
        triIndices: patchTriIndices,
        wireVerts: patchWireVerts,
        lineIndices: patchLineIndices
      ))
    }
  }

  func shouldCaptureKeyframe(cameraTransform: simd_float4x4) -> Bool {
    return scanMeshBuilder.shouldCaptureKeyframe(cameraTransform: cameraTransform)
  }

  var depthOnlyFrameCount: Int {
    scanMeshBuilder.depthOnlyFrameCount
  }

  func shouldCaptureDepthFrame(cameraTransform: simd_float4x4) -> Bool {
    return scanMeshBuilder.shouldCaptureDepthFrame(cameraTransform: cameraTransform)
  }

  /// For the finished scan only: fits the outline and the ceiling height to the aligned depth. Too slow for live updates.
  func refineOutline(_ snapshot: ReconstructedRoomSnapshot) -> ReconstructedRoomSnapshot {
    var refined = snapshot
    refined.polygon = scanMeshBuilder.refineOutline(
      snapshot.polygon,
      floorY: snapshot.floorY,
      ceilingHeight: snapshot.ceilingHeight
    )
    refined.ceilingHeight = scanMeshBuilder.refineCeilingHeight(snapshot.ceilingHeight, floorY: snapshot.floorY)
    refined.areaSqm = Self.polygonArea(refined.polygon)
    refined.placedSurfaces = extractPlacedSurfaces(floorY: snapshot.floorY, polygon: refined.polygon)
    return refined
  }

  func exportTexturedScanMesh(
    snapshot: ReconstructedRoomSnapshot,
    minX: Float,
    minZ: Float,
    polygonOverride: [SIMD2<Float>]? = nil
  ) -> [String: Any]? {
    return scanMeshBuilder.buildAndSaveScanMesh(
      polygon: polygonOverride ?? snapshot.polygon,
      floorY: snapshot.floorY,
      ceilingHeight: snapshot.ceilingHeight,
      minX: minX,
      minZ: minZ
    )
  }

  func getVisibleAnchorPoints(cameraTransform: simd_float4x4, maxCount: Int = 200) -> [SIMD3<Float>] {
    let invCam = simd_inverse(cameraTransform)
    var out: [SIMD3<Float>] = []
    out.reserveCapacity(maxCount)

    for cell in depthFloorVoxels.values where cell.weight >= 3.0 {
      let p = cell.position
      let pCam = invCam * SIMD4<Float>(p.x, p.y, p.z, 1.0)
      let d = -pCam.z
      if d >= 0.4 && d <= 5.5 {
        out.append(p)
        if out.count >= maxCount { return out }
      }
    }
    for cell in depthWallVoxels.values where cell.weight >= 3.0 {
      let p = cell.position
      let pCam = invCam * SIMD4<Float>(p.x, p.y, p.z, 1.0)
      let d = -pCam.z
      if d >= 0.4 && d <= 5.5 {
        out.append(p)
        if out.count >= maxCount { return out }
      }
    }
    return out
  }

  private func voxelKey(for p: SIMD3<Float>) -> VoxelKey {
    return VoxelKey(
      x: Int32(floor(p.x / voxelSize)),
      y: Int32(floor(p.y / voxelSize)),
      z: Int32(floor(p.z / voxelSize))
    )
  }

  private func accumulateVoxel(
    in dict: inout [VoxelKey: VoxelCell],
    key: VoxelKey,
    pos: SIMD3<Float>,
    normal: SIMD3<Float>,
    color: SIMD3<Float>,
    weight: Float,
    cap: Int
  ) {
    if var existing = dict[key] {
      existing.sumPos += pos * weight
      existing.sumNormal += normal * weight
      existing.sumColor += color * weight
      existing.weight += weight
      if pos.y > existing.maxY { existing.maxY = pos.y }
      dict[key] = existing
    } else if dict.count < cap {
      dict[key] = VoxelCell(
        sumPos: pos * weight,
        sumNormal: normal * weight,
        sumColor: color * weight,
        weight: weight,
        maxY: pos.y
      )
    }
  }

  // MARK: - Full Architectural Room Reconstruction

  func reconstruct(cameraTransform: simd_float4x4) -> ReconstructedRoomSnapshot {
    let camPos = SIMD3<Float>(cameraTransform.columns.3.x, cameraTransform.columns.3.y, cameraTransform.columns.3.z)
    let camPosXZ = SIMD2<Float>(camPos.x, camPos.z)
    let rawFwd = SIMD2<Float>(-cameraTransform.columns.2.x, -cameraTransform.columns.2.z)
    let fwdLen = simd_length(rawFwd)
    let camDirXZ = fwdLen > 1e-4 ? (rawFwd / fwdLen) : SIMD2<Float>(0, -1)

    let refCamY = hasCameraPose ? latestCameraY : camPos.y
    let floorMaxY = min(refCamY - 0.35, minCameraY - 0.30)

    // 1. Floor Y detection via 5 cm histogram (lowest significant surface wins; avoids tables/beds)
    let (floorY, floorSupport) = estimateFloorElevation(floorMaxY: floorMaxY)

    // Gather floor 2D footprint points near floorY
    var floorPointsXZ: [(pos: SIMD2<Float>, weight: Float)] = []
    for plane in planes.values where !plane.isVertical {
      if abs(plane.center.y - floorY) <= 0.16 && (plane.width * plane.height) >= 0.08 {
        for b in plane.worldBoundaryXZ {
          floorPointsXZ.append((b, 2.0))
        }
        floorPointsXZ.append((SIMD2<Float>(plane.center.x, plane.center.z), 3.0))
      }
    }
    for cell in depthFloorVoxels.values {
      let p = cell.position
      if abs(p.y - floorY) <= 0.18 {
        floorPointsXZ.append((SIMD2<Float>(p.x, p.z), cell.weight))
      }
    }
    for cell in slamVoxels.values {
      let p = cell.position
      if abs(p.y - floorY) <= 0.14 && cell.weight >= 1.2 {
        floorPointsXZ.append((SIMD2<Float>(p.x, p.z), cell.weight * 0.4))
      }
    }

    var floorSpread: Float = 0
    if floorPointsXZ.count >= 2 {
      var minFX = Float.greatestFiniteMagnitude
      var maxFX = -Float.greatestFiniteMagnitude
      var minFZ = Float.greatestFiniteMagnitude
      var maxFZ = -Float.greatestFiniteMagnitude
      for fp in floorPointsXZ {
        minFX = min(minFX, fp.pos.x); maxFX = max(maxFX, fp.pos.x)
        minFZ = min(minFZ, fp.pos.y); maxFZ = max(maxFZ, fp.pos.y)
      }
      floorSpread = hypot(maxFX - minFX, maxFZ - minFZ)
    }
    let floorLocked = floorSupport >= 10.0 && floorSpread >= 0.50

    // 2. Ceiling height estimation
    let ceilingHeight = estimateCeilingHeight(floorY: floorY, camY: refCamY)

    // 3. Build 2D wall observation pool (vertical ARPlanes + depthWallVoxels + elevated SLAM points)
    let wallObs = buildWallObservationPool(floorY: floorY)

    // 4. Dominant room orientation angle theta0 in [0, pi/2)
    let theta0 = estimateDominantOrientation(wallObs: wallObs, floorPoints: floorPointsXZ)
    let axisU = SIMD2<Float>(cos(theta0), sin(theta0))
    let axisV = SIMD2<Float>(-sin(theta0), cos(theta0))

    // 5. Interior center from camera path + floor centroid
    let interiorCenter = computeInteriorCenter(fallback: camPosXZ, floorPoints: floorPointsXZ)

    // 6. Sequential 2D RANSAC wall line extraction
    let detectedWalls = extractWallLines(
      wallObs: wallObs,
      axisU: axisU,
      axisV: axisV,
      interiorCenter: interiorCenter,
      floorPoints: floorPointsXZ
    )

    // 7. Reconstruct clean architectural polygon (Manhattan frame + angled clip + L-notch carve)
    let (polygon, wallsInferred, scannedWallCount, inferredWallCount) = buildArchitecturalPolygon(
      walls: detectedWalls,
      axisU: axisU,
      axisV: axisV,
      floorPoints: floorPointsXZ,
      wallObs: wallObs,
      floorLocked: floorLocked,
      floorY: floorY,
      interiorCenter: interiorCenter
    )

    liveOutline = polygon
    liveFloorY = floorLocked ? floorY : nil

    let areaSqm = Self.polygonArea(polygon)

    var roomWidth: Double = 0
    var roomLength: Double = 0
    if polygon.count >= 3 {
      var uMinP = Float.greatestFiniteMagnitude
      var uMaxP = -Float.greatestFiniteMagnitude
      var vMinP = Float.greatestFiniteMagnitude
      var vMaxP = -Float.greatestFiniteMagnitude
      for pt in polygon {
        let u = simd_dot(pt, axisU)
        let v = simd_dot(pt, axisV)
        if u < uMinP { uMinP = u }
        if u > uMaxP { uMaxP = u }
        if v < vMinP { vMinP = v }
        if v > vMaxP { vMaxP = v }
      }
      let spanU = Double(max(0, uMaxP - uMinP))
      let spanV = Double(max(0, vMaxP - vMinP))
      roomWidth = round(min(spanU, spanV) * 10) / 10
      roomLength = round(max(spanU, spanV) * 10) / 10
    }

    // 8. Compute coverage, confidence, surfels, sampled surface colors, and detected surfaces
    let totalWalls = max(1, polygon.count)
    let wallFraction = Float(scannedWallCount) / Float(totalWalls)
    let coverageRaw = (floorLocked ? 22.0 : min(18.0, floorSupport * 1.5)) + wallFraction * 78.0
    let coverage = max(0, min(100, Int(round(coverageRaw))))

    let totalPointCount = depthFloorVoxels.count + depthWallVoxels.count + depthCeilingVoxels.count + depthSurfaceVoxels.count + slamVoxels.count
    let baseConfidence = depthFrameCount > 0 ? 0.72 : 0.62
    let confidence = min(0.95, baseConfidence + Double(coverage) * 0.0022)

    let sampledWallColor = computeDominantHexColor(from: depthWallVoxels, minWeight: 1.2, minCount: 15, fallback: "#eee8dd")
    let sampledFloorColor = computeDominantHexColor(from: depthFloorVoxels, minWeight: 1.0, minCount: 15, fallback: "#b99d7a")
    let placedSurfaces = extractPlacedSurfaces(floorY: floorY, polygon: polygon)

    return ReconstructedRoomSnapshot(
      polygon: polygon,
      wallsInferred: wallsInferred,
      areaSqm: areaSqm,
      roomWidth: roomWidth,
      roomLength: roomLength,
      floorY: floorY,
      floorLocked: floorLocked,
      ceilingHeight: ceilingHeight,
      scannedWallCount: scannedWallCount,
      inferredWallCount: inferredWallCount,
      coverage: coverage,
      depthFrames: depthFrameCount,
      keyframeCount: scanMeshBuilder.keyframeCount,
      pointCount: totalPointCount,
      confidence: round(confidence * 100) / 100,
      liveTriangleCount: liveTriangleCount,
      sampledWallColor: sampledWallColor,
      sampledFloorColor: sampledFloorColor,
      placedSurfaces: placedSurfaces,
      cameraPosXZ: camPosXZ,
      cameraDirXZ: camDirXZ
    )
  }

  // MARK: - Step 1: Floor Elevation

  private func estimateFloorElevation(floorMaxY: Float) -> (floorY: Float, support: Float) {
    let binSize: Float = 0.05
    var bins: [Int: Float] = [:]
    var samples: [(y: Float, w: Float)] = []

    for plane in planes.values where !plane.isVertical {
      let y = plane.center.y
      guard y < floorMaxY else { continue }
      let w = max(plane.width * plane.height, 0.1) * 40.0
      let bin = Int(floor(y / binSize))
      bins[bin, default: 0] += w
      samples.append((y, w))
    }

    for cell in depthFloorVoxels.values {
      let y = cell.position.y
      guard y < floorMaxY else { continue }
      let bin = Int(floor(y / binSize))
      bins[bin, default: 0] += cell.weight
      samples.append((y, cell.weight))
    }

    if bins.isEmpty {
      for cell in slamVoxels.values where cell.weight >= 1.2 {
        let y = cell.position.y
        guard y < floorMaxY - 0.1 else { continue }
        let bin = Int(floor(y / binSize))
        bins[bin, default: 0] += cell.weight * 0.5
        samples.append((y, cell.weight * 0.5))
      }
    }

    guard let maxWeight = bins.values.max(), maxWeight > 0 else {
      return (floorMaxY - 0.85, 0)
    }

    let threshold = max(6.0, maxWeight * 0.18)
    let qualifying = bins.filter { $0.value >= threshold }.sorted { $0.key < $1.key }
    let chosenBin = qualifying.first?.key ?? bins.max(by: { $0.value < $1.value })!.key
    let approxY = (Float(chosenBin) + 0.5) * binSize

    var sumYW: Float = 0
    var sumW: Float = 0
    for s in samples where abs(s.y - approxY) <= 0.12 {
      sumYW += s.y * s.w
      sumW += s.w
    }

    let refinedY = sumW > 0 ? (sumYW / sumW) : approxY
    return (refinedY, sumW)
  }

  // MARK: - Step 2: Ceiling Height

  private func estimateCeilingHeight(floorY: Float, camY: Float) -> Double {
    var ceilSamples: [(h: Float, w: Float)] = []
    var totalCeilWeight: Float = 0

    for plane in planes.values where !plane.isVertical {
      let h = plane.center.y - floorY
      if h >= 1.95 && h <= 5.5 && plane.center.y > camY + 0.25 {
        let w = max(plane.width * plane.height, 0.15) * 35.0
        ceilSamples.append((h, w))
        totalCeilWeight += w
      }
    }

    for cell in depthCeilingVoxels.values {
      let h = cell.position.y - floorY
      if h >= 1.95 && h <= 5.5 {
        ceilSamples.append((h, cell.weight))
        totalCeilWeight += cell.weight
      }
    }

    if totalCeilWeight >= 6.0 && !ceilSamples.isEmpty {
      ceilSamples.sort { $0.h < $1.h }
      var acc: Float = 0
      let half = totalCeilWeight * 0.5
      for s in ceilSamples {
        acc += s.w
        if acc >= half {
          return max(2.0, min(5.5, Double(round(s.h * 100) / 100)))
        }
      }
    }

    var wallTops: [Float] = []
    for plane in planes.values where plane.isVertical {
      let topH = plane.maxY - floorY
      if topH >= 2.0 && topH <= 5.5 {
        wallTops.append(topH)
      }
    }
    for cell in depthWallVoxels.values where cell.weight >= 1.5 {
      let h = cell.maxY - floorY
      if h >= 2.0 && h <= 5.5 {
        wallTops.append(h)
      }
    }
    if wallTops.count >= 6 {
      wallTops.sort()
      let p95 = wallTops[Int(Float(wallTops.count - 1) * 0.95)]
      return max(2.1, min(5.5, Double(round(p95 * 100) / 100)))
    }

    return 2.7
  }

  // MARK: - Step 3: Wall Observation Pool

  private func buildWallObservationPool(floorY: Float) -> [Wall2DObservation] {
    var obs: [Wall2DObservation] = []

    let verticalPlanes = planes.values.filter { $0.isVertical && max($0.width, $0.height) >= 0.40 }
    let tallPlanes = verticalPlanes.filter { $0.maxY >= floorY + 0.85 }
    let chosenPlanes = tallPlanes.isEmpty ? verticalPlanes : tallPlanes

    for plane in chosenPlanes {
      let centerXZ = SIMD2<Float>(plane.center.x, plane.center.z)
      let n2 = SIMD2<Float>(plane.normalWorld.x, plane.normalWorld.z)
      let nLen = simd_length(n2)
      guard nLen > 1e-4 else { continue }
      let unitN = n2 / nLen
      let dir = SIMD2<Float>(-unitN.y, unitN.x)

      var minT: Float = -max(0.2, plane.width * 0.5)
      var maxT: Float = max(0.2, plane.width * 0.5)
      if plane.worldBoundaryXZ.count >= 2 {
        var bMin = Float.greatestFiniteMagnitude
        var bMax = -Float.greatestFiniteMagnitude
        for b in plane.worldBoundaryXZ {
          let proj = simd_dot(b - centerXZ, dir)
          if proj < bMin { bMin = proj }
          if proj > bMax { bMax = proj }
        }
        if bMax - bMin >= 0.35 {
          minT = bMin
          maxT = bMax
        }
      }

      let span = max(0.4, maxT - minT)
      let steps = max(2, Int(ceil(span / 0.10)))
      for i in 0...steps {
        let t = minT + (Float(i) / Float(steps)) * (maxT - minT)
        obs.append(Wall2DObservation(
          pos: centerXZ + dir * t,
          normal: unitN,
          weight: 3.5,
          maxY: plane.maxY
        ))
      }
    }

    let strongCount = depthWallVoxels.values.reduce(0) { $0 + ($1.weight >= 1.5 ? 1 : 0) }
    let minWeight: Float = strongCount >= 30 ? 1.5 : 1.0
    var upperWallCount = 0
    for cell in depthWallVoxels.values where cell.weight >= minWeight {
      let py = cell.position.y
      if py >= floorY + 1.05 && py <= floorY + 2.95 {
        upperWallCount += 1
      }
    }
    let useUpperWallBand = upperWallCount >= 25
    let minWallObsY = floorY + (useUpperWallBand ? 1.00 : 0.50)
    let maxWallObsY = floorY + (useUpperWallBand ? 3.05 : 3.20)

    for cell in depthWallVoxels.values where cell.weight >= minWeight {
      let p = cell.position
      guard p.y >= minWallObsY && p.y <= maxWallObsY else { continue }
      let n3 = cell.normal
      let n2 = SIMD2<Float>(n3.x, n3.z)
      let nLen = simd_length(n2)
      obs.append(Wall2DObservation(
        pos: SIMD2<Float>(p.x, p.z),
        normal: nLen > 0.2 ? (n2 / nLen) : nil,
        weight: cell.weight,
        maxY: cell.maxY
      ))
    }

    let minSlamY = floorY + (useUpperWallBand ? 1.00 : 0.50)
    let maxSlamY = floorY + (useUpperWallBand ? 2.60 : 2.50)
    for cell in slamVoxels.values where cell.weight >= 2.0 {
      let p = cell.position
      guard p.y >= minSlamY && p.y <= maxSlamY else { continue }
      obs.append(Wall2DObservation(
        pos: SIMD2<Float>(p.x, p.z),
        normal: nil,
        weight: 0.7,
        maxY: cell.maxY
      ))
    }

    obs.sort { a, b in
      let ax = Int(round(a.pos.x * 50.0))
      let bx = Int(round(b.pos.x * 50.0))
      if ax != bx { return ax < bx }
      return Int(round(a.pos.y * 50.0)) < Int(round(b.pos.y * 50.0))
    }
    return obs
  }

  // MARK: - Step 4: Dominant Orientation (Manhattan Frame)

  private func estimateDominantOrientation(
    wallObs: [Wall2DObservation],
    floorPoints: [(pos: SIMD2<Float>, weight: Float)]
  ) -> Float {
    var hist = [Float](repeating: 0, count: 90)
    let halfPi = Float.pi * 0.5

    for plane in planes.values where plane.isVertical && max(plane.width, plane.height) >= 0.40 {
      let n = SIMD2<Float>(plane.normalWorld.x, plane.normalWorld.z)
      guard simd_length(n) > 1e-4 else { continue }
      var ang = atan2(n.y, n.x)
      while ang < 0 { ang += halfPi }
      while ang >= halfPi { ang -= halfPi }
      let bin = min(89, max(0, Int(floor(ang * 180.0 / .pi))))
      hist[bin] += plane.width * 20.0
    }

    for ob in wallObs {
      guard let n = ob.normal else { continue }
      var ang = atan2(n.y, n.x)
      while ang < 0 { ang += halfPi }
      while ang >= halfPi { ang -= halfPi }
      let bin = min(89, max(0, Int(floor(ang * 180.0 / .pi))))
      hist[bin] += ob.weight
    }

    let totalVotes = hist.reduce(0, +)
    if totalVotes >= 5.0 {
      let kernel: [Float] = [0.06, 0.24, 0.40, 0.24, 0.06]
      var smoothed = [Float](repeating: 0, count: 90)
      for i in 0..<90 {
        var acc: Float = 0
        for k in -2...2 {
          let idx = (i + k + 90) % 90
          acc += hist[idx] * kernel[k + 2]
        }
        smoothed[i] = acc
      }
      if let bestBin = smoothed.indices.max(by: { smoothed[$0] < smoothed[$1] }) {
        return (Float(bestBin) + 0.5) * Float.pi / 180.0
      }
    }

    // PCA fallback on floor or wall positions
    let pts: [SIMD2<Float>] = !floorPoints.isEmpty ? floorPoints.map(\.pos) : wallObs.map(\.pos)
    if pts.count >= 6 {
      var mean = SIMD2<Float>(0, 0)
      for p in pts { mean += p }
      mean /= Float(pts.count)
      var cxx: Float = 0, cxz: Float = 0, czz: Float = 0
      for p in pts {
        let d = p - mean
        cxx += d.x * d.x
        cxz += d.x * d.y
        czz += d.y * d.y
      }
      var ang = 0.5 * atan2(2.0 * cxz, cxx - czz)
      while ang < 0 { ang += halfPi }
      while ang >= halfPi { ang -= halfPi }
      return ang
    }

    return 0
  }

  private func computeInteriorCenter(
    fallback: SIMD2<Float>,
    floorPoints: [(pos: SIMD2<Float>, weight: Float)]
  ) -> SIMD2<Float> {
    if !cameraPathXZ.isEmpty {
      var sum = SIMD2<Float>(0, 0)
      for c in cameraPathXZ { sum += c }
      return sum / Float(cameraPathXZ.count)
    }
    if !floorPoints.isEmpty {
      var sum = SIMD2<Float>(0, 0)
      var wSum: Float = 0
      for fp in floorPoints {
        sum += fp.pos * fp.weight
        wSum += fp.weight
      }
      if wSum > 0 { return sum / wSum }
    }
    return fallback
  }

  // MARK: - Step 6: 2D Sequential Wall-Line RANSAC

  private func extractWallLines(
    wallObs: [Wall2DObservation],
    axisU: SIMD2<Float>,
    axisV: SIMD2<Float>,
    interiorCenter: SIMD2<Float>,
    floorPoints: [(pos: SIMD2<Float>, weight: Float)]
  ) -> [DetectedWallLine] {
    guard wallObs.count >= 8 else { return [] }

    var remaining = wallObs
    var found: [DetectedWallLine] = []
    let snapCos = cos(Float(12.0 * .pi / 180.0))

    for _ in 0..<8 {
      let nRem = remaining.count
      guard nRem >= 8 else { break }

      var bestScore: Float = 0
      var bestInliers: [Int] = []
      var bestNormal = SIMD2<Float>(1, 0)
      var bestOffset: Float = 0

      let trials = min(70, nRem * (nRem - 1) / 2)
      let stride1 = max(1, nRem / 19)
      let stride2 = max(1, nRem / 11)

      for t in 0..<trials {
        let i1 = (t * stride1) % nRem
        let i2 = (i1 + 1 + ((t * stride2) % max(1, nRem - 1))) % nRem
        if i1 == i2 { continue }
        let p1 = remaining[i1].pos
        let p2 = remaining[i2].pos
        let diff = p2 - p1
        let dist = simd_length(diff)
        guard dist >= 0.25 else { continue }
        let tangent = diff / dist
        let normal = SIMD2<Float>(-tangent.y, tangent.x)
        let offset = simd_dot(normal, p1)

        var score: Float = 0
        var inliers: [Int] = []
        inliers.reserveCapacity(nRem / 2)

        for idx in 0..<nRem {
          let ob = remaining[idx]
          if abs(simd_dot(normal, ob.pos) - offset) <= 0.11 {
            if let pn = ob.normal, abs(simd_dot(pn, normal)) < 0.72 {
              continue
            }
            score += ob.weight
            inliers.append(idx)
          }
        }

        if score > bestScore {
          bestScore = score
          bestInliers = inliers
          bestNormal = normal
          bestOffset = offset
        }
      }

      guard bestScore >= 8.0, bestInliers.count >= 6 else { break }

      // Weighted 2D TLS/PCA refinement
      var wSum: Float = 0
      var mean = SIMD2<Float>(0, 0)
      var maxY: Float = 0
      for idx in bestInliers {
        let ob = remaining[idx]
        mean += ob.pos * ob.weight
        wSum += ob.weight
        if ob.maxY > maxY { maxY = ob.maxY }
      }
      guard wSum > 0 else { break }
      mean /= wSum

      var cxx: Float = 0, cxz: Float = 0, czz: Float = 0
      for idx in bestInliers {
        let ob = remaining[idx]
        let d = ob.pos - mean
        cxx += ob.weight * d.x * d.x
        cxz += ob.weight * d.x * d.y
        czz += ob.weight * d.y * d.y
      }
      let angle = 0.5 * atan2(2.0 * cxz, cxx - czz)
      var tangent = SIMD2<Float>(cos(angle), sin(angle))
      var normal = SIMD2<Float>(-tangent.y, tangent.x)

      // Snap normal to Manhattan axes if within 12 deg
      let axes = [axisU, -axisU, axisV, -axisV]
      for ax in axes {
        if simd_dot(normal, ax) >= snapCos {
          normal = ax
          tangent = SIMD2<Float>(-normal.y, normal.x)
          break
        }
      }

      // Orient inward toward room interior
      var offset = simd_dot(normal, mean)
      if simd_dot(normal, interiorCenter) < offset {
        normal = -normal
        tangent = -tangent
        offset = -offset
      }

      // Re-gather inliers + verify contiguous span >= 0.60 m (allowing <= 0.50 m doorway gaps)
      var refinedIndices: [Int] = []
      var ts: [Float] = []
      var refinedSupport: Float = 0
      var hasPlaneEvidence = false

      for idx in 0..<nRem {
        let ob = remaining[idx]
        if abs(simd_dot(normal, ob.pos) - offset) <= 0.12 {
          if let pn = ob.normal, abs(simd_dot(pn, normal)) < 0.68 {
            continue
          }
          refinedIndices.append(idx)
          ts.append(simd_dot(tangent, ob.pos))
          refinedSupport += ob.weight
          if ob.weight >= 3.4 && ob.normal != nil {
            hasPlaneEvidence = true
          }
        }
      }

      guard refinedSupport >= 8.0, ts.count >= 6 else {
        // Consume candidates to avoid infinite loop
        let dropSet = Set(bestInliers)
        remaining = remaining.enumerated().compactMap { dropSet.contains($0.offset) ? nil : $0.element }
        continue
      }

      ts.sort()
      let (bestSegMinT, bestSegMaxT, bestSegSpan) = longestContiguousSpan(ts, maxGap: 0.50)

      let removeSet = Set(refinedIndices)
      remaining = remaining.enumerated().compactMap { removeSet.contains($0.offset) ? nil : $0.element }

      guard bestSegSpan >= 0.60 else { continue }

      // Merge with existing near-collinear wall if already found
      if let mergeIdx = found.firstIndex(where: {
        simd_dot($0.normal, normal) > 0.985 && abs($0.offset - offset) < 0.24
      }) {
        var existing = found[mergeIdx]
        let totW = existing.support + refinedSupport
        existing.offset = (existing.offset * existing.support + offset * refinedSupport) / totW
        existing.support = totW
        existing.minT = min(existing.minT, bestSegMinT)
        existing.maxT = max(existing.maxT, bestSegMaxT)
        existing.span = max(existing.span, existing.maxT - existing.minT)
        existing.maxY = max(existing.maxY, maxY)
        existing.hasVerticalPlane = existing.hasVerticalPlane || hasPlaneEvidence
        found[mergeIdx] = existing
      } else {
        found.append(DetectedWallLine(
          normal: normal,
          offset: offset,
          support: refinedSupport,
          span: bestSegSpan,
          minT: bestSegMinT,
          maxT: bestSegMaxT,
          maxY: maxY,
          hasVerticalPlane: hasPlaneEvidence
        ))
      }
    }

    // Filter out obvious interior furniture lines unless they could belong to an L-notch
    return found.filter { w in
      let camBehind = cameraPathXZ.contains { simd_dot(w.normal, $0) < w.offset - 0.65 }
      if camBehind { return false }
      var behindFloorWeight: Float = 0
      var inFrontFloorWeight: Float = 0
      for fp in floorPoints {
        let d = simd_dot(w.normal, fp.pos) - w.offset
        if d < -0.65 {
          behindFloorWeight += fp.weight
        } else if d > 0.25 {
          inFrontFloorWeight += fp.weight
        }
      }
      // Keep if minimal floor behind, or if it's an interior wall candidate (possibly L-notch) with strong support
      if behindFloorWeight > max(12.0, inFrontFloorWeight * 0.45) && !w.hasVerticalPlane && w.support < 24.0 {
        return false
      }
      return true
    }
  }

  private func longestContiguousSpan(_ sortedT: [Float], maxGap: Float) -> (minT: Float, maxT: Float, span: Float) {
    guard let first = sortedT.first else { return (0, 0, 0) }
    var segStart = first
    var prev = first
    var bestStart = first
    var bestEnd = first
    var bestSpan: Float = 0

    for t in sortedT.dropFirst() {
      if t - prev <= maxGap {
        prev = t
      } else {
        if prev - segStart > bestSpan {
          bestSpan = prev - segStart
          bestStart = segStart
          bestEnd = prev
        }
        segStart = t
        prev = t
      }
    }
    if prev - segStart > bestSpan {
      bestSpan = prev - segStart
      bestStart = segStart
      bestEnd = prev
    }
    return (bestStart, bestEnd, bestSpan)
  }

  // MARK: - Step 7: Architectural Polygon Construction

  private func buildArchitecturalPolygon(
    walls: [DetectedWallLine],
    axisU: SIMD2<Float>,
    axisV: SIMD2<Float>,
    floorPoints: [(pos: SIMD2<Float>, weight: Float)],
    wallObs: [Wall2DObservation],
    floorLocked: Bool,
    floorY: Float,
    interiorCenter: SIMD2<Float>
  ) -> (polygon: [SIMD2<Float>], wallsInferred: [Bool], scannedCount: Int, inferredCount: Int) {

    // Collect deduplicated 0.20 m room footprint cells in (u, v) frame so dense close clutter
    // never pulls outer room bounds inward
    struct FootprintCell: Hashable {
      let gu: Int32
      let gv: Int32
    }
    var seenCells: Set<FootprintCell> = []
    var uVals: [Float] = []
    var vVals: [Float] = []

    func appendFootprint(_ pt: SIMD2<Float>) {
      let u = simd_dot(pt, axisU)
      let v = simd_dot(pt, axisV)
      let cell = FootprintCell(gu: Int32(floor(u / 0.20)), gv: Int32(floor(v / 0.20)))
      if seenCells.insert(cell).inserted {
        uVals.append(u)
        vVals.append(v)
      }
    }

    for fp in floorPoints {
      appendFootprint(fp.pos)
    }
    for ob in wallObs where ob.weight >= 1.2 {
      appendFootprint(ob.pos)
    }
    for c in cameraPathXZ {
      appendFootprint(c)
    }

    guard uVals.count >= 4, vVals.count >= 4 else {
      return ([], [], 0, 0)
    }

    uVals.sort()
    vVals.sort()

    var uMin = percentile(uVals, 0.02)
    var uMax = percentile(uVals, 0.98)
    var vMin = percentile(vVals, 0.02)
    var vMax = percentile(vVals, 0.98)

    // Always contain camera walking path with 0.25 m margin
    var camUMin = Float.greatestFiniteMagnitude
    var camUMax = -Float.greatestFiniteMagnitude
    var camVMin = Float.greatestFiniteMagnitude
    var camVMax = -Float.greatestFiniteMagnitude
    for c in cameraPathXZ {
      let cu = simd_dot(c, axisU)
      let cv = simd_dot(c, axisV)
      camUMin = min(camUMin, cu)
      camUMax = max(camUMax, cu)
      camVMin = min(camVMin, cv)
      camVMax = max(camVMax, cv)
      uMin = min(uMin, cu - 0.25)
      uMax = max(uMax, cu + 0.25)
      vMin = min(vMin, cv - 0.25)
      vMax = max(vMax, cv + 0.25)
    }

    // Match Manhattan perimeter walls to (-u, +u, -v, +v)
    let alignCos = cos(Float(15.0 * .pi / 180.0))
    let uNegCandidates = walls.filter { simd_dot($0.normal, axisU) >= alignCos }
    let uPosCandidates = walls.filter { simd_dot($0.normal, -axisU) >= alignCos }
    let vNegCandidates = walls.filter { simd_dot($0.normal, axisV) >= alignCos }
    let vPosCandidates = walls.filter { simd_dot($0.normal, -axisV) >= alignCos }

    var uNegScanned = false
    var uPosScanned = false
    var vNegScanned = false
    var vPosScanned = false

    // Where one side of the room belongs, as an inward-normal offset (smaller = further out). Depth noise spills
    // 20-40 cm past a wall, so the side sits on the detected wall itself, even when that pulls it inward. It only
    // stays at the noisy outer bound when measured floor or wall surfaces show the room continues past that wall.
    let totalFloorWeight = max(Float(1.0), floorPoints.reduce(Float(0)) { $0 + $1.weight })
    func sideOffset(_ candidates: [DetectedWallLine], outerBound: Float, cameraBound: Float) -> Float {
      let topSupport = candidates.map { $0.support }.max() ?? 0
      let strong = candidates.filter { $0.support >= topSupport * 0.20 }
      guard let wall = strong.min(by: { $0.offset < $1.offset }) else { return outerBound }
      var floorBeyond: Float = 0
      for fp in floorPoints where simd_dot(wall.normal, fp.pos) - wall.offset < -0.30 {
        floorBeyond += fp.weight
      }
      var wallBeyond: Float = 0
      for ob in wallObs where simd_dot(wall.normal, ob.pos) - wall.offset < -0.35 {
        wallBeyond += ob.weight
      }
      if floorBeyond > totalFloorWeight * 0.08 || wallBeyond > wall.support * 0.25 {
        return min(outerBound, candidates.map { $0.offset }.min() ?? outerBound)
      }
      return min(wall.offset, cameraBound - 0.10)
    }

    // Perimeter wall along -U has normal ~ +axisU, so its offset is uMin; along +U the offset is -uMax
    let uNegNear = uNegCandidates.filter { $0.offset <= uMin + max(0.75, (uMax - uMin) * 0.30) }
    if !uNegNear.isEmpty {
      uMin = sideOffset(uNegNear, outerBound: uMin, cameraBound: camUMin)
      uNegScanned = true
    }
    let uPosNear = uPosCandidates.filter { -$0.offset >= uMax - max(0.75, (uMax - uMin) * 0.30) }
    if !uPosNear.isEmpty {
      uMax = -sideOffset(uPosNear, outerBound: -uMax, cameraBound: -camUMax)
      uPosScanned = true
    }
    let vNegNear = vNegCandidates.filter { $0.offset <= vMin + max(0.75, (vMax - vMin) * 0.30) }
    if !vNegNear.isEmpty {
      vMin = sideOffset(vNegNear, outerBound: vMin, cameraBound: camVMin)
      vNegScanned = true
    }
    let vPosNear = vPosCandidates.filter { -$0.offset >= vMax - max(0.75, (vMax - vMin) * 0.30) }
    if !vPosNear.isEmpty {
      vMax = -sideOffset(vPosNear, outerBound: -vMax, cameraBound: -camVMax)
      vPosScanned = true
    }

    let matchedAxisWalls = [uNegScanned, uPosScanned, vNegScanned, vPosScanned].filter { $0 }.count
    guard (floorLocked || matchedAxisWalls >= 1 || !walls.isEmpty),
          (uMax - uMin) >= 0.60,
          (vMax - vMin) >= 0.60 else {
      return ([], [], 0, 0)
    }

    // Start with CCW rectangle in (u, v) -> world XZ
    // Note: in (x, z), cross(axisU, axisV) = cos^2 + sin^2 = +1.
    // Let's keep CCW in (u, v): (uMin, vMin) -> (uMax, vMin) -> (uMax, vMax) -> (uMin, vMax)
    // Edge 0: (uMin,vMin)->(uMax,vMin) lies on v = vMin (vNegScanned)
    // Edge 1: (uMax,vMin)->(uMax,vMax) lies on u = uMax (uPosScanned)
    // Edge 2: (uMax,vMax)->(uMin,vMax) lies on v = vMax (vPosScanned)
    // Edge 3: (uMin,vMax)->(uMin,vMin) lies on u = uMin (uNegScanned)
    var poly: [SIMD2<Float>] = [
      axisU * uMin + axisV * vMin,
      axisU * uMax + axisV * vMin,
      axisU * uMax + axisV * vMax,
      axisU * uMin + axisV * vMax
    ]
    var inferred: [Bool] = [
      !vNegScanned,
      !uPosScanned,
      !vPosScanned,
      !uNegScanned
    ]

    // 7B. Sutherland-Hodgman clipping ONLY for tall, strongly observed non-orthogonal outer walls. A slanted wall
    // must hold up against the room's main walls: a wrong slant cuts a corner off a rectangular room.
    let strongestSupport = walls.map { $0.support }.max() ?? 0
    let orthoLimitCos = cos(Float(18.0 * .pi / 180.0))
    let rectArea = Self.polygonArea(poly)
    let angledWalls = walls.filter { w in
      let maxDot = max(abs(simd_dot(w.normal, axisU)), abs(simd_dot(w.normal, axisV)))
      guard maxDot < orthoLimitCos &&
        w.hasVerticalPlane &&
        w.span >= 1.45 &&
        w.support >= max(35.0, strongestSupport * 0.25) &&
        w.maxY >= floorY + 1.60 &&
        (simd_dot(w.normal, interiorCenter) - w.offset) >= 0.40 else {
        return false
      }
      var behindFloorW: Float = 0
      for fp in floorPoints {
        if (simd_dot(w.normal, fp.pos) - w.offset) < -0.30 {
          behindFloorW += fp.weight
        }
      }
      let along = SIMD2<Float>(w.normal.y, -w.normal.x) // same direction as extractWallLines' tangent for unsnapped walls
      var behindWallW: Float = 0
      for ob in wallObs where (simd_dot(w.normal, ob.pos) - w.offset) < -0.25 {
        let t = simd_dot(along, ob.pos)
        if t > w.minT - 0.30 && t < w.maxT + 0.30 {
          behindWallW += ob.weight
        }
      }
      return behindFloorW <= totalFloorWeight * 0.08 && behindWallW <= w.support * 0.10
    }
    for aw in angledWalls {
      let (clipped, clippedInf) = clipPolygonWithHalfPlane(
        poly: poly,
        inferred: inferred,
        normal: aw.normal,
        offset: aw.offset
      )
      if clipped.count >= 3 && Self.polygonArea(clipped) >= max(0.85, rectArea * 0.72) {
        poly = clipped
        inferred = clippedInf
      }
    }

    // 7C. L-Shaped Room Notch Detection (carves 90-degree cutout if two interior wall segments meet cleanly)
    if poly.count == 4 {
      let uSpan = uMax - uMin
      let vSpan = vMax - vMin
      if uSpan >= 2.2 && vSpan >= 2.2 {
        let interiorUWalls = walls.filter { w in
          let dU = abs(simd_dot(w.normal, axisU))
          let cu = dU > alignCos ? (simd_dot(w.normal, axisU) > 0 ? w.offset : -w.offset) : Float.nan
          return cu.isFinite && cu > uMin + 0.70 && cu < uMax - 0.70 && w.span >= 0.70 && w.support >= 10.0
        }
        let interiorVWalls = walls.filter { w in
          let dV = abs(simd_dot(w.normal, axisV))
          let cv = dV > alignCos ? (simd_dot(w.normal, axisV) > 0 ? w.offset : -w.offset) : Float.nan
          return cv.isFinite && cv > vMin + 0.70 && cv < vMax - 0.70 && w.span >= 0.70 && w.support >= 10.0
        }

        if let uWall = interiorUWalls.max(by: { $0.support < $1.support }),
           let vWall = interiorVWalls.max(by: { $0.support < $1.support }) {
          let uCut = simd_dot(uWall.normal, axisU) > 0 ? uWall.offset : -uWall.offset
          let vCut = simd_dot(vWall.normal, axisV) > 0 ? vWall.offset : -vWall.offset

          // Determine which of the 4 outer corners is empty (cut away)
          let quadrants: [(name: Int, uLo: Float, uHi: Float, vLo: Float, vHi: Float)] = [
            (0, uMin, uCut, vMin, vCut), // near (uMin, vMin)
            (1, uCut, uMax, vMin, vCut), // near (uMax, vMin)
            (2, uCut, uMax, vCut, vMax), // near (uMax, vMax)
            (3, uMin, uCut, vCut, vMax)  // near (uMin, vMax)
          ]

          let totalFloorW = max(1.0, floorPoints.reduce(Float(0)) { $0 + $1.weight })
          for q in quadrants {
            let notchArea = (q.uHi - q.uLo) * (q.vHi - q.vLo)
            let totalArea = uSpan * vSpan
            guard notchArea >= 0.75 && (totalArea - notchArea) >= 1.5,
                  (uCut - uMin) >= 0.55 && (uMax - uCut) >= 0.55 &&
                  (vCut - vMin) >= 0.55 && (vMax - vCut) >= 0.55,
                  (uWall.hasVerticalPlane || uWall.support >= 28.0) &&
                  (vWall.hasVerticalPlane || vWall.support >= 28.0) else { continue }

            let camInsideNotch = cameraPathXZ.contains { c in
              let cu = simd_dot(c, axisU)
              let cv = simd_dot(c, axisV)
              return cu >= q.uLo + 0.1 && cu <= q.uHi - 0.1 && cv >= q.vLo + 0.1 && cv <= q.vHi - 0.1
            }
            if camInsideNotch { continue }

            let floorInNotch = floorPoints.reduce(Float(0)) { acc, fp in
              let fu = simd_dot(fp.pos, axisU)
              let fv = simd_dot(fp.pos, axisV)
              if fu >= q.uLo + 0.12 && fu <= q.uHi - 0.12 && fv >= q.vLo + 0.12 && fv <= q.vHi - 0.12 {
                return acc + fp.weight
              }
              return acc
            }
            if floorInNotch / totalFloorW > 0.02 { continue }

            // Carve exact 6-corner CCW L-shape
            let pt = { (u: Float, v: Float) in axisU * u + axisV * v }
            switch q.name {
            case 0: // cut (uMin..uCut, vMin..vCut)
              poly = [pt(uCut, vMin), pt(uMax, vMin), pt(uMax, vMax), pt(uMin, vMax), pt(uMin, vCut), pt(uCut, vCut)]
              inferred = [!vNegScanned, !uPosScanned, !vPosScanned, !uNegScanned, false, false]
            case 1: // cut (uCut..uMax, vMin..vCut)
              poly = [pt(uMin, vMin), pt(uCut, vMin), pt(uCut, vCut), pt(uMax, vCut), pt(uMax, vMax), pt(uMin, vMax)]
              inferred = [!vNegScanned, false, false, !uPosScanned, !vPosScanned, !uNegScanned]
            case 2: // cut (uCut..uMax, vCut..vMax)
              poly = [pt(uMin, vMin), pt(uMax, vMin), pt(uMax, vCut), pt(uCut, vCut), pt(uCut, vMax), pt(uMin, vMax)]
              inferred = [!vNegScanned, !uPosScanned, false, false, !vPosScanned, !uNegScanned]
            default: // cut (uMin..uCut, vCut..vMax)
              poly = [pt(uMin, vMin), pt(uMax, vMin), pt(uMax, vMax), pt(uCut, vMax), pt(uCut, vCut), pt(uMin, vCut)]
              inferred = [!vNegScanned, !uPosScanned, !vPosScanned, false, false, !uNegScanned]
            }
            break
          }
        }
      }
    }

    // 7D. Polygon hygiene: merge short edges (< 0.25 m) and enforce <= 16 corners
    let (cleanPoly, cleanInf) = cleanPolygon(poly, inferred: inferred, minEdgeLen: 0.25)
    let scannedCount = cleanInf.filter { !$0 }.count
    let inferredCount = cleanInf.filter { $0 }.count
    return (cleanPoly, cleanInf, scannedCount, inferredCount)
  }

  private func clipPolygonWithHalfPlane(
    poly: [SIMD2<Float>],
    inferred: [Bool],
    normal: SIMD2<Float>,
    offset: Float
  ) -> ([SIMD2<Float>], [Bool]) {
    guard poly.count >= 3 else { return (poly, inferred) }
    var outPts: [SIMD2<Float>] = []
    var enteringInf: [Bool] = []
    let n = poly.count

    func eval(_ p: SIMD2<Float>) -> Float {
      return simd_dot(normal, p) - offset
    }

    func intersectEdge(_ a: SIMD2<Float>, _ b: SIMD2<Float>, _ da: Float, _ db: Float) -> SIMD2<Float> {
      let denom = da - db
      let t = abs(denom) > 1e-6 ? max(0.0, min(1.0, da / denom)) : 0.5
      return a + (b - a) * t
    }

    for i in 0..<n {
      let a = poly[i]
      let b = poly[(i + 1) % n]
      let edgeInf = i < inferred.count ? inferred[i] : false
      let da = eval(a)
      let db = eval(b)
      let inA = da >= -1e-4
      let inB = db >= -1e-4

      if inA && inB {
        outPts.append(b)
        enteringInf.append(edgeInf)
      } else if inA && !inB {
        let inter = intersectEdge(a, b, da, db)
        outPts.append(inter)
        enteringInf.append(edgeInf)
      } else if !inA && inB {
        let inter = intersectEdge(a, b, da, db)
        outPts.append(inter)
        enteringInf.append(false)
        outPts.append(b)
        enteringInf.append(edgeInf)
      }
    }

    guard outPts.count >= 3 else { return (outPts, []) }
    let m = outPts.count
    var edgeFlags: [Bool] = []
    edgeFlags.reserveCapacity(m)
    for i in 0..<m {
      let p0 = outPts[i]
      let p1 = outPts[(i + 1) % m]
      if abs(eval(p0)) < 0.02 && abs(eval(p1)) < 0.02 {
        edgeFlags.append(false)
      } else {
        edgeFlags.append(enteringInf[(i + 1) % m])
      }
    }
    return (outPts, edgeFlags)
  }

  private func cleanPolygon(
    _ poly: [SIMD2<Float>],
    inferred: [Bool],
    minEdgeLen: Float
  ) -> ([SIMD2<Float>], [Bool]) {
    var pts = poly
    var inf = inferred
    var changed = true
    while changed && pts.count > 3 {
      changed = false
      for i in 0..<pts.count {
        let next = (i + 1) % pts.count
        if simd_distance(pts[i], pts[next]) < minEdgeLen {
          pts.remove(at: next)
          inf.remove(at: next)
          changed = true
          break
        }
      }
    }
    while pts.count > 16 {
      var shortestIdx = 0
      var shortestLen = Float.greatestFiniteMagnitude
      for i in 0..<pts.count {
        let len = simd_distance(pts[i], pts[(i + 1) % pts.count])
        if len < shortestLen {
          shortestLen = len
          shortestIdx = (i + 1) % pts.count
        }
      }
      pts.remove(at: shortestIdx)
      inf.remove(at: shortestIdx)
    }
    return (pts, inf)
  }

  // MARK: - Colors & Captured Mesh Export

  private func computeDominantHexColor(
    from dict: [VoxelKey: VoxelCell],
    minWeight: Float,
    minCount: Int,
    fallback: String
  ) -> String {
    var sumRGB = SIMD3<Float>(0, 0, 0)
    var sumW: Float = 0
    var count = 0
    for cell in dict.values where cell.weight >= minWeight {
      sumRGB += cell.color * cell.weight
      sumW += cell.weight
      count += 1
    }
    guard count >= minCount && sumW > 0 else { return fallback }
    let avg = sumRGB / sumW
    let r = Int(round(max(0.12, min(0.96, avg.x)) * 255.0))
    let g = Int(round(max(0.12, min(0.96, avg.y)) * 255.0))
    let b = Int(round(max(0.12, min(0.96, avg.z)) * 255.0))
    return String(format: "#%02x%02x%02x", r, g, b)
  }

  func exportCapturedMesh(
    snapshot: ReconstructedRoomSnapshot,
    minX: Float,
    minZ: Float,
    maxCount: Int = 1400
  ) -> [[Double]] {
    var pool: [PreviewSurfel] = []
    pool.reserveCapacity(maxCount * 2)

    func collect(_ dict: [VoxelKey: VoxelCell], kind: UInt8) {
      for cell in dict.values where cell.weight >= 0.75 {
        pool.append(PreviewSurfel(
          position: cell.position,
          normal: cell.normal,
          color: cell.color,
          kind: kind
        ))
      }
    }

    collect(depthWallVoxels, kind: SurfaceKind.wall.rawValue)
    collect(depthFloorVoxels, kind: SurfaceKind.floor.rawValue)
    collect(depthSurfaceVoxels, kind: SurfaceKind.surface.rawValue)
    collect(depthCeilingVoxels, kind: SurfaceKind.ceiling.rawValue)

    let surfels = pool
    guard !surfels.isEmpty else { return [] }
    let strideStep = max(1, surfels.count / maxCount)
    var out: [[Double]] = []
    out.reserveCapacity(min(surfels.count, maxCount))

    var idx = 0
    while idx < surfels.count && out.count < maxCount {
      let s = surfels[idx]
      let rx = Double(round((s.position.x - minX) * 100) / 100)
      let ry = Double(round(max(0, s.position.y - snapshot.floorY) * 100) / 100)
      let rz = Double(round((s.position.z - minZ) * 100) / 100)
      let nx = Double(round(s.normal.x * 1000) / 1000)
      let ny = Double(round(s.normal.y * 1000) / 1000)
      let nz = Double(round(s.normal.z * 1000) / 1000)
      let r = Double(round(max(0, min(1, s.color.x)) * 1000) / 1000)
      let g = Double(round(max(0, min(1, s.color.y)) * 1000) / 1000)
      let b = Double(round(max(0, min(1, s.color.z)) * 1000) / 1000)
      out.append([rx, ry, rz, nx, ny, nz, r, g, b])
      idx += strideStep
    }
    return out
  }

  private func extractPlacedSurfaces(floorY: Float, polygon: [SIMD2<Float>]) -> [[String: Any]] {
    guard polygon.count >= 3 else { return [] }
    let minX = polygon.map(\.x).min() ?? 0
    let minZ = polygon.map(\.y).min() ?? 0

    var placed: [[String: Any]] = []
    for (idx, plane) in planes.values.prefix(12).enumerated() where !plane.isVertical {
      let elev = plane.center.y - floorY
      guard elev >= 0.35 && elev <= 1.35 && plane.width >= 0.45 && plane.height >= 0.35 else { continue }
      let pos2 = SIMD2<Float>(plane.center.x, plane.center.z)
      guard Self.pointInsidePolygon(pos2, polygon: polygon) else { continue }
      let w = max(0.4, min(2.6, Double(round(plane.width * 100) / 100)))
      let d = max(0.4, min(2.2, Double(round(plane.height * 100) / 100)))
      let h = max(0.35, min(1.3, Double(round(elev * 100) / 100)))
      placed.append([
        "id": "ar-surf-\(idx)",
        "name": elev > 0.65 ? "Table / Counter" : "Low Surface",
        "position": [
          "x": Double(round((plane.center.x - minX) * 100) / 100),
          "y": 0.0,
          "z": Double(round((plane.center.z - minZ) * 100) / 100)
        ],
        "rotation": 0.0,
        "dimensions": [
          "width": w,
          "height": h,
          "depth": d
        ],
        "color": "#a88b6d"
      ])
    }
    return placed
  }

  // MARK: - Geometry Helpers

  private func percentile(_ sorted: [Float], _ p: Float) -> Float {
    guard !sorted.isEmpty else { return 0 }
    let idx = max(0, min(sorted.count - 1, Int(round(Float(sorted.count - 1) * p))))
    return sorted[idx]
  }

  static func polygonArea(_ poly: [SIMD2<Float>]) -> Double {
    guard poly.count >= 3 else { return 0 }
    var sum: Float = 0
    for i in 0..<poly.count {
      let a = poly[i]
      let b = poly[(i + 1) % poly.count]
      sum += a.x * b.y - b.x * a.y
    }
    return Double(abs(sum) * 0.5)
  }

  static func pointInsidePolygon(_ p: SIMD2<Float>, polygon: [SIMD2<Float>]) -> Bool {
    guard polygon.count >= 3 else { return false }
    var inside = false
    var j = polygon.count - 1
    for i in 0..<polygon.count {
      let a = polygon[i]
      let b = polygon[j]
      if ((a.y > p.y) != (b.y > p.y)) &&
          (p.x < (b.x - a.x) * (p.y - a.y) / ((b.y - a.y) + 1e-6) + a.x) {
        inside.toggle()
      }
      j = i
    }
    return inside
  }
}
