import Foundation
import CoreGraphics
import ImageIO
import simd

struct FusedSurfaceMesh {
  let vertices: [SIMD3<Float>]
  let normals: [SIMD3<Float>]
  let colors: [SIMD3<Float>]
  let indices: [Int]
}

struct AlignedKeyframeInput {
  let kf: CapturedDepthKeyframe
  let depths: [Float]
  let points: [SIMD3<Float>]
  let validMask: [Bool]
  let weightScale: Float

  init(
    kf: CapturedDepthKeyframe,
    depths: [Float],
    points: [SIMD3<Float>],
    validMask: [Bool],
    weightScale: Float = 1.0
  ) {
    self.kf = kf
    self.depths = depths
    self.points = points
    self.validMask = validMask
    self.weightScale = weightScale
  }
}

private struct TSDFWallSegment2D {
  let a: SIMD2<Float>
  let b: SIMD2<Float>
  let dir: SIMD2<Float>
  let len: Float
  let inwardNormal: SIMD2<Float>
}

final class TSDFSurfaceReconstructor {
  private static let voxelSize: Float = 0.05
  private static let truncPos: Float = 0.16
  private static let truncNeg: Float = 0.24
  private static let blockDim: Int32 = 8
  private static let blockVoxels: Int = 512
  private static let maxBlocks: Int = 12000

  private static let outsideClipM: Float = 0.24
  // A real wall the outline missed is kept up to this far outside it. Farther out it may be a mirror or another room.
  private static let outsideKeepM: Float = 0.80
  private static let outsideKeepMinViews: Int = 3
  private static let outsideCellM: Float = 0.15

  private static func signedArea2D(_ poly: [SIMD2<Float>]) -> Float {
    var sum: Float = 0
    for i in 0..<poly.count {
      let a = poly[i]
      let b = poly[(i + 1) % poly.count]
      sum += a.x * b.y - b.x * a.y
    }
    return sum * 0.5
  }

