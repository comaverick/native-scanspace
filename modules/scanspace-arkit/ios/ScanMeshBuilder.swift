import Foundation
import UIKit
import CoreVideo
import CoreGraphics
import simd

struct CapturedDepthKeyframe {
  let jpegData: Data
  let texWidth: Int
  let texHeight: Int
  let gridCols: Int
  let gridRows: Int
  let worldPoints: [SIMD3<Float>]
  let worldNormals: [SIMD3<Float>]
  let depths: [Float]
  let rgbGrid: [SIMD3<Float>]
  let uvGrid: [SIMD2<Float>]
  let cameraPos: SIMD3<Float>
  let cameraFwd: SIMD3<Float>
  let medianRelError: Float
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

final class ScanMeshBuilder {
  private var keyframes: [CapturedDepthKeyframe] = []
  private let maxKeyframes = 40

  var keyframeCount: Int {
    keyframes.count
  }

  func reset() {
    keyframes.removeAll()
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
    let cos18 = cos(Float(18.0 * .pi / 180.0))

    var minNewScore = Float.greatestFiniteMagnitude
    for kf in keyframes {
      let dist = simd_distance(camPos, kf.cameraPos)
      let dot = simd_dot(camFwd, kf.cameraFwd)
      if dist < 0.48 && dot > cos18 {
        return kf.medianRelError > 0.09
      }
      let pairScore = Self.viewPairDistance(posA: camPos, fwdA: camFwd, posB: kf.cameraPos, fwdB: kf.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if keyframes.count < maxKeyframes {
      return true
    }

    var minExistingPair = Float.greatestFiniteMagnitude
    for i in 0..<keyframes.count {
      for j in (i + 1)..<keyframes.count {
        let pairScore = Self.viewPairDistance(
          posA: keyframes[i].cameraPos,
          fwdA: keyframes[i].cameraFwd,
          posB: keyframes[j].cameraPos,
          fwdB: keyframes[j].cameraFwd
        )
        if pairScore < minExistingPair {
          minExistingPair = pairScore
        }
      }
    }
    return minNewScore > minExistingPair * 1.35
  }

  func addKeyframe(_ kf: CapturedDepthKeyframe) {
    let cos18 = cos(Float(18.0 * .pi / 180.0))
    var minNewScore = Float.greatestFiniteMagnitude
    for i in 0..<keyframes.count {
      let ex = keyframes[i]
      let dist = simd_distance(kf.cameraPos, ex.cameraPos)
      let dot = simd_dot(kf.cameraFwd, ex.cameraFwd)
      if dist < 0.48 && dot > cos18 {
        if kf.medianRelError < ex.medianRelError * 0.85 {
          keyframes[i] = kf
        }
        return
      }
      let pairScore = Self.viewPairDistance(posA: kf.cameraPos, fwdA: kf.cameraFwd, posB: ex.cameraPos, fwdB: ex.cameraFwd)
      if pairScore < minNewScore {
        minNewScore = pairScore
      }
    }

    if keyframes.count < maxKeyframes {
      keyframes.append(kf)
      return
    }

    var bestI = -1
    var bestJ = -1
    var minExistingPair = Float.greatestFiniteMagnitude
    for i in 0..<keyframes.count {
      for j in (i + 1)..<keyframes.count {
        let pairScore = Self.viewPairDistance(
          posA: keyframes[i].cameraPos,
          fwdA: keyframes[i].cameraFwd,
          posB: keyframes[j].cameraPos,
          fwdB: keyframes[j].cameraFwd
        )
        if pairScore < minExistingPair {
          minExistingPair = pairScore
          bestI = i
          bestJ = j
        }
      }
    }

    guard bestI >= 0 && bestJ >= 0 && minNewScore > minExistingPair * 1.20 else { return }
    let replaceIdx = keyframes[bestI].medianRelError >= keyframes[bestJ].medianRelError ? bestI : bestJ
    keyframes[replaceIdx] = kf
  }

  private static func smoothKeyframeGrid(
    _ kf: CapturedDepthKeyframe
  ) -> (points: [SIMD3<Float>], depths: [Float]) {
    let cols = kf.gridCols
    let rows = kf.gridRows
    let count = cols * rows
    guard count > 0, kf.depths.count == count, kf.worldPoints.count == count else {
      return (kf.worldPoints, kf.depths)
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
          guard z >= 0.42 && z <= 5.2 else { continue }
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
              if nz >= 0.42 && nz <= 5.2 && abs(nz - z) <= 0.11 * z {
                let weight: Float = (dr == 0 || dc == 0) ? 2.0 : 1.0
                accZ += nz * weight
                wSum += weight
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

    return (curPoints, curDepths)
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

  /// Aligns per-keyframe neural depth scale against the locked room floor & wall planes
  /// so overlapping keyframes agree within ~1-2 cm instead of creating double walls.
  private static func alignKeyframeDepthScale(
    _ kf: CapturedDepthKeyframe,
    points: [SIMD3<Float>],
    depths: [Float],
    walls: [WallSegment2D],
    floorY: Float,
    maxWallY: Float
  ) -> (points: [SIMD3<Float>], depths: [Float]) {
    let count = depths.count
    guard count > 0, points.count == count, kf.worldNormals.count == count else {
      return (points, depths)
    }

    var ratios: [Float] = []
    ratios.reserveCapacity(count / 2)
    let cam2 = SIMD2<Float>(kf.cameraPos.x, kf.cameraPos.z)
    let targetFloorDy = kf.cameraPos.y - floorY

    for i in 0..<count {
      let z = depths[i]
      guard z >= 0.42 && z <= 5.2 else { continue }
      let p = points[i]
      let n = kf.worldNormals[i]

      if n.y > 0.78 && abs(p.y - floorY) <= 0.28 {
        let dy = kf.cameraPos.y - p.y
        if dy > 0.35 && targetFloorDy > 0.35 {
          let r = targetFloorDy / dy
          if r >= 0.75 && r <= 1.30 {
            ratios.append(r)
          }
        }
        continue
      }

      guard abs(n.y) < 0.42 && p.y >= floorY + 0.25 && p.y <= maxWallY else { continue }
      let p2 = SIMD2<Float>(p.x, p.z)
      let n2 = SIMD2<Float>(n.x, n.z)
      var bestSignedDist: Float = 0
      var bestAbsDist: Float = 0.28
      var bestWallIdx = -1

      for wIdx in 0..<walls.count {
        let wall = walls[wIdx]
        guard simd_dot(n2, wall.inwardNormal) > 0.45 else { continue }
        let rel = p2 - wall.a
        let proj = simd_dot(rel, wall.dir)
        guard proj >= -0.08 && proj <= wall.len + 0.08 else { continue }
        let signedD = simd_dot(rel, wall.inwardNormal)
        let absD = abs(signedD)
        if absD <= bestAbsDist {
          bestAbsDist = absD
          bestSignedDist = signedD
          bestWallIdx = wIdx
        }
      }

      if bestWallIdx >= 0 {
        let wall = walls[bestWallIdx]
        let camSigned = simd_dot(cam2 - wall.a, wall.inwardNormal)
        let denom = camSigned - bestSignedDist
        if camSigned > 0.25 && denom > 0.25 {
          let r = camSigned / denom
          if r >= 0.75 && r <= 1.30 {
            ratios.append(r)
          }
        }
      }
    }

    guard ratios.count >= 20 else { return (points, depths) }
    ratios.sort()
    let medianRatio = ratios[ratios.count / 2]
    let scale = max(0.86, min(1.16, medianRatio))
    guard abs(scale - 1.0) > 0.004 else { return (points, depths) }

    var outPoints = points
    var outDepths = depths
    for i in 0..<count {
      let z = depths[i]
      guard z >= 0.42 && z <= 5.2 else { continue }
      outDepths[i] = z * scale
      outPoints[i] = kf.cameraPos + (points[i] - kf.cameraPos) * scale
    }
    return (outPoints, outDepths)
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

  /// Applies 1 lightweight Laplacian smoothing pass to ease sawtooth mesh silhouettes without shifting UVs.
  private static func smoothMeshVertices(
    positions: [SIMD3<Float>],
    rawIndices: [Int],
    alpha: Float = 0.35
  ) -> [SIMD3<Float>] {
    let vertCount = positions.count
    let triCount = rawIndices.count / 3
    guard vertCount > 0, triCount > 0 else { return positions }

    var sumPos = [SIMD3<Float>](repeating: .zero, count: vertCount)
    var counts = [Int](repeating: 0, count: vertCount)
    var isUsed = [Bool](repeating: false, count: vertCount)

    func accEdge(_ a: Int, _ b: Int) {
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

    var out = positions
    for v in 0..<vertCount where isUsed[v] && counts[v] > 0 {
      let avg = sumPos[v] / Float(counts[v])
      out[v] = positions[v] * (1.0 - alpha) + avg * alpha
    }
    return out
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

    let maxWallY = floorY + Float(ceilingHeight) + 0.15

    // Step 0: Smooth depth grids & align per-keyframe scale against room floor/walls
    let smoothedGrids = keyframes.map { kf -> (points: [SIMD3<Float>], depths: [Float]) in
      let sm = Self.smoothKeyframeGrid(kf)
      return Self.alignKeyframeDepthScale(
        kf,
        points: sm.points,
        depths: sm.depths,
        walls: walls,
        floorY: floorY,
        maxWallY: maxWallY
      )
    }

    // Step A: Per-wall dominant base paint RGB & luma (median over wall-plane pixels)
    var wallRSamples = [[Float]](repeating: [], count: walls.count)
    var wallGSamples = [[Float]](repeating: [], count: walls.count)
    var wallBSamples = [[Float]](repeating: [], count: walls.count)

    for (kIdx, kf) in keyframes.enumerated() {
      let sPoints = smoothedGrids[kIdx].points
      let sDepths = smoothedGrids[kIdx].depths
      let count = sDepths.count
      for i in 0..<count {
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

    // Stage 1: Prepare per-keyframe wall/floor masks and run geometric filtering BEFORE voting
    // so culled frames can never win a patch and leave rectangular black holes.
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
    stagedKeyframes.reserveCapacity(keyframes.count)

    for (kIdx, kf) in keyframes.enumerated() {
      let cols = kf.gridCols
      let rows = kf.gridRows
      let sDepths = smoothedGrids[kIdx].depths
      let sPoints = smoothedGrids[kIdx].points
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

      for i in 0..<count {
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

            // Flatten gently ONLY paintable wall surface vertices (never curtains or wall art)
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

        // Preserve real scanned floor geometry tagged with vertWallIdx = -2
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

      // 2 passes of 3x3 neighbor smoothing across same surface category at matching depth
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
        let z0 = sDepths[i0], z1 = sDepths[i1], z2 = sDepths[i2]
        guard z0 >= 0.42 && z0 <= 5.2 && z1 >= 0.42 && z1 <= 5.2 && z2 >= 0.42 && z2 <= 5.2 else {
          return
        }
        let avgZ = (z0 + z1 + z2) / 3.0
        let minZVal = min(z0, min(z1, z2))
        let maxZVal = max(z0, max(z1, z2))
        guard (maxZVal - minZVal) <= avgZ * 0.18 else { return }

        let p0 = snappedPos[i0], p1 = snappedPos[i1], p2 = snappedPos[i2]
        let maxEdge = max(0.18, avgZ * 0.12)
        guard simd_distance(p0, p1) <= maxEdge,
              simd_distance(p1, p2) <= maxEdge,
              simd_distance(p2, p0) <= maxEdge else {
          return
        }

        // Grazing-angle silhouette culling to eliminate rubber webs across foreground clutter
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

        // Keep geometry within the room outline + 0.45 m margin
        guard Self.pointInsideOrNearPolygon(
          SIMD2<Float>(triCenter.x, triCenter.z),
          polygon: polygon,
          margin: 0.45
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

      candidateIndices = Self.removeSmallIslands(rawIndices: candidateIndices, vertexCount: count, minTriangles: 32)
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

    // Stage 2: Build overlap winner tables ONLY over Stage-1 surviving triangles
    var voxelBest: [OverlapVoxelKey: (kfIdx: Int, score: Float)] = [:]
    var wallPatchBest: [WallPatchKey: (kfIdx: Int, score: Float)] = [:]
    var wallPatchParticipants: [WallPatchKey: Set<Int>] = [:]
    var floorPatchBest: [FloorPatchKey: (kfIdx: Int, score: Float)] = [:]
    var floorPatchParticipants: [FloorPatchKey: Set<Int>] = [:]

    for staged in stagedKeyframes {
      let sPoints = smoothedGrids[staged.kIdx].points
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

    // Participant-constrained 3x3 spatial majority filter: never assign a cell to a keyframe absent there
    var smoothedWallPatchWinner: [WallPatchKey: Int] = [:]
    smoothedWallPatchWinner.reserveCapacity(wallPatchBest.count)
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
    smoothedFloorPatchWinner.reserveCapacity(floorPatchBest.count)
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

    // Stage 3: Multi-view selection, final island polish, vertex smoothing & compaction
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
      let sPoints = smoothedGrids[staged.kIdx].points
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

      rawIndices = Self.removeSmallIslands(rawIndices: rawIndices, vertexCount: count, minTriangles: 24)
      guard !rawIndices.isEmpty else { continue }
      staged.snappedPos = Self.smoothMeshVertices(positions: staged.snappedPos, rawIndices: rawIndices, alpha: 0.35)

      // Compact referenced vertices and remap local UInt16 indices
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
          packedFloats.append(max(0.0, p.y - floorY))
          packedFloats.append(p.z - minZ)
          packedFloats.append(uv.x)
          packedFloats.append(uv.y)
          packedFloats.append(staged.smoothedMask[origIdx])
          packedFloats.append(Float(staged.vertWallIdx[origIdx]))
          packedFloats.append(staged.vertLuma[origIdx])
        }
        packedIdx.append(UInt16(mapped))
      }

      // Trim any incomplete trailing triangle if >65k limit ever hit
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

    // Step D: Write keyframe JPEGs & binary mesh.bin to Documents/scanspace-meshes/<UUID>/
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

    return [
      "version": 1,
      "meshUri": meshURL.absoluteString,
      "triangleCount": totalIndices / 3,
      "vertexCount": totalVerts,
      "wallBaseColors": wallBaseHex,
      "keyframes": kfManifests
    ]
  }
}