  private static func buildWallSegments(from polygon: [SIMD2<Float>]) -> [TSDFWallSegment2D] {
    guard polygon.count >= 3 else { return [] }
    let areaSign: Float = signedArea2D(polygon) >= 0 ? 1.0 : -1.0
    var walls: [TSDFWallSegment2D] = []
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
      walls.append(TSDFWallSegment2D(a: a, b: b, dir: dir, len: len, inwardNormal: inward))
    }
    return walls
  }

  private static func pointInsidePolygon2D(_ p: SIMD2<Float>, polygon: [SIMD2<Float>]) -> Bool {
    guard polygon.count >= 3 else { return true }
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

  private static func minWallDistance2D(_ p: SIMD2<Float>, walls: [TSDFWallSegment2D]) -> Float {
    var best = Float.greatestFiniteMagnitude
    for w in walls {
      let rel = p - w.a
      let proj = max(0.0, min(w.len, simd_dot(rel, w.dir)))
      let closest = w.a + w.dir * proj
      let d = simd_distance(p, closest)
      if d < best { best = d }
    }
    return best
  }

  private struct BlockKey: Hashable {
    let bx: Int32
    let by: Int32
    let bz: Int32
  }

  private struct CellKey: Hashable {
    let gx: Int32
    let gy: Int32
    let gz: Int32
  }

  private static func outsideCellKey(_ p: SIMD3<Float>) -> CellKey {
    return CellKey(
      gx: Int32(floor(p.x / outsideCellM)),
      gy: Int32(floor(p.y / outsideCellM)),
      gz: Int32(floor(p.z / outsideCellM))
    )
  }

  /// Counts how many different views measured a surface in each cell that lies just outside the outline.
  private static func countViewsOutsidePolygon(
    inputs: [AlignedKeyframeInput],
    polygon: [SIMD2<Float>],
    walls: [TSDFWallSegment2D]
  ) -> [CellKey: Int] {
    var views: [CellKey: Int] = [:]
    for input in inputs {
      guard input.points.count == input.validMask.count else { continue }
      var cellsInThisView: Set<CellKey> = []
      for i in 0..<input.points.count where input.validMask[i] {
        let p = input.points[i]
        let p2 = SIMD2<Float>(p.x, p.z)
        if pointInsidePolygon2D(p2, polygon: polygon) { continue }
        let wallDist = minWallDistance2D(p2, walls: walls)
        guard wallDist > outsideClipM - outsideCellM, wallDist <= outsideKeepM + outsideCellM else { continue }
        cellsInThisView.insert(outsideCellKey(p))
      }
      for cell in cellsInThisView {
        views[cell, default: 0] += 1
      }
    }
    return views
  }

  private final class TSDFBlock {
    var tsdf = [Float](repeating: 1.0, count: TSDFSurfaceReconstructor.blockVoxels)
    var weight = [Float](repeating: 0.0, count: TSDFSurfaceReconstructor.blockVoxels)
    var colorR = [Float](repeating: 0.0, count: TSDFSurfaceReconstructor.blockVoxels)
    var colorG = [Float](repeating: 0.0, count: TSDFSurfaceReconstructor.blockVoxels)
    var colorB = [Float](repeating: 0.0, count: TSDFSurfaceReconstructor.blockVoxels)
    var colorWeight = [Float](repeating: 0.0, count: TSDFSurfaceReconstructor.blockVoxels)
  }

  @inline(__always)
  private static func voxelAddress(_ gx: Int32, _ gy: Int32, _ gz: Int32) -> (key: BlockKey, idx: Int) {
    let bx = gx >> 3
    let by = gy >> 3
    let bz = gz >> 3
    let lx = Int(gx & 7)
    let ly = Int(gy & 7)
    let lz = Int(gz & 7)
    let idx = (lz << 6) | (ly << 3) | lx
    return (BlockKey(bx: bx, by: by, bz: bz), idx)
  }

  @inline(__always)
  private static func voxelCenterWorld(_ gx: Int32, _ gy: Int32, _ gz: Int32) -> SIMD3<Float> {
    return SIMD3<Float>(
      (Float(gx) + 0.5) * voxelSize,
      (Float(gy) + 0.5) * voxelSize,
      (Float(gz) + 0.5) * voxelSize
    )
  }

  private static func allocateBlockIfRoom(
    _ key: BlockKey,
    in blocks: inout [BlockKey: TSDFBlock]
  ) {
    if blocks[key] == nil && blocks.count < maxBlocks {
      blocks[key] = TSDFBlock()
    }
  }

  private static func sampleVoxel(
    _ gx: Int32,
    _ gy: Int32,
    _ gz: Int32,
    in blocks: [BlockKey: TSDFBlock]
  ) -> (tsdf: Float, weight: Float, rgb: SIMD3<Float>)? {
    let addr = voxelAddress(gx, gy, gz)
    guard let block = blocks[addr.key] else { return nil }
    let w = block.weight[addr.idx]
    guard w > 0.0 else { return nil }
    let cw = block.colorWeight[addr.idx]
    let rgb = cw > 1e-4
      ? SIMD3<Float>(block.colorR[addr.idx] / cw, block.colorG[addr.idx] / cw, block.colorB[addr.idx] / cw)
      : SIMD3<Float>(0.78, 0.76, 0.72)
    return (block.tsdf[addr.idx], w, rgb)
  }

  private static func removeSmallIslands(
    indices: [Int],
    vertices: [SIMD3<Float>],
    walls: [TSDFWallSegment2D],
    floorY: Float,
    ceilingY: Float,
    minTriangles: Int = 36
  ) -> [Int] {
    let vertexCount = vertices.count
    let triCount = indices.count / 3
    guard triCount >= 10, vertexCount > 0 else { return [] }

    var vertToTris = [[Int]](repeating: [], count: vertexCount)
    for t in 0..<triCount {
      let base = t * 3
      let v0 = indices[base]
      let v1 = indices[base + 1]
      let v2 = indices[base + 2]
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
      var head = 0

      while head < queue.count {
        let t = queue[head]
        head += 1
        component.append(t)
        let base = t * 3
        for k in 0..<3 {
          let v = indices[base + k]
          guard v >= 0 && v < vertexCount else { continue }
          for nb in vertToTris[v] {
            if !visited[nb] {
              visited[nb] = true
              queue.append(nb)
            }
          }
        }
      }

      var shouldKeep = component.count >= minTriangles
      if shouldKeep && component.count < 90 {
        var minY = Float.greatestFiniteMagnitude
        var maxY = -Float.greatestFiniteMagnitude
        var minWallDist = Float.greatestFiniteMagnitude
        for t in component {
          let base = t * 3
          for k in 0..<3 {
            let p = vertices[indices[base + k]]
            if p.y < minY { minY = p.y }
            if p.y > maxY { maxY = p.y }
            let wd = minWallDistance2D(SIMD2<Float>(p.x, p.z), walls: walls)
            if wd < minWallDist { minWallDist = wd }
          }
        }
        if minY > floorY + 0.25 && maxY < ceilingY - 0.15 && minWallDist > 0.28 {
          shouldKeep = false
        }
      }

      if shouldKeep {
        for t in component {
          keepTri[t] = true
        }
      } else if component.count > largestComponent.count {
        largestComponent = component
      }
    }

    if !keepTri.contains(true) && largestComponent.count >= 10 {
      for t in largestComponent {
        keepTri[t] = true
      }
    }

    var out: [Int] = []
    out.reserveCapacity(indices.count)
    for t in 0..<triCount where keepTri[t] {
      let base = t * 3
      out.append(indices[base])
      out.append(indices[base + 1])
      out.append(indices[base + 2])
    }
    return out
  }

  /// Depth points above the ceiling, at spots where at least two frames saw the ceiling itself, are depth errors: photos
  /// of a plain ceiling give poor depth. Points over spots without a seen ceiling stay, in case the room is higher there.
  static func dropPointsAboveCeiling(_ inputs: [AlignedKeyframeInput], ceilingY: Float) -> [AlignedKeyframeInput] {
    let cell: Float = 0.30
    func spot(_ p: SIMD3<Float>) -> SIMD2<Int32> {
      return SIMD2<Int32>(Int32(floor(p.x / cell)), Int32(floor(p.z / cell)))
    }

    var firstFrame: [SIMD2<Int32>: Int] = [:]
    var confirmed = Set<SIMD2<Int32>>()
    for (k, input) in inputs.enumerated() {
      let normals = input.kf.worldNormals
      let count = min(input.validMask.count, min(input.points.count, normals.count))
      for i in 0..<count where input.validMask[i] && normals[i].y <= -0.7 {
        let p = input.points[i]
        guard abs(p.y - ceilingY) < 0.12 else { continue }
        let key = spot(p)
        if let seenBy = firstFrame[key] {
          if seenBy != k { confirmed.insert(key) }
        } else {
          firstFrame[key] = k
        }
      }
    }
    guard !confirmed.isEmpty else { return inputs }

    var covered = Set<SIMD2<Int32>>()
    for key in confirmed {
      for dx in Int32(-1)...1 {
        for dz in Int32(-1)...1 {
          covered.insert(SIMD2<Int32>(key.x + dx, key.y + dz))
        }
      }
    }

    return inputs.map { input in
      var validMask = input.validMask
      var dropped = false
      let count = min(validMask.count, input.points.count)
      for i in 0..<count where validMask[i] && input.points[i].y > ceilingY + 0.20 {
        guard covered.contains(spot(input.points[i])) else { continue }
        validMask[i] = false
        dropped = true
      }
      guard dropped else { return input }
      return AlignedKeyframeInput(
        kf: input.kf,
        depths: input.depths,
        points: input.points,
        validMask: validMask,
        weightScale: input.weightScale
      )
    }
  }

  static func reconstruct(
    inputs: [AlignedKeyframeInput],
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double
  ) -> FusedSurfaceMesh? {
    guard !inputs.isEmpty, polygon.count >= 3 else { return nil }

    var minPolyX = Float.greatestFiniteMagnitude
    var maxPolyX = -Float.greatestFiniteMagnitude
    var minPolyZ = Float.greatestFiniteMagnitude
    var maxPolyZ = -Float.greatestFiniteMagnitude
    for p in polygon {
      if p.x < minPolyX { minPolyX = p.x }
      if p.x > maxPolyX { maxPolyX = p.x }
      if p.y < minPolyZ { minPolyZ = p.y }
      if p.y > maxPolyZ { maxPolyZ = p.y }
    }

    let minBoundX = minPolyX - 0.45
    let maxBoundX = maxPolyX + 0.45
    let minBoundZ = minPolyZ - 0.45
    let maxBoundZ = maxPolyZ + 0.45
    let minBoundY = floorY - 0.18
    let ceilingY = floorY + Float(ceilingHeight)
    let maxBoundY = ceilingY + 0.85
    let walls = buildWallSegments(from: polygon)

    let vs = voxelSize
    let invVs = 1.0 / vs
    var blocks: [BlockKey: TSDFBlock] = [:]
    blocks.reserveCapacity(1024)

    // Step A: Sparse active block allocation around valid surface observations
    let rayOffsets: [Float] = [-0.14, -0.07, 0.0, 0.08, 0.16, 0.23]
    for input in inputs {
      let kf = input.kf
      let count = input.depths.count
      guard count > 0, input.points.count == count, input.validMask.count == count else { continue }
      for i in 0..<count {
        guard input.validMask[i] else { continue }
        let z = input.depths[i]
        guard z >= 0.40 && z <= 5.2 else { continue }
        let p = input.points[i]
        guard p.x >= minBoundX && p.x <= maxBoundX &&
              p.z >= minBoundZ && p.z <= maxBoundZ &&
              p.y >= minBoundY && p.y <= maxBoundY else {
          continue
        }
        let rayRaw = p - kf.cameraPos
        let rayLen = simd_length(rayRaw)
        guard rayLen > 1e-4 else { continue }
        let dir = rayRaw / rayLen

        for off in rayOffsets {
          if blocks.count >= maxBlocks { break }
          let sp = p + dir * off
          let gx = Int32(floor(sp.x * invVs))
          let gy = Int32(floor(sp.y * invVs))
          let gz = Int32(floor(sp.z * invVs))
          let bx = gx >> 3
          let by = gy >> 3
          let bz = gz >> 3
          allocateBlockIfRoom(BlockKey(bx: bx, by: by, bz: bz), in: &blocks)

          let lx = Int(gx & 7)
          let ly = Int(gy & 7)
          let lz = Int(gz & 7)
          if lx == 0 {
            allocateBlockIfRoom(BlockKey(bx: bx - 1, by: by, bz: bz), in: &blocks)
          } else if lx == 7 {
            allocateBlockIfRoom(BlockKey(bx: bx + 1, by: by, bz: bz), in: &blocks)
          }
          if ly == 0 {
            allocateBlockIfRoom(BlockKey(bx: bx, by: by - 1, bz: bz), in: &blocks)
          } else if ly == 7 {
            allocateBlockIfRoom(BlockKey(bx: bx, by: by + 1, bz: bz), in: &blocks)
          }
          if lz == 0 {
            allocateBlockIfRoom(BlockKey(bx: bx, by: by, bz: bz - 1), in: &blocks)
          } else if lz == 7 {
            allocateBlockIfRoom(BlockKey(bx: bx, by: by, bz: bz + 1), in: &blocks)
          }
        }
        if blocks.count >= maxBlocks { break }
      }
      if blocks.count >= maxBlocks { break }
    }

    guard !blocks.isEmpty else { return nil }

    // Step B: Projective TSDF + RGB integration
    let blockKeys = Array(blocks.keys)
    let modelH = Float(NeuralDepthEstimator.modelHeight)

    for input in inputs {
      let kf = input.kf
      let cols = kf.gridCols
      let rows = kf.gridRows
      guard cols >= 2, rows >= 2,
            input.depths.count == cols * rows,
            input.validMask.count == cols * rows,
            kf.worldNormals.count == cols * rows,
            kf.rgbGrid.count == cols * rows else {
        continue
      }

      let fx = kf.intrinsics[0][0]
      let fy = kf.intrinsics[1][1]
      let cx = kf.intrinsics[2][0]
      let cy = kf.intrinsics[2][1]
      guard fx > 1, fy > 1 else { continue }

      let calFactor = 1.0 + kf.medianRelError * 3.5
      let xMin = kf.padX + 8.0
      let xMax = kf.padX + kf.fitWidth - 8.0
      let yMin: Float = 8.0
      let yMax = modelH - 8.0
      let spanX = max(1.0, xMax - xMin)
      let spanY = max(1.0, yMax - yMin)
      let centerMX = kf.padX + kf.fitWidth * 0.5
      let halfMX = max(1.0, kf.fitWidth * 0.5)
      let centerMY = modelH * 0.5
      let halfMY = max(1.0, modelH * 0.5)

      for bKey in blockKeys {
        guard let block = blocks[bKey] else { continue }

        let bcX = (Float(bKey.bx * blockDim) + 4.0) * vs
        let bcY = (Float(bKey.by * blockDim) + 4.0) * vs
        let bcZ = (Float(bKey.bz * blockDim) + 4.0) * vs
        let pCamCenter = kf.invCameraTransform * SIMD4<Float>(bcX, bcY, bcZ, 1.0)
        let zCamCenter = -pCamCenter.z
        if zCamCenter < 0.15 || zCamCenter > 5.7 ||
           abs(pCamCenter.x) > zCamCenter * 1.30 + 0.60 ||
           abs(pCamCenter.y) > zCamCenter * 1.30 + 0.60 {
          continue
        }

        let baseGX = bKey.bx * blockDim
        let baseGY = bKey.by * blockDim
        let baseGZ = bKey.bz * blockDim

        for lz in 0..<8 {
          let vzPos = (Float(baseGZ + Int32(lz)) + 0.5) * vs
          for ly in 0..<8 {
            let vyPos = (Float(baseGY + Int32(ly)) + 0.5) * vs
            for lx in 0..<8 {
              let vxPos = (Float(baseGX + Int32(lx)) + 0.5) * vs
              let vPos = SIMD3<Float>(vxPos, vyPos, vzPos)

              let pCam = kf.invCameraTransform * SIMD4<Float>(vxPos, vyPos, vzPos, 1.0)
              let zCam = -pCam.z
              guard zCam >= 0.35 && zCam <= 5.3 else { continue }

              let u = fx * (pCam.x / zCam) + cx
              let v = cy - fy * (pCam.y / zCam)
              guard u >= 4.0 && u <= kf.imageWidth - 4.0 &&
                    v >= 4.0 && v <= kf.imageHeight - 4.0 else {
                continue
              }

              let mPt = NeuralDepthEstimator.sensorToModel(
                u: u,
                v: v,
                origW: kf.imageWidth,
                origH: kf.imageHeight,
                orientation: kf.orientation,
                fitW: kf.fitWidth,
                padX: kf.padX
              )
              let mx = mPt.x
              let my = mPt.y

              let fxGrid = ((mx - xMin) / spanX) * Float(cols) - 0.5
              let fyGrid = ((my - yMin) / spanY) * Float(rows) - 0.5
              guard fxGrid >= -0.49 && fxGrid <= Float(cols - 1) + 0.49 &&
                    fyGrid >= -0.49 && fyGrid <= Float(rows - 1) + 0.49 else {
                continue
              }

              let zObs: Float
              let nRaw: SIMD3<Float>
              let rgbObs: SIMD3<Float>

              let c0 = Int(floor(fxGrid))
              let r0 = Int(floor(fyGrid))
              let c1 = c0 + 1
              let r1 = r0 + 1

              var usedBilinear = false
              var tmpZ: Float = 0
              var tmpN = SIMD3<Float>(0, 1, 0)
              var tmpRGB = SIMD3<Float>(0.8, 0.8, 0.8)

              if c0 >= 0 && r0 >= 0 && c1 < cols && r1 < rows {
                let tx = fxGrid - Float(c0)
                let ty = fyGrid - Float(r0)
                let i00 = r0 * cols + c0
                let i10 = r0 * cols + c1
                let i01 = r1 * cols + c0
                let i11 = r1 * cols + c1

                if input.validMask[i00], input.validMask[i10],
                   input.validMask[i01], input.validMask[i11] {
                  let z00 = input.depths[i00]
                  let z10 = input.depths[i10]
                  let z01 = input.depths[i01]
                  let z11 = input.depths[i11]
                  if z00 >= 0.40 && z00 <= 5.2 &&
                     z10 >= 0.40 && z10 <= 5.2 &&
                     z01 >= 0.40 && z01 <= 5.2 &&
                     z11 >= 0.40 && z11 <= 5.2 {
                    let minZ4 = min(min(z00, z10), min(z01, z11))
                    let maxZ4 = max(max(z00, z10), max(z01, z11))
                    if (maxZ4 - minZ4) <= 0.14 * minZ4 {
                      let w00 = (1.0 - tx) * (1.0 - ty)
                      let w10 = tx * (1.0 - ty)
                      let w01 = (1.0 - tx) * ty
                      let w11 = tx * ty
                      tmpZ = z00 * w00 + z10 * w10 + z01 * w01 + z11 * w11
                      tmpN = kf.worldNormals[i00] * w00 +
                             kf.worldNormals[i10] * w10 +
                             kf.worldNormals[i01] * w01 +
                             kf.worldNormals[i11] * w11
                      tmpRGB = kf.rgbGrid[i00] * w00 +
                               kf.rgbGrid[i10] * w10 +
                               kf.rgbGrid[i01] * w01 +
                               kf.rgbGrid[i11] * w11
                      usedBilinear = true
                    }
                  }
                }
              }

              if usedBilinear {
                zObs = tmpZ
                nRaw = tmpN
                rgbObs = tmpRGB
              } else {
                let nc = max(0, min(cols - 1, Int(round(fxGrid))))
                let nr = max(0, min(rows - 1, Int(round(fyGrid))))
                let nIdx = nr * cols + nc
                let nz = input.depths[nIdx]
                guard input.validMask[nIdx] && nz >= 0.40 && nz <= 5.2 else { continue }
                zObs = nz
                nRaw = kf.worldNormals[nIdx]
                rgbObs = kf.rgbGrid[nIdx]
              }

              let sdf = zObs - zCam
              guard sdf >= -truncNeg && sdf <= truncPos else { continue }

              let nLen = simd_length(nRaw)
              guard nLen > 1e-4 else { continue }
              let normalObs = nRaw / nLen

              let toCamRaw = kf.cameraPos - vPos
              let toCamLen = simd_length(toCamRaw)
              guard toCamLen > 1e-4 else { continue }
              let cosView = simd_dot(normalObs, toCamRaw / toCamLen)
              guard cosView >= 0.08 else { continue }

              let nx = abs((mx - centerMX) / halfMX)
              let ny = abs((my - centerMY) / halfMY)
              let centerBoost = max(0.55, 1.0 - 0.35 * max(nx, ny))
              let viewBoost = 0.35 + 0.65 * cosView * cosView
              let rawBaseW = max(Float(0.35), min(Float(1.6), viewBoost * centerBoost / (0.65 + 0.22 * zCam) / calFactor))
              let baseW = max(Float(0.25), rawBaseW * input.weightScale)

              let vIdx = (lz << 6) | (ly << 3) | lx
              let tsdfVal = sdf >= 0.0 ? min(1.0, sdf / truncPos) : max(-1.0, sdf / truncNeg)
              let oldW = block.weight[vIdx]
              let oldT = block.tsdf[vIdx]
              var effW = baseW
              if oldW >= 2.8 {
                let diff = abs(tsdfVal - oldT)
                if diff > 0.55 {
                  effW *= max(Float(0.18), min(Float(1.0), Float(0.55) / (diff * diff * 2.0)))
                }
              }
              let newW = oldW + effW
              block.tsdf[vIdx] = (oldT * oldW + tsdfVal * effW) / newW
              block.weight[vIdx] = min(120.0, newW)

              if abs(sdf) <= truncPos * 0.65 {
                let cw = effW
                block.colorR[vIdx] += rgbObs.x * cw
                block.colorG[vIdx] += rgbObs.y * cw
                block.colorB[vIdx] += rgbObs.z * cw
                block.colorWeight[vIdx] += cw
              }
            }
          }
        }
      }
    }

    // Step C1: Floor + color-gated Wall planar stabilization
    var wallRSamples = [[Float]](repeating: [], count: walls.count)
    var wallGSamples = [[Float]](repeating: [], count: walls.count)
    var wallBSamples = [[Float]](repeating: [], count: walls.count)

    if !walls.isEmpty {
      for bKey in blockKeys {
        guard let block = blocks[bKey] else { continue }
        let baseGX = bKey.bx * blockDim
        let baseGY = bKey.by * blockDim
        let baseGZ = bKey.bz * blockDim

        for lz in 0..<8 {
          let gz = baseGZ + Int32(lz)
          let vzPos = (Float(gz) + 0.5) * vs
          for ly in 0..<8 {
            let gy = baseGY + Int32(ly)
            let vyPos = (Float(gy) + 0.5) * vs
            guard vyPos >= floorY + 0.30 && vyPos <= ceilingY - 0.10 else { continue }
            for lx in 0..<8 {
              let gx = baseGX + Int32(lx)
              let vIdx = (lz << 6) | (ly << 3) | lx
              guard block.weight[vIdx] >= 0.25 else { continue }
              let cw = block.colorWeight[vIdx]
              guard cw > 1e-4 else { continue }
              let vxPos = (Float(gx) + 0.5) * vs
              let p2 = SIMD2<Float>(vxPos, vzPos)

              var bestWall = -1
              var bestAbsDist: Float = 0.14
              for wIdx in 0..<walls.count {
                let wall = walls[wIdx]
                let rel = p2 - wall.a
                let proj = simd_dot(rel, wall.dir)
                guard proj >= -0.08 && proj <= wall.len + 0.08 else { continue }
                let absD = abs(simd_dot(rel, wall.inwardNormal))
                if absD <= bestAbsDist {
                  bestAbsDist = absD
                  bestWall = wIdx
                }
              }
              if bestWall >= 0 {
                wallRSamples[bestWall].append(block.colorR[vIdx] / cw)
                wallGSamples[bestWall].append(block.colorG[vIdx] / cw)
                wallBSamples[bestWall].append(block.colorB[vIdx] / cw)
              }
            }
          }
        }
      }
    }

    var wallBaseRGB = [SIMD3<Float>](repeating: SIMD3<Float>(0.88, 0.86, 0.83), count: walls.count)
    var hasWallColor = [Bool](repeating: false, count: walls.count)
    for w in 0..<walls.count where wallRSamples[w].count >= 12 {
      wallRSamples[w].sort()
      wallGSamples[w].sort()
      wallBSamples[w].sort()
      let mid = wallRSamples[w].count / 2
      wallBaseRGB[w] = SIMD3<Float>(wallRSamples[w][mid], wallGSamples[w][mid], wallBSamples[w][mid])
      hasWallColor[w] = true
    }

    for bKey in blockKeys {
      guard let block = blocks[bKey] else { continue }
      let baseGX = bKey.bx * blockDim
      let baseGY = bKey.by * blockDim
      let baseGZ = bKey.bz * blockDim

      for lz in 0..<8 {
        let gz = baseGZ + Int32(lz)
        let vzPos = (Float(gz) + 0.5) * vs
        for ly in 0..<8 {
          let gy = baseGY + Int32(ly)
          let vyPos = (Float(gy) + 0.5) * vs
          let nearFloor = abs(vyPos - floorY) <= 0.075
          let inWallBand = vyPos >= floorY + 0.12 && vyPos <= ceilingY - 0.10
          guard nearFloor || inWallBand else { continue }

          for lx in 0..<8 {
            let gx = baseGX + Int32(lx)
            let vIdx = (lz << 6) | (ly << 3) | lx
            guard block.weight[vIdx] >= 0.25 else { continue }

            if nearFloor,
               let up = sampleVoxel(gx, gy + 1, gz, in: blocks),
               let down = sampleVoxel(gx, gy - 1, gz, in: blocks),
               up.weight >= 0.25, down.weight >= 0.25,
               (up.tsdf - down.tsdf) > 0.12 {
              let targetTsdf = max(-1.0, min(1.0, (vyPos - floorY) / truncPos))
              block.tsdf[vIdx] = block.tsdf[vIdx] * 0.75 + targetTsdf * 0.25
              continue
            }

            if inWallBand && !walls.isEmpty {
              let vxPos = (Float(gx) + 0.5) * vs
              let p2 = SIMD2<Float>(vxPos, vzPos)
              var bestWall = -1
              var bestSignedDist: Float = 0
              var bestAbsDist: Float = 0.085

              for wIdx in 0..<walls.count {
                let wall = walls[wIdx]
                let rel = p2 - wall.a
                let proj = simd_dot(rel, wall.dir)
                guard proj >= -0.08 && proj <= wall.len + 0.08 else { continue }
                let signedD = simd_dot(rel, wall.inwardNormal)
                let absD = abs(signedD)
                if absD <= bestAbsDist {
                  bestAbsDist = absD
                  bestSignedDist = signedD
                  bestWall = wIdx
                }
              }

              guard bestWall >= 0, hasWallColor[bestWall] else { continue }
              let cw = block.colorWeight[vIdx]
              guard cw > 1e-4 else { continue }
              let vRGB = SIMD3<Float>(block.colorR[vIdx] / cw, block.colorG[vIdx] / cw, block.colorB[vIdx] / cw)
              let baseRGB = wallBaseRGB[bestWall]
              let vSum = max(0.05, vRGB.x + vRGB.y + vRGB.z)
              let bSum = max(0.05, baseRGB.x + baseRGB.y + baseRGB.z)
              let chromaDist = simd_length((vRGB / vSum) - (baseRGB / bSum))
              guard chromaDist <= 0.16 else { continue }

              guard let px = sampleVoxel(gx + 1, gy, gz, in: blocks), px.weight >= 0.25,
                    let nx = sampleVoxel(gx - 1, gy, gz, in: blocks), nx.weight >= 0.25,
                    let pz = sampleVoxel(gx, gy, gz + 1, in: blocks), pz.weight >= 0.25,
                    let nz = sampleVoxel(gx, gy, gz - 1, in: blocks), nz.weight >= 0.25 else {
                continue
              }
              let grad2 = SIMD2<Float>(px.tsdf - nx.tsdf, pz.tsdf - nz.tsdf)
              let gradLen = simd_length(grad2)
              guard gradLen > 0.08 else { continue }
              guard simd_dot(grad2 / gradLen, walls[bestWall].inwardNormal) > 0.80 else { continue }

              let targetTsdf = max(-1.0, min(1.0, bestSignedDist / truncPos))
              block.tsdf[vIdx] = block.tsdf[vIdx] * 0.76 + targetTsdf * 0.24
            }
          }
        }
      }
    }

    // Step C2a: 2-pass allocation of missing 6-neighbor boundary blocks within room bounds before closing
    for _ in 0..<2 {
      let c2aKeys = Array(blocks.keys)
      for bKey in c2aKeys {
        if blocks.count >= maxBlocks { break }
        guard let block = blocks[bKey] else { continue }
        let baseGX = bKey.bx * blockDim
        let baseGY = bKey.by * blockDim
        let baseGZ = bKey.bz * blockDim

        for lz in 0..<8 {
          let vzPos = (Float(baseGZ + Int32(lz)) + 0.5) * vs
          guard vzPos >= minPolyZ - 0.5 && vzPos <= maxPolyZ + 0.5 else { continue }
          for ly in 0..<8 {
            let vyPos = (Float(baseGY + Int32(ly)) + 0.5) * vs
            guard vyPos >= floorY - 0.12 && vyPos <= ceilingY + 0.65 else { continue }
            for lx in 0..<8 {
              if blocks.count >= maxBlocks { break }
              let vxPos = (Float(baseGX + Int32(lx)) + 0.5) * vs
              guard vxPos >= minPolyX - 0.5 && vxPos <= maxPolyX + 0.5 else { continue }
              let vIdx = (lz << 6) | (ly << 3) | lx
              guard block.weight[vIdx] >= 0.25 else { continue }
              if lx == 0 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx - 1, by: bKey.by, bz: bKey.bz), in: &blocks)
              } else if lx == 7 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx + 1, by: bKey.by, bz: bKey.bz), in: &blocks)
              }
              if ly == 0 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx, by: bKey.by - 1, bz: bKey.bz), in: &blocks)
              } else if ly == 7 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx, by: bKey.by + 1, bz: bKey.bz), in: &blocks)
              }
              if lz == 0 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx, by: bKey.by, bz: bKey.bz - 1), in: &blocks)
              } else if lz == 7 {
                allocateBlockIfRoom(BlockKey(bx: bKey.bx, by: bKey.by, bz: bKey.bz + 1), in: &blocks)
              }
            }
          }
        }
      }
    }
    var activeBlockKeys = Array(blocks.keys)

    // Step C2b: 7-pass 18-neighborhood isotropic 3D morphological closing + local planar gap fill
    struct BridgePatch {
      let block: TSDFBlock
      let idx: Int
      let tsdf: Float
      let rgb: SIMD3<Float>
      let weight: Float
    }

    @inline(__always)
    func sampleLocal18(
      _ nbBlocks: [TSDFBlock?],
      _ lx: Int, _ ly: Int, _ lz: Int,
      _ ox: Int, _ oy: Int, _ oz: Int
    ) -> (tsdf: Float, weight: Float, rgb: SIMD3<Float>)? {
      var rx = lx + ox
      var bxOff = 1
      if rx < 0 { rx += 8; bxOff = 0 } else if rx >= 8 { rx -= 8; bxOff = 2 }
      var ry = ly + oy
      var byOff = 1
      if ry < 0 { ry += 8; byOff = 0 } else if ry >= 8 { ry -= 8; byOff = 2 }
      var rz = lz + oz
      var bzOff = 1
      if rz < 0 { rz += 8; bzOff = 0 } else if rz >= 8 { rz -= 8; bzOff = 2 }
      guard let b = nbBlocks[bzOff * 9 + byOff * 3 + bxOff] else { return nil }
      let idx = (rz << 6) | (ry << 3) | rx
      let w = b.weight[idx]
      guard w > 0.0 else { return nil }
      let cw = b.colorWeight[idx]
      let rgb = cw > 1e-4
        ? SIMD3<Float>(b.colorR[idx] / cw, b.colorG[idx] / cw, b.colorB[idx] / cw)
        : SIMD3<Float>(0.78, 0.76, 0.72)
      return (b.tsdf[idx], w, rgb)
    }

    let pairs18: [((Int, Int, Int), (Int, Int, Int), Float)] = [
      ((1, 0, 0), (-1, 0, 0), 1.0),
      ((0, 1, 0), (0, -1, 0), 1.0),
      ((0, 0, 1), (0, 0, -1), 1.0),
      ((1, 1, 0), (-1, -1, 0), 0.707),
      ((1, -1, 0), (-1, 1, 0), 0.707),
      ((1, 0, 1), (-1, 0, -1), 0.707),
      ((1, 0, -1), (-1, 0, 1), 0.707),
      ((0, 1, 1), (0, -1, -1), 0.707),
      ((0, 1, -1), (0, -1, 1), 0.707)
    ]

    for pass in 0..<7 {
      let minNeighbors = pass == 0 ? 4 : 3
      var bridgePatches: [BridgePatch] = []
      bridgePatches.reserveCapacity(4096)

      for bKey in activeBlockKeys {
        guard let block = blocks[bKey] else { continue }
        var nbBlocks = [TSDFBlock?](repeating: nil, count: 27)
        var anyPopulated = false
        for bzOff in -1...1 {
          for byOff in -1...1 {
            for bxOff in -1...1 {
              if let nb = blocks[BlockKey(bx: bKey.bx + Int32(bxOff), by: bKey.by + Int32(byOff), bz: bKey.bz + Int32(bzOff))] {
                nbBlocks[(bzOff + 1) * 9 + (byOff + 1) * 3 + (bxOff + 1)] = nb
                anyPopulated = true
              }
            }
          }
        }
        guard anyPopulated else { continue }

        for lz in 0..<8 {
          for ly in 0..<8 {
            for lx in 0..<8 {
              let vIdx = (lz << 6) | (ly << 3) | lx
              guard block.weight[vIdx] == 0.0 else { continue }

              var nbCount = 0
              var hasConsistentOpp = false
              var sumT: Float = 0
              var sumRGB = SIMD3<Float>(0, 0, 0)
              var sumW: Float = 0

              for (posOff, negOff, distW) in pairs18 {
                let sA = sampleLocal18(nbBlocks, lx, ly, lz, posOff.0, posOff.1, posOff.2)
                let sB = sampleLocal18(nbBlocks, lx, ly, lz, negOff.0, negOff.1, negOff.2)
                let okA = (sA?.weight ?? 0) >= 0.22
                let okB = (sB?.weight ?? 0) >= 0.22
                if okA, let a = sA {
                  nbCount += 1
                  let effW = a.weight * distW
                  sumT += a.tsdf * effW
                  sumRGB += a.rgb * effW
                  sumW += effW
                }
                if okB, let b = sB {
                  nbCount += 1
                  let effW = b.weight * distW
                  sumT += b.tsdf * effW
                  sumRGB += b.rgb * effW
                  sumW += effW
                }
                if okA && okB, let a = sA, let b = sB, abs(a.tsdf - b.tsdf) <= 0.75 {
                  hasConsistentOpp = true
                }
              }

              guard nbCount >= minNeighbors && hasConsistentOpp && sumW > 0 else { continue }
              bridgePatches.append(BridgePatch(
                block: block,
                idx: vIdx,
                tsdf: sumT / sumW,
                rgb: sumRGB / sumW,
                weight: 0.32
              ))
            }
          }
        }
      }

      for patch in bridgePatches {
        patch.block.tsdf[patch.idx] = patch.tsdf
        patch.block.weight[patch.idx] = patch.weight
        patch.block.colorR[patch.idx] = patch.rgb.x * patch.weight
        patch.block.colorG[patch.idx] = patch.rgb.y * patch.weight
        patch.block.colorB[patch.idx] = patch.rgb.z * patch.weight
        patch.block.colorWeight[patch.idx] = patch.weight
      }
    }

    // Step C2c: Local planar floor (5 passes, 6-voxel) and ceiling/wall (3 passes, 4-voxel) gap fill
    let floorOffsets4: [(Int32, Int32)] = [
      (1, 0), (-1, 0), (0, 1), (0, -1),
      (2, 0), (-2, 0), (0, 2), (0, -2),
      (3, 0), (-3, 0), (0, 3), (0, -3),
      (4, 0), (-4, 0), (0, 4), (0, -4)
    ]
    let floorOffsets6: [(Int32, Int32)] = floorOffsets4 + [
      (5, 0), (-5, 0), (0, 5), (0, -5),
      (6, 0), (-6, 0), (0, 6), (0, -6)
    ]

    for c2cPass in 0..<5 {
      var planarPatches: [BridgePatch] = []
      planarPatches.reserveCapacity(2048)

      for bKey in activeBlockKeys {
        guard let block = blocks[bKey] else { continue }
        let baseGX = bKey.bx * blockDim
        let baseGY = bKey.by * blockDim
        let baseGZ = bKey.bz * blockDim

        for lz in 0..<8 {
          let gz = baseGZ + Int32(lz)
          let vzPos = (Float(gz) + 0.5) * vs
          for ly in 0..<8 {
            let gy = baseGY + Int32(ly)
            let vyPos = (Float(gy) + 0.5) * vs
            let onFloor = abs(vyPos - floorY) <= 0.055
            let onCeiling = c2cPass < 3 && abs(vyPos - ceilingY) <= 0.075
            let onWallBand = c2cPass < 3 && vyPos >= floorY + 0.08 && vyPos <= ceilingY - 0.08
            guard onFloor || onCeiling || onWallBand else { continue }

            for lx in 0..<8 {
              let gx = baseGX + Int32(lx)
              let vIdx = (lz << 6) | (ly << 3) | lx
              guard block.weight[vIdx] == 0.0 else { continue }

              let vxPos = (Float(gx) + 0.5) * vs
              let p2 = SIMD2<Float>(vxPos, vzPos)

              if (onFloor || onCeiling) && pointInsidePolygon2D(p2, polygon: polygon) {
                let offsets = onFloor ? floorOffsets6 : floorOffsets4
                var hasPosX = false
                var hasNegX = false
                var hasPosZ = false
                var hasNegZ = false
                var sumRGB = SIMD3<Float>(0, 0, 0)
                var sumW: Float = 0
                var hitCount = 0
                for off in offsets {
                  if let s = sampleVoxel(gx + off.0, gy, gz + off.1, in: blocks), s.weight >= 0.25 {
                    if off.0 > 0 { hasPosX = true }
                    if off.0 < 0 { hasNegX = true }
                    if off.1 > 0 { hasPosZ = true }
                    if off.1 < 0 { hasNegZ = true }
                    sumRGB += s.rgb * s.weight
                    sumW += s.weight
                    hitCount += 1
                  }
                }
                let opp = (hasPosX && hasNegX) || (hasPosZ && hasNegZ)
                if (hitCount >= 3 || (hitCount >= 2 && opp)) && opp && sumW > 0 {
                  let targetRaw = onFloor ? (vyPos - floorY) : (ceilingY - vyPos)
                  let targetTsdf = max(-1.0, min(1.0, targetRaw / truncPos))
                  planarPatches.append(BridgePatch(
                    block: block,
                    idx: vIdx,
                    tsdf: targetTsdf,
                    rgb: sumRGB / sumW,
                    weight: 0.28
                  ))
                }
                continue
              }

              if onWallBand && !walls.isEmpty {
                var bestWall = -1
                var bestSignedDist: Float = 0
                var bestAbsDist: Float = 0.055
                for wIdx in 0..<walls.count {
                  let wall = walls[wIdx]
                  let rel = p2 - wall.a
                  let proj = simd_dot(rel, wall.dir)
                  guard proj >= -0.05 && proj <= wall.len + 0.05 else { continue }
                  let signedD = simd_dot(rel, wall.inwardNormal)
                  let absD = abs(signedD)
                  if absD <= bestAbsDist {
                    bestAbsDist = absD
                    bestSignedDist = signedD
                    bestWall = wIdx
                  }
                }
                guard bestWall >= 0 else { continue }
                let wall = walls[bestWall]
                let dx1 = Int32(round(wall.dir.x))
                let dz1 = Int32(round(wall.dir.y))
                let dx2 = Int32(round(wall.dir.x * 2.0))
                let dz2 = Int32(round(wall.dir.y * 2.0))
                let dx3 = Int32(round(wall.dir.x * 3.0))
                let dz3 = Int32(round(wall.dir.y * 3.0))
                let dx4 = Int32(round(wall.dir.x * 4.0))
                let dz4 = Int32(round(wall.dir.y * 4.0))
                let wOffsets: [(Int32, Int32, Int32, Int)] = [
                  (dx1, 0, dz1, 1), (-dx1, 0, -dz1, 2),
                  (0, 1, 0, 3), (0, -1, 0, 4),
                  (dx2, 0, dz2, 1), (-dx2, 0, -dz2, 2),
                  (0, 2, 0, 3), (0, -2, 0, 4),
                  (dx3, 0, dz3, 1), (-dx3, 0, -dz3, 2),
                  (0, 3, 0, 3), (0, -3, 0, 4),
                  (dx4, 0, dz4, 1), (-dx4, 0, -dz4, 2),
                  (0, 4, 0, 3), (0, -4, 0, 4)
                ]
                var hasPosU = false
                var hasNegU = false
                var hasPosY = false
                var hasNegY = false
                var sumRGB = SIMD3<Float>(0, 0, 0)
                var sumW: Float = 0
                var hitCount = 0
                for off in wOffsets {
                  if off.0 == 0 && off.1 == 0 && off.2 == 0 { continue }
                  if let s = sampleVoxel(gx + off.0, gy + off.1, gz + off.2, in: blocks), s.weight >= 0.25 {
                    switch off.3 {
                    case 1: hasPosU = true
                    case 2: hasNegU = true
                    case 3: hasPosY = true
                    case 4: hasNegY = true
                    default: break
                    }
                    sumRGB += s.rgb * s.weight
                    sumW += s.weight
                    hitCount += 1
                  }
                }
                let opp = (hasPosU && hasNegU) || (hasPosY && hasNegY)
                if (hitCount >= 3 || (hitCount >= 2 && opp)) && opp && sumW > 0 {
                  let targetTsdf = max(-1.0, min(1.0, bestSignedDist / truncPos))
                  planarPatches.append(BridgePatch(
                    block: block,
                    idx: vIdx,
                    tsdf: targetTsdf,
                    rgb: sumRGB / sumW,
                    weight: 0.28
                  ))
                }
              }
            }
          }
        }
      }

      for patch in planarPatches {
        patch.block.tsdf[patch.idx] = patch.tsdf
        patch.block.weight[patch.idx] = patch.weight
        patch.block.colorR[patch.idx] = patch.rgb.x * patch.weight
        patch.block.colorG[patch.idx] = patch.rgb.y * patch.weight
        patch.block.colorB[patch.idx] = patch.rgb.z * patch.weight
        patch.block.colorWeight[patch.idx] = patch.weight
      }
    }

    // Step C2d: Block-allocated interior observed-floor X+Z span fill for large missed floor gaps
    do {
      struct SpanEntry {
        var minC: Int32
        var maxC: Int32
        var minRGB: SIMD3<Float>
        var maxRGB: SIMD3<Float>
      }
      struct GridColKey: Hashable {
        let gx: Int32
        let gz: Int32
      }
      var rowSpan: [Int32: SpanEntry] = [:]
      var colSpan: [Int32: SpanEntry] = [:]
      var obsFloorCols: [GridColKey: Int] = [:]
      let gyMinFloor = Int32(floor((floorY - 0.065) * invVs))
      let gyMaxFloor = Int32(floor((floorY + 0.065) * invVs))

      for bKey in activeBlockKeys {
        guard let block = blocks[bKey] else { continue }
        let baseGX = bKey.bx * blockDim
        let baseGY = bKey.by * blockDim
        let baseGZ = bKey.bz * blockDim
        for lz in 0..<8 {
          let gz = baseGZ + Int32(lz)
          for ly in 0..<8 {
            let gy = baseGY + Int32(ly)
            let vyPos = (Float(gy) + 0.5) * vs
            guard abs(vyPos - floorY) <= 0.08 else { continue }
            for lx in 0..<8 {
              let gx = baseGX + Int32(lx)
              let vIdx = (lz << 6) | (ly << 3) | lx
              guard block.weight[vIdx] >= 0.25 else { continue }
              let cw = block.colorWeight[vIdx]
              let rgb = cw > 1e-4
                ? SIMD3<Float>(block.colorR[vIdx] / cw, block.colorG[vIdx] / cw, block.colorB[vIdx] / cw)
                : SIMD3<Float>(0.76, 0.72, 0.64)
              let colKey = GridColKey(gx: gx, gz: gz)
              obsFloorCols[colKey] = (obsFloorCols[colKey] ?? 0) | (vyPos < floorY ? 1 : 2)

              if var rs = rowSpan[gz] {
                if gx < rs.minC { rs.minC = gx; rs.minRGB = rgb }
                if gx > rs.maxC { rs.maxC = gx; rs.maxRGB = rgb }
                rowSpan[gz] = rs
              } else {
                rowSpan[gz] = SpanEntry(minC: gx, maxC: gx, minRGB: rgb, maxRGB: rgb)
              }
              if var cs = colSpan[gx] {
                if gz < cs.minC { cs.minC = gz; cs.minRGB = rgb }
                if gz > cs.maxC { cs.maxC = gz; cs.maxRGB = rgb }
                colSpan[gx] = cs
              } else {
                colSpan[gx] = SpanEntry(minC: gz, maxC: gz, minRGB: rgb, maxRGB: rgb)
              }
            }
          }
        }
      }

      var spanAdded = false
      for (gz, rs) in rowSpan {
        if blocks.count >= maxBlocks { break }
        guard rs.maxC - rs.minC >= 2 else { continue }
        let vzPos = (Float(gz) + 0.5) * vs
        for gx in (rs.minC + 1)..<rs.maxC {
          if blocks.count >= maxBlocks { break }
          guard let cs = colSpan[gx], gz > cs.minC && gz < cs.maxC else { continue }
          if obsFloorCols[GridColKey(gx: gx, gz: gz)] == 3 { continue }
          let vxPos = (Float(gx) + 0.5) * vs
          guard pointInsidePolygon2D(SIMD2<Float>(vxPos, vzPos), polygon: polygon) else { continue }

          let wL = Float(1.0) / Float(max(1, Int(gx - rs.minC)))
          let wR = Float(1.0) / Float(max(1, Int(rs.maxC - gx)))
          let wD = Float(1.0) / Float(max(1, Int(gz - cs.minC)))
          let wU = Float(1.0) / Float(max(1, Int(cs.maxC - gz)))
          let wSum = wL + wR + wD + wU
          let interpRGB = (rs.minRGB * wL + rs.maxRGB * wR + cs.minRGB * wD + cs.maxRGB * wU) / wSum

          for gy in gyMinFloor...gyMaxFloor {
            if blocks.count >= maxBlocks { break }
            let bx = gx >> 3, by = gy >> 3, bz = gz >> 3
            let bKey = BlockKey(bx: bx, by: by, bz: bz)
            allocateBlockIfRoom(bKey, in: &blocks)
            let lx = Int(gx & 7), ly = Int(gy & 7), lz = Int(gz & 7)
            if lx == 0 { allocateBlockIfRoom(BlockKey(bx: bx - 1, by: by, bz: bz), in: &blocks) }
            else if lx == 7 { allocateBlockIfRoom(BlockKey(bx: bx + 1, by: by, bz: bz), in: &blocks) }
            if ly == 0 { allocateBlockIfRoom(BlockKey(bx: bx, by: by - 1, bz: bz), in: &blocks) }
            else if ly == 7 { allocateBlockIfRoom(BlockKey(bx: bx, by: by + 1, bz: bz), in: &blocks) }
            if lz == 0 { allocateBlockIfRoom(BlockKey(bx: bx, by: by, bz: bz - 1), in: &blocks) }
            else if lz == 7 { allocateBlockIfRoom(BlockKey(bx: bx, by: by, bz: bz + 1), in: &blocks) }
            guard let blk = blocks[bKey] else { continue }
            let vIdx = (lz << 6) | (ly << 3) | lx
            guard blk.weight[vIdx] < 0.22 else { continue }
            let vyPos = (Float(gy) + 0.5) * vs
            let ts = max(Float(-1.0), min(Float(1.0), (vyPos - floorY) / truncPos))
            blk.tsdf[vIdx] = ts
            blk.weight[vIdx] = 0.30
            blk.colorR[vIdx] = interpRGB.x * 0.30
            blk.colorG[vIdx] = interpRGB.y * 0.30
            blk.colorB[vIdx] = interpRGB.z * 0.30
            blk.colorWeight[vIdx] = 0.30
            spanAdded = true
          }
        }
      }
      if spanAdded {
        activeBlockKeys = Array(blocks.keys)
      }
    }

    // Step D: Dual Surface Nets extraction
    let edgePairs: [(Int, Int)] = [
      (0, 1), (2, 3), (4, 5), (6, 7),
      (0, 2), (1, 3), (4, 6), (5, 7),
      (0, 4), (1, 5), (2, 6), (3, 7)
    ]

    var rawVerts: [SIMD3<Float>] = []
    var rawColors: [SIMD3<Float>] = []
    rawVerts.reserveCapacity(16384)
    rawColors.reserveCapacity(16384)
    var cellToVert: [CellKey: Int] = [:]
    cellToVert.reserveCapacity(16384)

    for bKey in activeBlockKeys {
      let baseGX = bKey.bx * blockDim
      let baseGY = bKey.by * blockDim
      let baseGZ = bKey.bz * blockDim

      for lz in 0..<8 {
        let gz = baseGZ + Int32(lz)
        for ly in 0..<8 {
          let gy = baseGY + Int32(ly)
          for lx in 0..<8 {
            let gx = baseGX + Int32(lx)

            guard let c0 = sampleVoxel(gx, gy, gz, in: blocks), c0.weight >= 0.18,
                  let c1 = sampleVoxel(gx + 1, gy, gz, in: blocks), c1.weight >= 0.18,
                  let c2 = sampleVoxel(gx, gy + 1, gz, in: blocks), c2.weight >= 0.18,
                  let c3 = sampleVoxel(gx + 1, gy + 1, gz, in: blocks), c3.weight >= 0.18,
                  let c4 = sampleVoxel(gx, gy, gz + 1, in: blocks), c4.weight >= 0.18,
                  let c5 = sampleVoxel(gx + 1, gy, gz + 1, in: blocks), c5.weight >= 0.18,
                  let c6 = sampleVoxel(gx, gy + 1, gz + 1, in: blocks), c6.weight >= 0.18,
                  let c7 = sampleVoxel(gx + 1, gy + 1, gz + 1, in: blocks), c7.weight >= 0.18 else {
              continue
            }

            let vals = [c0.tsdf, c1.tsdf, c2.tsdf, c3.tsdf, c4.tsdf, c5.tsdf, c6.tsdf, c7.tsdf]
            var hasNeg = false
            var hasPos = false
            for v in vals {
              if v < 0.0 { hasNeg = true } else { hasPos = true }
            }
            guard hasNeg && hasPos else { continue }

            let rgbs = [c0.rgb, c1.rgb, c2.rgb, c3.rgb, c4.rgb, c5.rgb, c6.rgb, c7.rgb]
            let corners = [
              voxelCenterWorld(gx, gy, gz),
              voxelCenterWorld(gx + 1, gy, gz),
              voxelCenterWorld(gx, gy + 1, gz),
              voxelCenterWorld(gx + 1, gy + 1, gz),
              voxelCenterWorld(gx, gy, gz + 1),
              voxelCenterWorld(gx + 1, gy, gz + 1),
              voxelCenterWorld(gx, gy + 1, gz + 1),
              voxelCenterWorld(gx + 1, gy + 1, gz + 1)
            ]

            var accPos = SIMD3<Float>(0, 0, 0)
            var accCol = SIMD3<Float>(0, 0, 0)
            var crossCount: Float = 0

            for (ia, ib) in edgePairs {
              let sA = vals[ia]
              let sB = vals[ib]
              if (sA < 0.0) != (sB < 0.0) {
                let denom = sA - sB
                let t = abs(denom) > 1e-6 ? max(0.02, min(0.98, sA / denom)) : 0.5
                accPos += corners[ia] * (1.0 - t) + corners[ib] * t
                accCol += rgbs[ia] * (1.0 - t) + rgbs[ib] * t
                crossCount += 1.0
              }
            }

            guard crossCount > 0 else { continue }
            let vertIdx = rawVerts.count
            rawVerts.append(accPos / crossCount)
            rawColors.append(accCol / crossCount)
            cellToVert[CellKey(gx: gx, gy: gy, gz: gz)] = vertIdx
          }
        }
      }
    }

    guard rawVerts.count >= 12 else { return nil }

    var rawIndices: [Int] = []
    rawIndices.reserveCapacity(rawVerts.count * 6)

    @inline(__always)
    func emitQuad(_ a: Int, _ b: Int, _ c: Int, _ d: Int) {
      let dAC = simd_distance_squared(rawVerts[a], rawVerts[c])
      let dBD = simd_distance_squared(rawVerts[b], rawVerts[d])
      if dAC <= dBD {
        rawIndices.append(a); rawIndices.append(b); rawIndices.append(c)
        rawIndices.append(a); rawIndices.append(c); rawIndices.append(d)
      } else {
        rawIndices.append(a); rawIndices.append(b); rawIndices.append(d)
        rawIndices.append(b); rawIndices.append(c); rawIndices.append(d)
      }
    }

    for bKey in activeBlockKeys {
      let baseGX = bKey.bx * blockDim
      let baseGY = bKey.by * blockDim
      let baseGZ = bKey.bz * blockDim

      for lz in 0..<8 {
        let gz = baseGZ + Int32(lz)
        for ly in 0..<8 {
          let gy = baseGY + Int32(ly)
          for lx in 0..<8 {
            let gx = baseGX + Int32(lx)
            guard let c0 = sampleVoxel(gx, gy, gz, in: blocks), c0.weight >= 0.18 else {
              continue
            }
            let s0 = c0.tsdf

            // +X edge: (gx, gy, gz) -> (gx+1, gy, gz)
            if let cx = sampleVoxel(gx + 1, gy, gz, in: blocks), cx.weight >= 0.18,
               (s0 < 0.0) != (cx.tsdf < 0.0),
               let v00 = cellToVert[CellKey(gx: gx, gy: gy - 1, gz: gz - 1)],
               let v10 = cellToVert[CellKey(gx: gx, gy: gy, gz: gz - 1)],
               let v11 = cellToVert[CellKey(gx: gx, gy: gy, gz: gz)],
               let v01 = cellToVert[CellKey(gx: gx, gy: gy - 1, gz: gz)] {
              if s0 < 0.0 {
                emitQuad(v00, v10, v11, v01)
              } else {
                emitQuad(v00, v01, v11, v10)
              }
            }

            // +Y edge: (gx, gy, gz) -> (gx, gy+1, gz)
            if let cy = sampleVoxel(gx, gy + 1, gz, in: blocks), cy.weight >= 0.18,
               (s0 < 0.0) != (cy.tsdf < 0.0),
               let v00 = cellToVert[CellKey(gx: gx - 1, gy: gy, gz: gz - 1)],
               let v10 = cellToVert[CellKey(gx: gx, gy: gy, gz: gz - 1)],
               let v11 = cellToVert[CellKey(gx: gx, gy: gy, gz: gz)],
               let v01 = cellToVert[CellKey(gx: gx - 1, gy: gy, gz: gz)] {
              if s0 < 0.0 {
                emitQuad(v00, v01, v11, v10)
              } else {
                emitQuad(v00, v10, v11, v01)
              }
            }

            // +Z edge: (gx, gy, gz) -> (gx, gy, gz+1)
            if let cz = sampleVoxel(gx, gy, gz + 1, in: blocks), cz.weight >= 0.18,
               (s0 < 0.0) != (cz.tsdf < 0.0),
               let v00 = cellToVert[CellKey(gx: gx - 1, gy: gy - 1, gz: gz)],
               let v10 = cellToVert[CellKey(gx: gx, gy: gy - 1, gz: gz)],
               let v11 = cellToVert[CellKey(gx: gx, gy: gy, gz: gz)],
               let v01 = cellToVert[CellKey(gx: gx - 1, gy: gy, gz: gz)] {
              if s0 < 0.0 {
                emitQuad(v00, v10, v11, v01)
              } else {
                emitQuad(v00, v01, v11, v10)
              }
            }
          }
        }
      }
    }

    // Step E1: Clip exterior fragments > 0.24 m outside RoomPlan polygon unless several views agree on them,
    // then island pruning & vertex compaction
    let outsideViews = countViewsOutsidePolygon(inputs: inputs, polygon: polygon, walls: walls)
    var clippedIndices: [Int] = []
    clippedIndices.reserveCapacity(rawIndices.count)
    var triIdx = 0
    while triIdx + 2 < rawIndices.count {
      let a = rawIndices[triIdx]
      let b = rawIndices[triIdx + 1]
      let c = rawIndices[triIdx + 2]
      let pA = rawVerts[a]
      let pB = rawVerts[b]
      let pC = rawVerts[c]
      let mx = (pA.x + pB.x + pC.x) / Float(3.0)
      let mz = (pA.z + pB.z + pC.z) / Float(3.0)
      let mp = SIMD2<Float>(mx, mz)
      var keep = pointInsidePolygon2D(mp, polygon: polygon)
      if !keep {
        let wallDist = minWallDistance2D(mp, walls: walls)
        if wallDist <= outsideClipM {
          keep = true
        } else if wallDist <= outsideKeepM {
          let my = (pA.y + pB.y + pC.y) / Float(3.0)
          let cell = outsideCellKey(SIMD3<Float>(mx, my, mz))
          keep = (outsideViews[cell] ?? 0) >= outsideKeepMinViews
        }
      }
      if keep {
        clippedIndices.append(a)
        clippedIndices.append(b)
        clippedIndices.append(c)
      }
      triIdx += 3
    }
    let cleanIndicesRaw = removeSmallIslands(
      indices: clippedIndices,
      vertices: rawVerts,
      walls: walls,
      floorY: floorY,
      ceilingY: ceilingY,
      minTriangles: 36
    )
    guard cleanIndicesRaw.count >= 30 else { return nil }

    var remap = [Int](repeating: -1, count: rawVerts.count)
    var vertices: [SIMD3<Float>] = []
    var colors: [SIMD3<Float>] = []
    var indices: [Int] = []
    vertices.reserveCapacity(rawVerts.count)
    colors.reserveCapacity(rawVerts.count)
    indices.reserveCapacity(cleanIndicesRaw.count)

    for oldIdx in cleanIndicesRaw {
      var mapped = remap[oldIdx]
      if mapped < 0 {
        mapped = vertices.count
        remap[oldIdx] = mapped
        vertices.append(rawVerts[oldIdx])
        colors.append(rawColors[oldIdx])
      }
      indices.append(mapped)
    }

    let vCount = vertices.count
    let triCount = indices.count / 3
    guard vCount >= 3, triCount >= 10 else { return nil }

    // Step E2: Detect boundary vertices & apply feature-preserving bilateral mesh denoising + gentle Taubin pass
    var edgeTriCount: [UInt64: Int] = [:]
    edgeTriCount.reserveCapacity(triCount * 2)
    var neighbors = [Set<Int>](repeating: [], count: vCount)
    var vertToTris = [[Int]](repeating: [], count: vCount)

    @inline(__always)
    func edgeKey(_ a: Int, _ b: Int) -> UInt64 {
      let lo = UInt32(min(a, b))
      let hi = UInt32(max(a, b))
      return (UInt64(lo) << 32) | UInt64(hi)
    }

    for t in 0..<triCount {
      let base = t * 3
      let a = indices[base]
      let b = indices[base + 1]
      let c = indices[base + 2]
      edgeTriCount[edgeKey(a, b), default: 0] += 1
      edgeTriCount[edgeKey(b, c), default: 0] += 1
      edgeTriCount[edgeKey(c, a), default: 0] += 1
      neighbors[a].insert(b); neighbors[a].insert(c)
      neighbors[b].insert(a); neighbors[b].insert(c)
      neighbors[c].insert(a); neighbors[c].insert(b)
      vertToTris[a].append(t)
      vertToTris[b].append(t)
      vertToTris[c].append(t)
    }

    var isBoundary = [Bool](repeating: false, count: vCount)
    var boundaryNeighbors = [[Int]](repeating: [], count: vCount)
    for (ek, count) in edgeTriCount where count == 1 {
      let a = Int(ek >> 32)
      let b = Int(ek & 0xFFFFFFFF)
      if a < vCount && b < vCount {
        isBoundary[a] = true
        isBoundary[b] = true
        boundaryNeighbors[a].append(b)
        boundaryNeighbors[b].append(a)
      }
    }

    // Bilateral face-normal filtering (3 passes, preserves sharp edges while smoothing waviness)
    var triNormals = [SIMD3<Float>](repeating: SIMD3<Float>(0, 1, 0), count: triCount)
    var triAreas = [Float](repeating: 0.001, count: triCount)
    var triCentroids = [SIMD3<Float>](repeating: .zero, count: triCount)
    for t in 0..<triCount {
      let base = t * 3
      let p0 = vertices[indices[base]]
      let p1 = vertices[indices[base + 1]]
      let p2 = vertices[indices[base + 2]]
      let rawN = simd_cross(p1 - p0, p2 - p0)
      let len = simd_length(rawN)
      triNormals[t] = len > 1e-6 ? (rawN / len) : SIMD3<Float>(0, 1, 0)
      triAreas[t] = max(Float(1e-6), len * Float(0.5))
      triCentroids[t] = (p0 + p1 + p2) * (1.0 / 3.0)
    }

    var filteredNormals = triNormals
    let sigmaN: Float = 0.10
    let invTwoSigmaSq: Float = -0.5 / (sigmaN * sigmaN)
    for _ in 0..<3 {
      var nextNormals = filteredNormals
      for t in 0..<triCount {
        let nT = filteredNormals[t]
        var acc = nT * triAreas[t]
        let base = t * 3
        for k in 0..<3 {
          let v = indices[base + k]
          for nb in vertToTris[v] where nb != t {
            let d = max(Float(-1.0), min(Float(1.0), simd_dot(nT, filteredNormals[nb])))
            let diff = Float(1.0) - d
            let w = triAreas[nb] * exp(invTwoSigmaSq * diff * diff)
            acc += filteredNormals[nb] * w
          }
        }
        let accLen = simd_length(acc)
        nextNormals[t] = accLen > 1e-6 ? (acc / accLen) : nT
      }
      filteredNormals = nextNormals
    }

    // Normal-guided vertex position updates on non-boundary vertices (3 passes)
    for _ in 0..<3 {
      for t in 0..<triCount {
        let base = t * 3
        triCentroids[t] = (vertices[indices[base]] + vertices[indices[base + 1]] + vertices[indices[base + 2]]) * (1.0 / 3.0)
      }
      var nextVerts = vertices
      for v in 0..<vCount where !isBoundary[v] {
        let inc = vertToTris[v]
        guard !inc.isEmpty else { continue }
        var acc = SIMD3<Float>(0, 0, 0)
        var wSum: Float = 0
        let pv = vertices[v]
        for t in inc {
          let n = filteredNormals[t]
          let a = triAreas[t]
          acc += n * (simd_dot(n, triCentroids[t] - pv) * a)
          wSum += a
        }
        guard wSum > 1e-7 else { continue }
        var stepVec = (acc / wSum) * 0.70
        let stepLen = simd_length(stepVec)
        if stepLen > 0.025 {
          stepVec *= (0.025 / stepLen)
        }
        nextVerts[v] = pv + stepVec
      }
      vertices = nextVerts
    }

    func taubinPass(factor: Float) {
      var nextVerts = vertices
      for v in 0..<vCount where !isBoundary[v] {
        let nbSet = neighbors[v]
        guard !nbSet.isEmpty else { continue }
        var avg = SIMD3<Float>(0, 0, 0)
        for nb in nbSet {
          avg += vertices[nb]
        }
        avg /= Float(nbSet.count)
        nextVerts[v] = vertices[v] + (avg - vertices[v]) * factor
      }
      vertices = nextVerts
    }

    taubinPass(factor: 0.25)
    taubinPass(factor: -0.26)

    func computeUnitNormals() -> [SIMD3<Float>] {
      let vc = vertices.count
      let tc = indices.count / 3
      var nOut = [SIMD3<Float>](repeating: .zero, count: vc)
      for t in 0..<tc {
        let base = t * 3
        let i0 = indices[base]
        let i1 = indices[base + 1]
        let i2 = indices[base + 2]
        let fn = simd_cross(vertices[i1] - vertices[i0], vertices[i2] - vertices[i0])
        nOut[i0] += fn
        nOut[i1] += fn
        nOut[i2] += fn
      }
      for v in 0..<vc {
        let len = simd_length(nOut[v])
        nOut[v] = len > 1e-6 ? (nOut[v] / len) : SIMD3<Float>(0, 1, 0)
      }
      return nOut
    }

    // Step E2b: Post-extraction deterministic planar regularization (floor, multi-level ceiling, scanned walls, corner creases)
    do {
      @inline(__always)
      func smoothFalloff(_ x: Float, _ fullBelow: Float, _ zeroAbove: Float) -> Float {
        if x <= fullBelow { return 1.0 }
        if x >= zeroAbove { return 0.0 }
        let t = (x - fullBelow) / max(Float(1e-5), zeroAbove - fullBelow)
        return 1.0 - t * t * (3.0 - 2.0 * t)
      }

      let snapNormals = computeUnitNormals()
      var hasWallFace = [Bool](repeating: false, count: vCount)
      var hasCeilFace = [Bool](repeating: false, count: vCount)
      var hasFloorFace = [Bool](repeating: false, count: vCount)
      for t in 0..<triCount {
        let base = t * 3
        let va = indices[base], vb = indices[base + 1], vc = indices[base + 2]
        let fn = simd_cross(vertices[vb] - vertices[va], vertices[vc] - vertices[va])
        let fLen = simd_length(fn)
        guard fLen > 1e-6 else { continue }
        let ny = fn.y / fLen
        if abs(ny) < 0.40 {
          hasWallFace[va] = true; hasWallFace[vb] = true; hasWallFace[vc] = true
        } else if ny < -0.55 {
          hasCeilFace[va] = true; hasCeilFace[vb] = true; hasCeilFace[vc] = true
        } else if ny > 0.55 {
          hasFloorFace[va] = true; hasFloorFace[vb] = true; hasFloorFace[vc] = true
        }
      }

      // Fit Floor Plane
      var floorYSamples: [Float] = []
      floorYSamples.reserveCapacity(vCount / 6)
      for v in 0..<vCount {
        let py = vertices[v].y
        if abs(py - floorY) <= 0.14 && snapNormals[v].y > 0.80 {
          floorYSamples.append(py)
        }
      }
      floorYSamples.sort()
      let yFloorFit: Float = floorYSamples.count >= 40
        ? floorYSamples[floorYSamples.count / 2]
        : floorY

      // Fit up to 2 Horizontal Ceiling Planes (preserves coffered / multi-height ceilings)
      var ceilYSamples: [Float] = []
      ceilYSamples.reserveCapacity(vCount / 6)
      var ceilBuckets: [Int: Int] = [:]
      for v in 0..<vCount {
        let py = vertices[v].y
        if py >= ceilingY - 0.55 && py <= ceilingY + 0.55 && snapNormals[v].y < -0.80 {
          ceilYSamples.append(py)
          let bk = Int(round(py / Float(0.05)))
          ceilBuckets[bk, default: 0] += 1
        }
      }
      let sortedCeilBuckets = ceilBuckets.sorted { $0.value > $1.value }
      var ceilPeaks: [Float] = []
      for (bk, cnt) in sortedCeilBuckets {
        guard cnt >= 60 && ceilPeaks.count < 2 else { continue }
        let y0 = Float(bk) * Float(0.05)
        if ceilPeaks.contains(where: { abs($0 - y0) < 0.16 }) { continue }
        var localY = ceilYSamples.filter { abs($0 - y0) <= 0.08 }
        if localY.count >= 40 {
          localY.sort()
          ceilPeaks.append(localY[localY.count / 2])
        }
      }

      // Discover & Refine Vertical Wall Planes directly from scanned vertices
      struct WallCand2D {
        let px: Float
        let pz: Float
        let nx2: Float
        let nz2: Float
      }
      var wallCands: [WallCand2D] = []
      wallCands.reserveCapacity(vCount / 3)
      var azHist = [Int](repeating: 0, count: 72)
      let radToDeg = Float(180.0 / Double.pi)
      for v in 0..<vCount {
        let p = vertices[v]
        guard p.y >= floorY + 0.28 && p.y <= ceilingY - 0.16 else { continue }
        let n = snapNormals[v]
        guard abs(n.y) < 0.35 else { continue }
        let n2Len = hypot(n.x, n.z)
        guard n2Len >= 0.90 else { continue }
        let nx2 = n.x / n2Len
        let nz2 = n.z / n2Len
        wallCands.append(WallCand2D(px: p.x, pz: p.z, nx2: nx2, nz2: nz2))
        var ang = atan2(nz2, nx2) * radToDeg
        if ang < 0 { ang += 360.0 }
        let bin = min(71, max(0, Int(floor(ang / 5.0))))
        azHist[bin] += 1
      }

      var candDirs: [(Float, Float)] = []
      func addCandDir(_ nx: Float, _ nz: Float) {
        let len = hypot(nx, nz)
        guard len > 1e-6 else { return }
        let ux = nx / len, uz = nz / len
        if candDirs.contains(where: { $0.0 * ux + $0.1 * uz > 0.992 }) { return }
        candDirs.append((ux, uz))
      }
      for w in walls {
        addCandDir(w.inwardNormal.x, w.inwardNormal.y)
        addCandDir(-w.inwardNormal.x, -w.inwardNormal.y)
      }
      let azBins = (0..<72).map { ($0, azHist[$0]) }.sorted { $0.1 > $1.1 }
      var azPicked = 0
      let stepRad = Float(5.0 * Double.pi / 180.0)
      for (bin, cnt) in azBins {
        if cnt < 50 || azPicked >= 8 { break }
        let rad = (Float(bin) + 0.5) * stepRad
        let ux = cos(rad), uz = sin(rad)
        if candDirs.contains(where: { $0.0 * ux + $0.1 * uz > 0.966 }) { continue }
        addCandDir(ux, uz)
        azPicked += 1
      }

      struct RefinedWallPlane {
        let nx: Float
        let nz: Float
        let d: Float
        let inliers: Int
      }
      let fitStride = max(1, wallCands.count / 12000)
      var fitWallCands: [WallCand2D] = []
      if fitStride > 1 {
        fitWallCands.reserveCapacity((wallCands.count + fitStride - 1) / fitStride)
        var wi = 0
        while wi < wallCands.count {
          fitWallCands.append(wallCands[wi])
          wi += fitStride
        }
      } else {
        fitWallCands = wallCands
      }
      let minBinCnt = max(25, 80 / fitStride)
      let minInlierCnt = max(20, 70 / fitStride)

      var refinedWalls: [RefinedWallPlane] = []
      for (nx0, nz0) in candDirs {
        var dBins: [Int: Int] = [:]
        for wc in fitWallCands {
          if wc.nx2 * nx0 + wc.nz2 * nz0 < 0.88 { continue }
          let bk = Int(round((wc.px * nx0 + wc.pz * nz0) / Float(0.06)))
          dBins[bk, default: 0] += 1
        }
        let sortedDBins = dBins.sorted { $0.value > $1.value }
        var pickedOffsets: [Float] = []
        for (bk, cnt) in sortedDBins {
          if cnt < minBinCnt { break }
          let dInit = Float(bk) * Float(0.06)
          if pickedOffsets.contains(where: { abs($0 - dInit) < 0.35 }) { continue }
          pickedOffsets.append(dInit)

          var nxCur = nx0, nzCur = nz0, dCur = dInit
          var inlierCount = 0
          for _ in 0..<2 {
            var wSum: Float = 0, mx: Float = 0, mz: Float = 0
            var act: [(px: Float, pz: Float, w: Float)] = []
            for wc in fitWallCands {
              let dotN = wc.nx2 * nxCur + wc.nz2 * nzCur
              guard dotN >= 0.88 else { continue }
              let sd = wc.px * nxCur + wc.pz * nzCur - dCur
              let absSd = abs(sd)
              guard absSd <= 0.08 else { continue }
              let huber: Float = absSd <= 0.03 ? 1.0 : Float(0.03) / absSd
              let w = dotN * huber
              mx += wc.px * w; mz += wc.pz * w; wSum += w
              act.append((px: wc.px, pz: wc.pz, w: w))
            }
            inlierCount = act.count
            guard inlierCount >= minInlierCnt && wSum > 1e-6 else { break }
            mx /= wSum; mz /= wSum

            var sxx: Float = 0, sxz: Float = 0, szz: Float = 0
            for item in act {
              let dx = item.px - mx, dz = item.pz - mz
              sxx += item.w * dx * dx
              sxz += item.w * dx * dz
              szz += item.w * dz * dz
            }
            let trace = sxx + szz
            let disc = hypot(sxx - szz, 2.0 * sxz)
            let lMin = 0.5 * (trace - disc)
            var enx = szz - lMin, enz = -sxz
            if hypot(enx, enz) < hypot(-sxz, sxx - lMin) {
              enx = -sxz; enz = sxx - lMin
            }
            let eLen = hypot(enx, enz)
            if eLen > 1e-8 {
              enx /= eLen; enz /= eLen
              if enx * nx0 + enz * nz0 < 0 { enx = -enx; enz = -enz }
              nxCur = enx; nzCur = enz
            }
            var dSum: Float = 0
            for item in act {
              dSum += (item.px * nxCur + item.pz * nzCur) * item.w
            }
            dCur = dSum / wSum
          }

          if inlierCount >= minInlierCnt {
            var merged = false
            for ri in 0..<refinedWalls.count {
              let rw = refinedWalls[ri]
              if rw.nx * nxCur + rw.nz * nzCur > 0.985 && abs(rw.d - dCur) < 0.18 {
                if inlierCount > rw.inliers {
                  refinedWalls[ri] = RefinedWallPlane(nx: nxCur, nz: nzCur, d: dCur, inliers: inlierCount)
                }
                merged = true
                break
              }
            }
            if !merged {
              refinedWalls.append(RefinedWallPlane(nx: nxCur, nz: nzCur, d: dCur, inliers: inlierCount))
            }
          }
        }
      }

      // Smooth, falloff-gated vertex projection onto fitted floor, ceilings, walls & corner intersections
      var snappedToCeil = [Bool](repeating: false, count: vCount)
      var nextVerts = vertices
      for v in 0..<vCount where !isBoundary[v] {
        let p = vertices[v]
        let n = snapNormals[v]
        let isWallCeil = hasWallFace[v] && hasCeilFace[v]
        let isWallFloor = hasWallFace[v] && hasFloorFace[v]
        let isCreaseCorner = isWallCeil || isWallFloor

        if (n.y > 0.80 || isWallFloor) && abs(p.y - yFloorFit) <= 0.075 {
          let dFloor = abs(p.y - yFloorFit)
          let wDist = smoothFalloff(dFloor, 0.04, 0.075)
          let wNorm: Float = isWallFloor ? 0.85 : max(Float(0.0), min(Float(1.0), (n.y - Float(0.80)) / Float(0.12))) * 0.85
          let dy = max(Float(-0.045), min(Float(0.045), (yFloorFit - p.y) * wDist * wNorm))
          nextVerts[v].y += dy
        }

        if (n.y < -0.80 || isWallCeil), !ceilPeaks.isEmpty {
          var bestCeil = ceilPeaks[0]
          var bestCd = abs(p.y - ceilPeaks[0])
          for ci in 1..<ceilPeaks.count {
            let cd = abs(p.y - ceilPeaks[ci])
            if cd < bestCd { bestCd = cd; bestCeil = ceilPeaks[ci] }
          }
          if bestCd <= 0.085 {
            let wDist = smoothFalloff(bestCd, 0.045, 0.085)
            let wNorm: Float = isWallCeil ? 0.85 : max(Float(0.0), min(Float(1.0), (-n.y - Float(0.80)) / Float(0.12))) * 0.85
            let dy = max(Float(-0.045), min(Float(0.045), (bestCeil - p.y) * wDist * wNorm))
            nextVerts[v].y += dy
            snappedToCeil[v] = true
          }
        }

        let nXZ = hypot(n.x, n.z)
        if nXZ > 0.35 && !refinedWalls.isEmpty {
          let hx = n.x / nXZ, hz = n.z / nXZ
          let minDot: Float = isCreaseCorner ? 0.65 : 0.82
          let maxSd: Float = isCreaseCorner ? 0.085 : 0.075
          var bestWall: RefinedWallPlane? = nil
          var bestAbsSd = maxSd
          var bestSd: Float = 0
          var bestDot: Float = 0
          for rw in refinedWalls {
            let dotH = hx * rw.nx + hz * rw.nz
            guard dotH >= minDot else { continue }
            let sd = p.x * rw.nx + p.z * rw.nz - rw.d
            let absSd = abs(sd)
            if absSd <= bestAbsSd {
              bestAbsSd = absSd; bestSd = sd; bestWall = rw; bestDot = dotH
            }
          }
          if let rw = bestWall {
            let wDist = smoothFalloff(bestAbsSd, 0.04, maxSd)
            let wNorm: Float = isCreaseCorner ? 0.85 : max(Float(0.0), min(Float(1.0), (bestDot - Float(0.82)) / Float(0.12))) * 0.85
            let shift = max(Float(-0.045), min(Float(0.045), -bestSd * wDist * wNorm))
            nextVerts[v].x += rw.nx * shift
            nextVerts[v].z += rw.nz * shift
          }
        }
      }
      vertices = nextVerts

      // Gentle residual tangential Y smoothing only on corner creases outside fitted ceiling peaks
      var nextCrease = vertices
      for v in 0..<vCount where !isBoundary[v] && !snappedToCeil[v] && hasWallFace[v] && hasCeilFace[v] {
        let py = vertices[v].y
        guard py >= ceilingY - 0.24 && py <= ceilingY + 0.10 else { continue }
        var sumY = py
        var cntY = 1
        for nb in neighbors[v] where hasWallFace[nb] && hasCeilFace[nb] {
          sumY += vertices[nb].y
          cntY += 1
        }
        if cntY > 1 {
          let dy = max(Float(-0.015), min(Float(0.015), sumY / Float(cntY) - py))
          nextCrease[v].y = py + dy
        }
      }
      vertices = nextCrease
    }

    let preNormals = computeUnitNormals()
    for _ in 0..<2 {
      var nextVerts = vertices
      for v in 0..<vCount where isBoundary[v] && boundaryNeighbors[v].count == 2 {
        let b0 = boundaryNeighbors[v][0]
        let b1 = boundaryNeighbors[v][1]
        let rawDelta = (vertices[b0] + vertices[b1]) * 0.5 - vertices[v]
        let n = preNormals[v]
        var tanDelta = rawDelta - n * simd_dot(rawDelta, n)
        let dLen = simd_length(tanDelta)
        if dLen > 0.035 {
          tanDelta *= (0.035 / dLen)
        }
        nextVerts[v] = vertices[v] + tanDelta * 0.35
      }
      vertices = nextVerts
    }

    // Step E3: Seal closed boundary loops & elevated blind spots via simple-cycle extraction
    func fillClosedMeshHoles(_ postNormals: [SIMD3<Float>]) {
      @inline(__always)
      func dirEdgeKey(_ a: Int, _ b: Int) -> UInt64 {
        return (UInt64(UInt32(a)) << 32) | UInt64(UInt32(b))
      }

      let baseVertCount = vertices.count
      let tc = indices.count / 3
      var dirSet = Set<UInt64>()
      dirSet.reserveCapacity(tc * 3)
      for t in 0..<tc {
        let base = t * 3
        let a = indices[base]
        let b = indices[base + 1]
        let c = indices[base + 2]
        dirSet.insert(dirEdgeKey(a, b))
        dirSet.insert(dirEdgeKey(b, c))
        dirSet.insert(dirEdgeKey(c, a))
      }

      var boundaryNext: [Int: [Int]] = [:]
      for t in 0..<tc {
        let base = t * 3
        let vsTri = [indices[base], indices[base + 1], indices[base + 2]]
        for e in 0..<3 {
          let a = vsTri[e]
          let b = vsTri[(e + 1) % 3]
          if !dirSet.contains(dirEdgeKey(b, a)) {
            boundaryNext[a, default: []].append(b)
          }
        }
      }

      var usedEdges = Set<UInt64>()
      var extraVerts: [SIMD3<Float>] = []
      var extraColors: [SIMD3<Float>] = []
      var extraIndices: [Int] = []
      var nextVertIdx = baseVertCount

      @inline(__always)
      func getPos(_ idx: Int) -> SIMD3<Float> {
        return idx < baseVertCount ? vertices[idx] : extraVerts[idx - baseVertCount]
      }

      for (startA, outs) in boundaryNext {
        for firstB in outs {
          let firstKey = dirEdgeKey(startA, firstB)
          if usedEdges.contains(firstKey) { continue }

          var walkPath: [Int] = [startA]
          var posInWalk: [Int: Int] = [startA: 0]
          var cur = firstB
          var prev = startA
          var loop: [Int]? = nil
          let maxWalk = 360

          while walkPath.count < maxWalk {
            if let cycStart = posInWalk[cur] {
              loop = Array(walkPath[cycStart..<walkPath.count])
              break
            }
            posInWalk[cur] = walkPath.count
            walkPath.append(cur)
            guard let nextCandidates = boundaryNext[cur], !nextCandidates.isEmpty else { break }
            var picked = -1
            var unusedCands: [Int] = []
            for cand in nextCandidates {
              if !usedEdges.contains(dirEdgeKey(cur, cand)) && cand != prev {
                unusedCands.append(cand)
              }
            }
            if unusedCands.count == 1 {
              picked = unusedCands[0]
            } else if unusedCands.count > 1 {
              if let closingCand = unusedCands.first(where: { posInWalk[$0] != nil }) {
                picked = closingCand
              } else {
                let inVec = vertices[cur] - vertices[prev]
                let inLen = simd_length(inVec)
                let inDir = inLen > 1e-6 ? (inVec / inLen) : SIMD3<Float>(1, 0, 0)
                var bestDot: Float = -2.0
                for cand in unusedCands {
                  let outVec = vertices[cand] - vertices[cur]
                  let outLen = simd_length(outVec)
                  let outDir = outLen > 1e-6 ? (outVec / outLen) : SIMD3<Float>(1, 0, 0)
                  let d = simd_dot(outDir, inDir)
                  if d > bestDot {
                    bestDot = d
                    picked = cand
                  }
                }
              }
            }
            if picked < 0 { break }
            prev = cur
            cur = picked
          }

          usedEdges.insert(firstKey)
          guard let cycle = loop else { continue }
          let m = cycle.count
          for i in 0..<m {
            usedEdges.insert(dirEdgeKey(cycle[i], cycle[(i + 1) % m]))
          }
          guard m >= 3 && m <= 260 else { continue }

          var perim: Float = 0.0
          var minP = SIMD3<Float>(repeating: Float.greatestFiniteMagnitude)
          var maxP = SIMD3<Float>(repeating: -Float.greatestFiniteMagnitude)
          var centroid = SIMD3<Float>.zero
          var meanColor = SIMD3<Float>.zero
          var avgNorm = SIMD3<Float>.zero

          for i in 0..<m {
            let vi = cycle[i]
            let vj = cycle[(i + 1) % m]
            let p = vertices[vi]
            let q = vertices[vj]
            perim += simd_length(q - p)
            minP = simd_min(minP, p)
            maxP = simd_max(maxP, p)
            centroid += p
            meanColor += colors[vi]
            avgNorm += postNormals[vi]
          }

          let spanVec = maxP - minP
          let bboxSpan = max(spanVec.x, max(spanVec.y, spanVec.z))
          let isGeneralHole = perim <= 4.5 && bboxSpan <= 1.6
          let isElevatedBlindSpot = minP.y > floorY + 0.15 && perim <= 7.0 && bboxSpan <= 2.0
          let isFloorHole = maxP.y <= floorY + 0.65 && perim <= 6.0 && bboxSpan <= 1.8
          guard isGeneralHole || isElevatedBlindSpot || isFloorHole else { continue }

          let normLen = simd_length(avgNorm)
          guard normLen >= 1e-4 else { continue }
          let unitAvgNorm = avgNorm / normLen
          let invM = 1.0 / Float(m)
          centroid *= invM
          meanColor *= invM

          func emitCapOriented(_ rawTris: [(Int, Int, Int)]) {
            var sumArea = SIMD3<Float>.zero
            for (a, b, c) in rawTris {
              let pa = getPos(a)
              let pb = getPos(b)
              let pc = getPos(c)
              sumArea += simd_cross(pb - pa, pc - pa)
            }
            let flip = simd_dot(sumArea, unitAvgNorm) < 0.0
            for (a, b, c) in rawTris {
              if flip {
                extraIndices.append(a)
                extraIndices.append(c)
                extraIndices.append(b)
              } else {
                extraIndices.append(a)
                extraIndices.append(b)
                extraIndices.append(c)
              }
            }
          }

          if m == 3 {
            emitCapOriented([(cycle[2], cycle[1], cycle[0])])
            continue
          }

          if m < 10 {
            let cIdx = nextVertIdx
            nextVertIdx += 1
            extraVerts.append(centroid)
            extraColors.append(meanColor)
            var rawTris: [(Int, Int, Int)] = []
            rawTris.reserveCapacity(m)
            for i in 0..<m {
              rawTris.append((cIdx, cycle[(i + 1) % m], cycle[i]))
            }
            emitCapOriented(rawTris)
            continue
          }

          // 2-ring Laplacian-smoothed patch (position + RGB) for larger holes & elevated blind spots
          let cIdx = nextVertIdx
          nextVertIdx += 1
          extraVerts.append(centroid)
          extraColors.append(meanColor)

          let ringStartIdx = nextVertIdx
          var ringPos = [SIMD3<Double>](repeating: .zero, count: m)
          var ringCol = [SIMD3<Double>](repeating: .zero, count: m)
          let cD = SIMD3<Double>(Double(centroid.x), Double(centroid.y), Double(centroid.z))
          let colD = SIMD3<Double>(Double(meanColor.x), Double(meanColor.y), Double(meanColor.z))
          for i in 0..<m {
            let bp = vertices[cycle[i]]
            let bc = colors[cycle[i]]
            ringPos[i] = 0.5 * (SIMD3<Double>(Double(bp.x), Double(bp.y), Double(bp.z)) + cD)
            ringCol[i] = 0.5 * (SIMD3<Double>(Double(bc.x), Double(bc.y), Double(bc.z)) + colD)
            nextVertIdx += 1
          }

          var scPos = cD
          var scCol = colD
          for _ in 0..<6 {
            var nextRing = ringPos
            var nextRingCol = ringCol
            var ncPos = SIMD3<Double>.zero
            var ncCol = SIMD3<Double>.zero
            for i in 0..<m {
              let prevI = (i - 1 + m) % m
              let nextI = (i + 1) % m
              let bp = vertices[cycle[i]]
              let bc = colors[cycle[i]]
              let bpD = SIMD3<Double>(Double(bp.x), Double(bp.y), Double(bp.z))
              let bcD = SIMD3<Double>(Double(bc.x), Double(bc.y), Double(bc.z))
              nextRing[i] = (ringPos[prevI] + ringPos[nextI] + bpD + scPos) * 0.25
              nextRingCol[i] = (ringCol[prevI] + ringCol[nextI] + bcD + scCol) * 0.25
              ncPos += nextRing[i]
              ncCol += nextRingCol[i]
            }
            ringPos = nextRing
            ringCol = nextRingCol
            scPos = ncPos / Double(m)
            scCol = ncCol / Double(m)
          }

          extraVerts[cIdx - baseVertCount] = SIMD3<Float>(Float(scPos.x), Float(scPos.y), Float(scPos.z))
          extraColors[cIdx - baseVertCount] = SIMD3<Float>(Float(scCol.x), Float(scCol.y), Float(scCol.z))
          for i in 0..<m {
            extraVerts.append(SIMD3<Float>(Float(ringPos[i].x), Float(ringPos[i].y), Float(ringPos[i].z)))
            extraColors.append(SIMD3<Float>(Float(ringCol[i].x), Float(ringCol[i].y), Float(ringCol[i].z)))
          }

          var rawTris: [(Int, Int, Int)] = []
          rawTris.reserveCapacity(m * 3)
          for i in 0..<m {
            let iNext = (i + 1) % m
            let b0 = cycle[i]
            let b1 = cycle[iNext]
            let r0 = ringStartIdx + i
            let r1 = ringStartIdx + iNext
            rawTris.append((b1, b0, r0))
            rawTris.append((b1, r0, r1))
            rawTris.append((r1, r0, cIdx))
          }
          emitCapOriented(rawTris)
        }
      }

      if !extraIndices.isEmpty {
        vertices.append(contentsOf: extraVerts)
        colors.append(contentsOf: extraColors)
        indices.append(contentsOf: extraIndices)
      }
    }

    fillClosedMeshHoles(computeUnitNormals())

    // Step E4: Recompute smooth area-weighted vertex normals
    let normals = computeUnitNormals()

    return FusedSurfaceMesh(
      vertices: vertices,
      normals: normals,
      colors: colors,
      indices: indices
    )
  }
}
