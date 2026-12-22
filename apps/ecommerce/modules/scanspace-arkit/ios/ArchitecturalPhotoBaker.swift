import Foundation
import UIKit
import CoreGraphics
import ImageIO
import simd

private struct BakerWallSegment2D {
  let a: SIMD2<Float>
  let b: SIMD2<Float>
  let dir: SIMD2<Float>
  let len: Float
  let inwardNormal: SIMD2<Float>
}

final class ArchitecturalPhotoBaker {
  @inline(__always)
  private static func smoothstep(_ edge0: Float, _ edge1: Float, _ x: Float) -> Float {
    let t = max(0.0, min(1.0, (x - edge0) / max(1e-5, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)
  }

  @inline(__always)
  private static func smoothFalloff(_ x: Float, fullBelow a: Float, zeroAbove b: Float) -> Float {
    if x <= a { return 1.0 }
    if x >= b { return 0.0 }
    let t = (x - a) / max(1e-5, b - a)
    return 1.0 - t * t * (3.0 - 2.0 * t)
  }

  @inline(__always)
  private static func luma(_ rgb: SIMD3<Float>) -> Float {
    return 0.299 * rgb.x + 0.587 * rgb.y + 0.114 * rgb.z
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

  private static func pointInsideOrNearPolygon(
    _ p: SIMD2<Float>,
    polygon: [SIMD2<Float>],
    margin: Float
  ) -> Bool {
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
    if inside { return true }
    if margin <= 0 { return false }

    let marginSq = margin * margin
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

  private static func triangulatePolygon2D(_ polygon: [SIMD2<Float>]) -> [(Int, Int, Int)] {
    let n = polygon.count
    guard n >= 3 else { return [] }
    if n == 3 {
      return [(0, 1, 2)]
    }

    let ccw = signedArea2D(polygon) >= 0
    var remaining = Array(0..<n)
    var tris: [(Int, Int, Int)] = []
    tris.reserveCapacity(n - 2)

    func cross2D(_ a: SIMD2<Float>, _ b: SIMD2<Float>, _ c: SIMD2<Float>) -> Float {
      return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    }

    func pointInTri(_ p: SIMD2<Float>, _ a: SIMD2<Float>, _ b: SIMD2<Float>, _ c: SIMD2<Float>) -> Bool {
      let c1 = cross2D(a, b, p)
      let c2 = cross2D(b, c, p)
      let c3 = cross2D(c, a, p)
      if ccw {
        return c1 >= -1e-5 && c2 >= -1e-5 && c3 >= -1e-5
      } else {
        return c1 <= 1e-5 && c2 <= 1e-5 && c3 <= 1e-5
      }
    }

    var guardCounter = 0
    while remaining.count > 3 && guardCounter < n * n {
      guardCounter += 1
      var clipped = false
      let m = remaining.count
      for idx in 0..<m {
        let iPrev = remaining[(idx + m - 1) % m]
        let iCurr = remaining[idx]
        let iNext = remaining[(idx + 1) % m]
        let a = polygon[iPrev]
        let b = polygon[iCurr]
        let c = polygon[iNext]
        let cr = cross2D(a, b, c)
        let isConvex = ccw ? (cr > 1e-6) : (cr < -1e-6)
        guard isConvex else { continue }

        var containsOther = false
        for k in 0..<m {
          let testIdx = remaining[k]
          if testIdx == iPrev || testIdx == iCurr || testIdx == iNext { continue }
          if pointInTri(polygon[testIdx], a, b, c) {
            containsOther = true
            break
          }
        }
        if !containsOther {
          tris.append((iPrev, iCurr, iNext))
          remaining.remove(at: idx)
          clipped = true
          break
        }
      }
      if !clipped { break }
    }

    if remaining.count == 3 {
      tris.append((remaining[0], remaining[1], remaining[2]))
    } else if tris.isEmpty {
      for i in 1..<(n - 1) {
        tris.append((0, i, i + 1))
      }
    }
    return tris
  }

  private static func decodeJPEGToRGBA(_ jpegData: Data) -> (rgba: [UInt8], width: Int, height: Int)? {
    guard let img = UIImage(data: jpegData), let cgImg = img.cgImage else { return nil }
    let w = cgImg.width
    let h = cgImg.height
    guard w >= 16, h >= 16 else { return nil }
    var rgba = [UInt8](repeating: 0, count: w * h * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
    let ok: Bool = rgba.withUnsafeMutableBytes { rawPtr in
      guard let ptr = rawPtr.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: w,
              height: h,
              bitsPerComponent: 8,
              bytesPerRow: w * 4,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else {
        return false
      }
      ctx.draw(cgImg, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    return ok ? (rgba, w, h) : nil
  }

  private static func encodeRGBAToJPEG(
    rgba: [UInt8],
    width: Int,
    height: Int,
    quality: CGFloat = 0.88
  ) -> Data? {
    guard width >= 16, height >= 16, rgba.count == width * height * 4 else { return nil }
    var mutable = rgba
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
    guard let cgImg: CGImage = mutable.withUnsafeMutableBytes({ rawPtr -> CGImage? in
      guard let ptr = rawPtr.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: width,
              height: height,
              bitsPerComponent: 8,
              bytesPerRow: width * 4,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else {
        return nil
      }
      return ctx.makeImage()
    }) else {
      return nil
    }
    return UIImage(cgImage: cgImg).jpegData(compressionQuality: quality)
  }

  /// Multi-scale Pull-Push 2D pyramid inpainting so every surface has zero holes.
  private static func inpaintPullPush(
    rgb: inout [SIMD3<Float>],
    known: [Bool],
    width: Int,
    height: Int,
    baseRGB: SIMD3<Float>
  ) {
    let count = width * height
    guard count > 0, rgb.count == count, known.count == count else { return }

    struct PyramidLevel {
      let w: Int
      let h: Int
      var rgb: [SIMD3<Float>]
      var valid: [Bool]
    }

    var levels: [PyramidLevel] = [PyramidLevel(w: width, h: height, rgb: rgb, valid: known)]
    var curW = width
    var curH = height

    // Pull phase: downsample 2x averaging only known texels
    while curW > 1 || curH > 1 {
      let prev = levels[levels.count - 1]
      let nextW = max(1, (curW + 1) / 2)
      let nextH = max(1, (curH + 1) / 2)
      var nextRGB = [SIMD3<Float>](repeating: baseRGB, count: nextW * nextH)
      var nextValid = [Bool](repeating: false, count: nextW * nextH)

      for ny in 0..<nextH {
        let py0 = ny * 2
        let py1 = min(curH - 1, py0 + 1)
        for nx in 0..<nextW {
          let px0 = nx * 2
          let px1 = min(curW - 1, px0 + 1)
          var acc = SIMD3<Float>(0, 0, 0)
          var cnt = 0
          for py in [py0, py1] {
            for px in [px0, px1] {
              let pIdx = py * curW + px
              if prev.valid[pIdx] {
                acc += prev.rgb[pIdx]
                cnt += 1
              }
            }
          }
          if cnt > 0 {
            let nIdx = ny * nextW + nx
            nextRGB[nIdx] = acc / Float(cnt)
            nextValid[nIdx] = true
          }
        }
      }

      levels.append(PyramidLevel(w: nextW, h: nextH, rgb: nextRGB, valid: nextValid))
      curW = nextW
      curH = nextH
      if levels.count >= 12 { break }
    }

    // Seed coarsest level with baseRGB if empty
    let topIdx = levels.count - 1
    for i in 0..<levels[topIdx].rgb.count where !levels[topIdx].valid[i] {
      levels[topIdx].rgb[i] = baseRGB
      levels[topIdx].valid[i] = true
    }

    // Push phase: upsample filling unknown pixels from parent bilinear blend
    if levels.count >= 2 {
      for lvl in stride(from: levels.count - 2, through: 0, by: -1) {
        let cw = levels[lvl].w
        let ch = levels[lvl].h
        let pw = levels[lvl + 1].w
        let ph = levels[lvl + 1].h
        let parentRGB = levels[lvl + 1].rgb
        let coarseMix: Float = lvl >= 3 ? 0.14 : 0.0

        for y in 0..<ch {
          let fy = (Float(y) + 0.5) * 0.5 - 0.5
          let y0 = max(0, min(ph - 1, Int(floor(fy))))
          let y1 = max(0, min(ph - 1, y0 + 1))
          let ty = max(0.0, min(1.0, fy - Float(y0)))
          for x in 0..<cw {
            let idx = y * cw + x
            if levels[lvl].valid[idx] { continue }
            let fx = (Float(x) + 0.5) * 0.5 - 0.5
            let x0 = max(0, min(pw - 1, Int(floor(fx))))
            let x1 = max(0, min(pw - 1, x0 + 1))
            let tx = max(0.0, min(1.0, fx - Float(x0)))

            let c00 = parentRGB[y0 * pw + x0]
            let c10 = parentRGB[y0 * pw + x1]
            let c01 = parentRGB[y1 * pw + x0]
            let c11 = parentRGB[y1 * pw + x1]
            let sampled = (c00 * (1.0 - tx) + c10 * tx) * (1.0 - ty) +
                          (c01 * (1.0 - tx) + c11 * tx) * ty
            levels[lvl].rgb[idx] = sampled * (1.0 - coarseMix) + baseRGB * coarseMix
            levels[lvl].valid[idx] = true
          }
        }
      }
    }

    var filled = levels[0].rgb
    // 2 passes of 3x3 smoothing ONLY on inpainted pixels to soften transitions
    for _ in 0..<2 {
      var next = filled
      for y in 0..<height {
        for x in 0..<width {
          let idx = y * width + x
          if known[idx] { continue }
          var acc = filled[idx] * 2.0
          var wSum: Float = 2.0
          for dy in -1...1 {
            let ny = y + dy
            guard ny >= 0 && ny < height else { continue }
            for dx in -1...1 {
              if dy == 0 && dx == 0 { continue }
              let nx = x + dx
              guard nx >= 0 && nx < width else { continue }
              let nIdx = ny * width + nx
              let w: Float = known[nIdx] ? 2.0 : 1.0
              acc += filled[nIdx] * w
              wSum += w
            }
          }
          next[idx] = acc / wSum
        }
      }
      filled = next
    }
    rgb = filled
  }

  private static func computeGlobalColorGains(
    alignedInputs: [AlignedKeyframeInput],
    walls: [BakerWallSegment2D],
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingH: Float,
    polyMinX: Float,
    polyMaxX: Float,
    polyMinZ: Float,
    polyMaxZ: Float
  ) -> [SIMD3<Float>] {
    let kCount = alignedInputs.count
    var gains = [SIMD3<Float>](repeating: SIMD3<Float>(1.0, 1.0, 1.0), count: kCount)
    guard kCount >= 2 else { return gains }

    struct ColorPair {
      let k0: Int
      let k1: Int
      let rgb0: SIMD3<Float>
      let rgb1: SIMD3<Float>
    }
    var pairs: [ColorPair] = []
    pairs.reserveCapacity(1200)

    func samplePointAcrossKeyframes(worldPos: SIMD3<Float>, normal: SIMD3<Float>) {
      var obs: [(k: Int, rgb: SIMD3<Float>)] = []
      for k in 0..<kCount {
        let kf = alignedInputs[k].kf
        let toCamRaw = kf.cameraPos - worldPos
        let toCamLen = simd_length(toCamRaw)
        guard toCamLen > 1e-4 else { continue }
        let cosView = simd_dot(normal, toCamRaw / toCamLen)
        guard cosView >= 0.22 else { continue }
        guard let pr = ScanMeshBuilder.projectWorldPoint(worldPos, into: kf),
              pr.u >= 0.06 && pr.u <= 0.94 && pr.v >= 0.06 && pr.v <= 0.94,
              let rgb = ScanMeshBuilder.sampleKeyframeRGB(kf: kf, fxGrid: pr.fxGrid, fyGrid: pr.fyGrid) else {
          continue
        }
        let lum = luma(rgb)
        guard lum >= 0.06 && lum <= 0.94 && min(rgb.x, min(rgb.y, rgb.z)) >= 0.04 else {
          continue
        }
        obs.append((k: k, rgb: rgb))
      }
      guard obs.count >= 2 else { return }
      for i in 0..<(obs.count - 1) {
        pairs.append(ColorPair(k0: obs[i].k, k1: obs[i + 1].k, rgb0: obs[i].rgb, rgb1: obs[i + 1].rgb))
      }
    }

    for wall in walls {
      let n3 = SIMD3<Float>(wall.inwardNormal.x, 0, wall.inwardNormal.y)
      for r in 0..<8 {
        let y = floorY + (Float(r) + 0.5) * ceilingH / 8.0
        for c in 0..<12 {
          let u = (Float(c) + 0.5) * wall.len / 12.0
          let p2 = wall.a + wall.dir * u
          samplePointAcrossKeyframes(worldPos: SIMD3<Float>(p2.x, y, p2.y), normal: n3)
        }
      }
    }

    let floorN = SIMD3<Float>(0, 1, 0)
    let spanX = max(0.5, polyMaxX - polyMinX)
    let spanZ = max(0.5, polyMaxZ - polyMinZ)
    for r in 0..<14 {
      let z = polyMinZ + (Float(r) + 0.5) * spanZ / 14.0
      for c in 0..<14 {
        let x = polyMinX + (Float(c) + 0.5) * spanX / 14.0
        if pointInsideOrNearPolygon(SIMD2<Float>(x, z), polygon: polygon, margin: 0.05) {
          samplePointAcrossKeyframes(worldPos: SIMD3<Float>(x, floorY, z), normal: floorN)
        }
      }
    }

    guard pairs.count >= 6 else { return gains }

    var activeKfs = Set<Int>()
    for p in pairs {
      activeKfs.insert(p.k0)
      activeKfs.insert(p.k1)
    }

    let reg: Float = 0.5
    for _ in 0..<20 {
      var num = [SIMD3<Float>](repeating: SIMD3<Float>(reg, reg, reg), count: kCount)
      var den = [SIMD3<Float>](repeating: SIMD3<Float>(reg, reg, reg), count: kCount)
      for sp in pairs {
        let g0 = gains[sp.k0]
        let g1 = gains[sp.k1]
        let cross = sp.rgb0 * sp.rgb1
        num[sp.k0] += cross * g1
        den[sp.k0] += sp.rgb0 * sp.rgb0
        num[sp.k1] += cross * g0
        den[sp.k1] += sp.rgb1 * sp.rgb1
      }
      var nextGains = gains
      var logSum = SIMD3<Float>(0, 0, 0)
      var activeCount: Float = 0
      for k in activeKfs {
        let target = SIMD3<Float>(
          num[k].x / max(1e-4, den[k].x),
          num[k].y / max(1e-4, den[k].y),
          num[k].z / max(1e-4, den[k].z)
        )
        let damped = gains[k] * 0.4 + target * 0.6
        let clamped = SIMD3<Float>(
          max(0.76, min(1.32, damped.x)),
          max(0.76, min(1.32, damped.y)),
          max(0.76, min(1.32, damped.z))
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
          let normG = nextGains[k] * meanInv
          nextGains[k] = SIMD3<Float>(
            max(0.76, min(1.32, normG.x)),
            max(0.76, min(1.32, normG.y)),
            max(0.76, min(1.32, normG.z))
          )
        }
      }
      gains = nextGains
    }
    return gains
  }

  static func buildAndSave(
    alignedInputs: [AlignedKeyframeInput],
    polygon: [SIMD2<Float>],
    floorY: Float,
    ceilingHeight: Double,
    minX: Float,
    minZ: Float
  ) -> [String: Any]? {
    guard !alignedInputs.isEmpty, polygon.count >= 3 else { return nil }

    let areaSign: Float = signedArea2D(polygon) >= 0 ? 1.0 : -1.0
    var walls: [BakerWallSegment2D] = []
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
      walls.append(BakerWallSegment2D(a: a, b: b, dir: dir, len: len, inwardNormal: inward))
    }
    guard !walls.isEmpty else { return nil }

    var polyMinX = Float.greatestFiniteMagnitude
    var polyMaxX = -Float.greatestFiniteMagnitude
    var polyMinZ = Float.greatestFiniteMagnitude
    var polyMaxZ = -Float.greatestFiniteMagnitude
    for p in polygon {
      if p.x < polyMinX { polyMinX = p.x }
      if p.x > polyMaxX { polyMaxX = p.x }
      if p.y < polyMinZ { polyMinZ = p.y }
      if p.y > polyMaxZ { polyMaxZ = p.y }
    }
    let spanX = max(0.5, polyMaxX - polyMinX)
    let spanZ = max(0.5, polyMaxZ - polyMinZ)
    let ceilingH = max(1.9, min(6.0, Float(ceilingHeight)))

    // 1. Compute global per-keyframe RGB gain equalization
    let colorGains = computeGlobalColorGains(
      alignedInputs: alignedInputs,
      walls: walls,
      polygon: polygon,
      floorY: floorY,
      ceilingH: ceilingH,
      polyMinX: polyMinX,
      polyMaxX: polyMaxX,
      polyMinZ: polyMinZ,
      polyMaxZ: polyMaxZ
    )

    // 2. Allocate per-surface texture accumulators
    final class SurfaceAccumulator {
      let width: Int
      let height: Int
      let origin: SIMD3<Float>
      let uAxis: SIMD3<Float>
      let vAxis: SIMD3<Float>
      let uSpan: Float
      let vSpan: Float
      let normal: SIMD3<Float>
      let insideMask: [Bool]?
      var sumR: [Float]
      var sumG: [Float]
      var sumB: [Float]
      var sumW: [Float]
      var planeConfSum: [Float]

      init(
        width: Int,
        height: Int,
        origin: SIMD3<Float>,
        uAxis: SIMD3<Float>,
        vAxis: SIMD3<Float>,
        uSpan: Float,
        vSpan: Float,
        normal: SIMD3<Float>,
        insideMask: [Bool]?
      ) {
        let count = width * height
        self.width = width
        self.height = height
        self.origin = origin
        self.uAxis = uAxis
        self.vAxis = vAxis
        self.uSpan = uSpan
        self.vSpan = vSpan
        self.normal = normal
        self.insideMask = insideMask
        self.sumR = [Float](repeating: 0, count: count)
        self.sumG = [Float](repeating: 0, count: count)
        self.sumB = [Float](repeating: 0, count: count)
        self.sumW = [Float](repeating: 0, count: count)
        self.planeConfSum = [Float](repeating: 0, count: count)
      }
    }

    var wallAccumulators: [SurfaceAccumulator] = []
    wallAccumulators.reserveCapacity(walls.count)
    for wall in walls {
      let texW = max(256, min(768, Int(round(wall.len * 140.0))))
      let texH = max(256, min(640, Int(round(ceilingH * 140.0))))
      let origin = SIMD3<Float>(wall.a.x, floorY + ceilingH, wall.a.y)
      let uAxis = SIMD3<Float>(wall.dir.x, 0, wall.dir.y)
      let vAxis = SIMD3<Float>(0, -1, 0)
      let normal = SIMD3<Float>(wall.inwardNormal.x, 0, wall.inwardNormal.y)
      wallAccumulators.append(SurfaceAccumulator(
        width: texW,
        height: texH,
        origin: origin,
        uAxis: uAxis,
        vAxis: vAxis,
        uSpan: wall.len,
        vSpan: ceilingH,
        normal: normal,
        insideMask: nil
      ))
    }

    func makeHorizontalMask(w: Int, h: Int) -> [Bool] {
      var mask = [Bool](repeating: false, count: w * h)
      for r in 0..<h {
        let z = polyMinZ + (Float(r) + 0.5) / Float(h) * spanZ
        for c in 0..<w {
          let x = polyMinX + (Float(c) + 0.5) / Float(w) * spanX
          if pointInsideOrNearPolygon(SIMD2<Float>(x, z), polygon: polygon, margin: 0.12) {
            mask[r * w + c] = true
          }
        }
      }
      return mask
    }

    let floorW = max(256, min(768, Int(round(spanX * 140.0))))
    let floorH = max(256, min(768, Int(round(spanZ * 140.0))))
    let floorAccum = SurfaceAccumulator(
      width: floorW,
      height: floorH,
      origin: SIMD3<Float>(polyMinX, floorY, polyMinZ),
      uAxis: SIMD3<Float>(1, 0, 0),
      vAxis: SIMD3<Float>(0, 0, 1),
      uSpan: spanX,
      vSpan: spanZ,
      normal: SIMD3<Float>(0, 1, 0),
      insideMask: makeHorizontalMask(w: floorW, h: floorH)
    )

    let ceilW = max(192, min(512, Int(round(spanX * 96.0))))
    let ceilH = max(192, min(512, Int(round(spanZ * 96.0))))
    let ceilAccum = SurfaceAccumulator(
      width: ceilW,
      height: ceilH,
      origin: SIMD3<Float>(polyMinX, floorY + ceilingH, polyMinZ),
      uAxis: SIMD3<Float>(1, 0, 0),
      vAxis: SIMD3<Float>(0, 0, 1),
      uSpan: spanX,
      vSpan: spanZ,
      normal: SIMD3<Float>(0, -1, 0),
      insideMask: makeHorizontalMask(w: ceilW, h: ceilH)
    )

    var allSurfaces: [SurfaceAccumulator] = []
    allSurfaces.reserveCapacity(walls.count + 2)
    allSurfaces.append(contentsOf: wallAccumulators)
    allSurfaces.append(floorAccum)
    allSurfaces.append(ceilAccum)

    // 3. Project one decoded keyframe JPEG at a time onto all visible surfaces
    let modelH = Float(NeuralDepthEstimator.modelHeight)
    let modelW = Float(NeuralDepthEstimator.modelWidth)

    for (kIdx, input) in alignedInputs.enumerated() {
      let kf = input.kf
      let fx = kf.intrinsics[0][0]
      let fy = kf.intrinsics[1][1]
      let cx = kf.intrinsics[2][0]
      let cy = kf.intrinsics[2][1]
      guard fx > 1, fy > 1 else { continue }
      guard let decoded = decodeJPEGToRGBA(kf.jpegData) else { continue }

      let imgW = decoded.width
      let imgH = decoded.height
      let rgba = decoded.rgba
      let gain = colorGains[kIdx]
      let calFactor = 1.0 + kf.medianRelError * 3.0

      let invT = kf.invCameraTransform
      let xMin = kf.padX + 8.0
      let xMax = kf.padX + kf.fitWidth - 8.0
      let yMin: Float = 8.0
      let yMax = modelH - 8.0
      let gridSpanX = max(1.0, xMax - xMin)
      let gridSpanY = max(1.0, yMax - yMin)
      let gCols = kf.gridCols
      let gRows = kf.gridRows
      let maxImgU = Float(imgW - 1)
      let maxImgV = Float(imgH - 1)

      for surf in allSurfaces {
        // Quick surface frustum / back-face check against keyframe camera
        let surfCenter = surf.origin + surf.uAxis * (surf.uSpan * 0.5) + surf.vAxis * (surf.vSpan * 0.5)
        let toCamCenter = kf.cameraPos - surfCenter
        if simd_dot(surf.normal, toCamCenter) < -max(surf.uSpan, surf.vSpan) * 0.55 {
          continue
        }

        let duStep = surf.uSpan / Float(surf.width)
        let dvStep = surf.vSpan / Float(surf.height)

        let orig4 = invT * SIMD4<Float>(surf.origin.x, surf.origin.y, surf.origin.z, 1.0)
        let du4 = invT * SIMD4<Float>(surf.uAxis.x * duStep, surf.uAxis.y * duStep, surf.uAxis.z * duStep, 0.0)
        let dv4 = invT * SIMD4<Float>(surf.vAxis.x * dvStep, surf.vAxis.y * dvStep, surf.vAxis.z * dvStep, 0.0)

        let origCam = SIMD3<Float>(orig4.x, orig4.y, orig4.z)
        let duCam = SIMD3<Float>(du4.x, du4.y, du4.z)
        let dvCam = SIMD3<Float>(dv4.x, dv4.y, dv4.z)

        let planeDistCam = simd_dot(surf.normal, kf.cameraPos - surf.origin)
        guard planeDistCam >= 0.25 else { continue }

        let w = surf.width
        let h = surf.height
        let insideMask = surf.insideMask

        for row in 0..<h {
          let rowBaseCam = origCam + dvCam * (Float(row) + 0.5)
          let rowOffset = row * w
          for col in 0..<w {
            let tIdx = rowOffset + col
            if let mask = insideMask, !mask[tIdx] { continue }

            let pCam = rowBaseCam + duCam * (Float(col) + 0.5)
            let zCam = -pCam.z
            guard zCam >= 0.35 && zCam <= 5.8 else { continue }

            let su = fx * (pCam.x / zCam) + cx
            let sv = cy - fy * (pCam.y / zCam)
            guard su >= 2.0 && su <= kf.imageWidth - 2.0 &&
                  sv >= 2.0 && sv <= kf.imageHeight - 2.0 else {
              continue
            }

            let mPt: SIMD2<Float>
            switch kf.orientation {
            case .right:
              mPt = SIMD2<Float>(kf.padX + (1.0 - sv / kf.imageHeight) * kf.fitWidth, (su / kf.imageWidth) * modelH)
            case .left:
              mPt = SIMD2<Float>(kf.padX + (sv / kf.imageHeight) * kf.fitWidth, (1.0 - su / kf.imageWidth) * modelH)
            case .down:
              mPt = SIMD2<Float>((1.0 - su / kf.imageWidth) * modelW, (1.0 - sv / kf.imageHeight) * modelH)
            default:
              mPt = SIMD2<Float>((su / kf.imageWidth) * modelW, (sv / kf.imageHeight) * modelH)
            }

            let uTex: Float
            let vTex: Float
            if kf.uvIsUnpadded {
              uTex = (mPt.x - kf.padX) / max(1.0, kf.fitWidth)
              vTex = mPt.y / modelH
            } else {
              uTex = (mPt.x - Float(kf.cropX0)) / max(1.0, Float(kf.texWidth))
              vTex = mPt.y / max(1.0, Float(kf.texHeight))
            }
            guard uTex >= 0.01 && uTex <= 0.99 && vTex >= 0.01 && vTex <= 0.99 else {
              continue
            }

            let rayLenCam = simd_length(pCam)
            guard rayLenCam > 1e-4 else { continue }
            let cosView = planeDistCam / rayLenCam
            guard cosView >= 0.16 else { continue }

            let edgeMargin = min(min(uTex, 1.0 - uTex), min(vTex, 1.0 - vTex))
            let edgeFeather = smoothstep(0.01, 0.14, edgeMargin)
            guard edgeFeather > 1e-4 else { continue }

            var onPlane: Float = 1.0
            var depthW: Float = 1.0
            if gCols >= 2 && gRows >= 2 {
              let fxGrid = ((mPt.x - xMin) / gridSpanX) * Float(gCols) - 0.5
              let fyGrid = ((mPt.y - yMin) / gridSpanY) * Float(gRows) - 0.5
              let gc = max(0, min(gCols - 1, Int(round(fxGrid))))
              let gr = max(0, min(gRows - 1, Int(round(fyGrid))))
              let gIdx = gr * gCols + gc
              if input.validMask[gIdx] {
                let zObs = input.depths[gIdx]
                if zObs >= 0.40 && zObs <= 5.2 {
                  let diff = zCam - zObs
                  onPlane = abs(diff) <= max(0.18, 0.11 * zCam) ? 1.0 : 0.0
                  if diff > 0.45 {
                    depthW = 0.08
                  } else if diff > 0.20 {
                    depthW = 0.45
                  }
                }
              }
            }

            let viewScore = (cosView * depthW) / ((0.55 + 0.35 * zCam) * calFactor)
            let wFinal = viewScore * viewScore * viewScore * viewScore * edgeFeather
            guard wFinal > 1e-7 else { continue }

            let px = max(0.0, min(maxImgU, uTex * maxImgU))
            let py = max(0.0, min(maxImgV, vTex * maxImgV))
            let x0 = Int(floor(px))
            let y0 = Int(floor(py))
            let x1 = min(imgW - 1, x0 + 1)
            let y1 = min(imgH - 1, y0 + 1)
            let tx = px - Float(x0)
            let ty = py - Float(y0)

            let o00 = (y0 * imgW + x0) * 4
            let o10 = (y0 * imgW + x1) * 4
            let o01 = (y1 * imgW + x0) * 4
            let o11 = (y1 * imgW + x1) * 4

            let w00 = (1.0 - tx) * (1.0 - ty)
            let w10 = tx * (1.0 - ty)
            let w01 = (1.0 - tx) * ty
            let w11 = tx * ty

            let rRaw = (Float(rgba[o00]) * w00 + Float(rgba[o10]) * w10 + Float(rgba[o01]) * w01 + Float(rgba[o11]) * w11) / 255.0
            let gRaw = (Float(rgba[o00 + 1]) * w00 + Float(rgba[o10 + 1]) * w10 + Float(rgba[o01 + 1]) * w01 + Float(rgba[o11 + 1]) * w11) / 255.0
            let bRaw = (Float(rgba[o00 + 2]) * w00 + Float(rgba[o10 + 2]) * w10 + Float(rgba[o01 + 2]) * w01 + Float(rgba[o11 + 2]) * w11) / 255.0

            let rCol = min(1.0, rRaw * gain.x)
            let gCol = min(1.0, gRaw * gain.y)
            let bCol = min(1.0, bRaw * gain.z)

            surf.sumR[tIdx] += rCol * wFinal
            surf.sumG[tIdx] += gCol * wFinal
            surf.sumB[tIdx] += bCol * wFinal
            surf.sumW[tIdx] += wFinal
            surf.planeConfSum[tIdx] += onPlane * wFinal
          }
        }
      }
    }

    // 4. Finalize textures (pull-push inpaint + JPEG encode) and extract wall base colors
    struct BakedSurface {
      let jpegData: Data
      let width: Int
      let height: Int
      let rgb: [SIMD3<Float>]
      let planeConf: [Float]
    }

    func finalizeSurface(_ surf: SurfaceAccumulator, fallbackRGB: SIMD3<Float>) -> (baked: BakedSurface, baseRGB: SIMD3<Float>)? {
      let count = surf.width * surf.height
      var rgb = [SIMD3<Float>](repeating: fallbackRGB, count: count)
      var known = [Bool](repeating: false, count: count)
      var planeConf = [Float](repeating: 1.0, count: count)

      var rSamples: [Float] = []
      var gSamples: [Float] = []
      var bSamples: [Float] = []
      rSamples.reserveCapacity(count / 4)
      gSamples.reserveCapacity(count / 4)
      bSamples.reserveCapacity(count / 4)

      for i in 0..<count {
        let w = surf.sumW[i]
        if w > 1e-7 {
          let c = SIMD3<Float>(surf.sumR[i] / w, surf.sumG[i] / w, surf.sumB[i] / w)
          rgb[i] = c
          known[i] = true
          planeConf[i] = surf.planeConfSum[i] / w
          if i % 4 == 0 {
            rSamples.append(c.x)
            gSamples.append(c.y)
            bSamples.append(c.z)
          }
        }
      }

      var baseRGB = fallbackRGB
      if rSamples.count >= 16 {
        rSamples.sort()
        gSamples.sort()
        bSamples.sort()
        let mid = rSamples.count / 2
        baseRGB = SIMD3<Float>(rSamples[mid], gSamples[mid], bSamples[mid])
      }

      inpaintPullPush(rgb: &rgb, known: known, width: surf.width, height: surf.height, baseRGB: baseRGB)

      var rgbaBytes = [UInt8](repeating: 255, count: count * 4)
      for i in 0..<count {
        let off = i * 4
        let c = rgb[i]
        rgbaBytes[off] = UInt8(max(0, min(255, Int(round(c.x * 255.0)))))
        rgbaBytes[off + 1] = UInt8(max(0, min(255, Int(round(c.y * 255.0)))))
        rgbaBytes[off + 2] = UInt8(max(0, min(255, Int(round(c.z * 255.0)))))
        rgbaBytes[off + 3] = 255
      }

      guard let jpeg = encodeRGBAToJPEG(rgba: rgbaBytes, width: surf.width, height: surf.height, quality: 0.88) else {
        return nil
      }
      return (BakedSurface(jpegData: jpeg, width: surf.width, height: surf.height, rgb: rgb, planeConf: planeConf), baseRGB)
    }

    var wallBaked: [BakedSurface] = []
    var wallBaseRGB: [SIMD3<Float>] = []
    var wallBaseLuma: [Float] = []
    var wallBaseHex: [String] = []
    wallBaked.reserveCapacity(walls.count)
    wallBaseRGB.reserveCapacity(walls.count)
    wallBaseLuma.reserveCapacity(walls.count)
    wallBaseHex.reserveCapacity(walls.count)

    let defaultWallRGB = SIMD3<Float>(0.886, 0.867, 0.835)
    for surf in wallAccumulators {
      guard let res = finalizeSurface(surf, fallbackRGB: defaultWallRGB) else { return nil }
      wallBaked.append(res.baked)
      wallBaseRGB.append(res.baseRGB)
      wallBaseLuma.append(max(0.18, min(0.95, luma(res.baseRGB))))
      let ri = Int(round(max(0.12, min(0.96, res.baseRGB.x)) * 255.0))
      let gi = Int(round(max(0.12, min(0.96, res.baseRGB.y)) * 255.0))
      let bi = Int(round(max(0.12, min(0.96, res.baseRGB.z)) * 255.0))
      wallBaseHex.append(String(format: "#%02x%02x%02x", ri, gi, bi))
    }

    guard let floorRes = finalizeSurface(floorAccum, fallbackRGB: SIMD3<Float>(0.725, 0.616, 0.478)),
          let ceilRes = finalizeSurface(ceilAccum, fallbackRGB: SIMD3<Float>(0.91, 0.89, 0.86)) else {
      return nil
    }

    // 5. Build watertight architectural geometry & paint masks, then pack into SCM1 mesh.bin
    struct BakedChunk {
      let filename: String
      let jpegData: Data
      let width: Int
      let height: Int
      let floats: [Float]
      let indices: [UInt16]
      let vertexCount: Int
    }

    var chunks: [BakedChunk] = []
    chunks.reserveCapacity(walls.count + 2)

    for (wIdx, wall) in walls.enumerated() {
      let baked = wallBaked[wIdx]
      let baseRGB = wallBaseRGB[wIdx]
      let baseLuma = wallBaseLuma[wIdx]
      let baseSum = max(0.05, baseRGB.x + baseRGB.y + baseRGB.z)
      let cols = max(8, min(56, Int(ceil(wall.len / 0.08))))
      let rows = max(8, min(36, Int(ceil(ceilingH / 0.08))))
      let vRows = rows + 1
      let vCols = cols + 1
      let vertCount = vRows * vCols

      var rawMask = [Float](repeating: 0, count: vertCount)
      var vertPos = [SIMD3<Float>](repeating: .zero, count: vertCount)
      var vertUV = [SIMD2<Float>](repeating: .zero, count: vertCount)

      for r in 0..<vRows {
        let vFrac = Float(r) / Float(rows)
        let yRel = ceilingH * (1.0 - vFrac)
        let ty = max(0, min(baked.height - 1, Int(round(vFrac * Float(baked.height - 1)))))
        for c in 0..<vCols {
          let uFrac = Float(c) / Float(cols)
          let p2 = wall.a + wall.dir * (wall.len * uFrac)
          let tx = max(0, min(baked.width - 1, Int(round(uFrac * Float(baked.width - 1)))))
          let vIdx = r * vCols + c
          vertPos[vIdx] = SIMD3<Float>(p2.x - minX, yRel, p2.y - minZ)
          vertUV[vIdx] = SIMD2<Float>(uFrac, vFrac)

          let texIdx = ty * baked.width + tx
          let rgb = baked.rgb[texIdx]
          let rgbSum = max(0.05, rgb.x + rgb.y + rgb.z)
          let chromaDist = simd_length((rgb / rgbSum) - (baseRGB / baseSum))
          let chromaFactor = smoothFalloff(chromaDist, fullBelow: 0.06, zeroAbove: 0.15)
          let lumaFactor = smoothFalloff(abs(luma(rgb) - baseLuma), fullBelow: 0.18, zeroAbove: 0.44)
          let planeWeight = 0.25 + 0.75 * baked.planeConf[texIdx]
          rawMask[vIdx] = chromaFactor * lumaFactor * planeWeight
        }
      }

      var smoothedMask = rawMask
      for _ in 0..<2 {
        var next = smoothedMask
        for r in 0..<vRows {
          for c in 0..<vCols {
            let idx = r * vCols + c
            var acc = smoothedMask[idx] * 2.0
            var wSum: Float = 2.0
            for dr in -1...1 {
              let nr = r + dr
              guard nr >= 0 && nr < vRows else { continue }
              for dc in -1...1 {
                if dr == 0 && dc == 0 { continue }
                let nc = c + dc
                guard nc >= 0 && nc < vCols else { continue }
                acc += smoothedMask[nr * vCols + nc]
                wSum += 1.0
              }
            }
            next[idx] = acc / wSum
          }
        }
        smoothedMask = next
      }

      var floats: [Float] = []
      floats.reserveCapacity(vertCount * 8)
      for i in 0..<vertCount {
        let p = vertPos[i]
        let uv = vertUV[i]
        floats.append(p.x)
        floats.append(p.y)
        floats.append(p.z)
        floats.append(uv.x)
        floats.append(uv.y)
        floats.append(smoothedMask[i])
        floats.append(Float(wIdx))
        floats.append(baseLuma)
      }

      var indices: [UInt16] = []
      indices.reserveCapacity(rows * cols * 6)
      for r in 0..<rows {
        for c in 0..<cols {
          let v00 = UInt16(r * vCols + c)
          let v10 = UInt16(r * vCols + c + 1)
          let v01 = UInt16((r + 1) * vCols + c)
          let v11 = UInt16((r + 1) * vCols + c + 1)
          if areaSign >= 0 {
            indices.append(v00); indices.append(v01); indices.append(v11)
            indices.append(v00); indices.append(v11); indices.append(v10)
          } else {
            indices.append(v00); indices.append(v10); indices.append(v11)
            indices.append(v00); indices.append(v11); indices.append(v01)
          }
        }
      }

      chunks.append(BakedChunk(
        filename: "wall_\(wIdx).jpg",
        jpegData: baked.jpegData,
        width: baked.width,
        height: baked.height,
        floats: floats,
        indices: indices,
        vertexCount: vertCount
      ))
    }

    let polyTris = triangulatePolygon2D(polygon)
    guard !polyTris.isEmpty else { return nil }

    // Floor chunk (facing +Y UP)
    do {
      let vCount = polygon.count
      var floats: [Float] = []
      floats.reserveCapacity(vCount * 8)
      for p in polygon {
        floats.append(p.x - minX)
        floats.append(0.0)
        floats.append(p.y - minZ)
        floats.append(max(0.001, min(0.999, (p.x - polyMinX) / spanX)))
        floats.append(max(0.001, min(0.999, (p.y - polyMinZ) / spanZ)))
        floats.append(1.0)
        floats.append(-2.0)
        floats.append(0.75)
      }
      var indices: [UInt16] = []
      indices.reserveCapacity(polyTris.count * 3)
      for (ia, ib, ic) in polyTris {
        let a = polygon[ia]
        let b = polygon[ib]
        let c = polygon[ic]
        let ny = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
        if ny >= 0 {
          indices.append(UInt16(ia)); indices.append(UInt16(ib)); indices.append(UInt16(ic))
        } else {
          indices.append(UInt16(ia)); indices.append(UInt16(ic)); indices.append(UInt16(ib))
        }
      }
      chunks.append(BakedChunk(
        filename: "floor.jpg",
        jpegData: floorRes.baked.jpegData,
        width: floorRes.baked.width,
        height: floorRes.baked.height,
        floats: floats,
        indices: indices,
        vertexCount: vCount
      ))
    }

    // Ceiling chunk (facing -Y DOWN)
    do {
      let vCount = polygon.count
      var floats: [Float] = []
      floats.reserveCapacity(vCount * 8)
      for p in polygon {
        floats.append(p.x - minX)
        floats.append(ceilingH)
        floats.append(p.y - minZ)
        floats.append(max(0.001, min(0.999, (p.x - polyMinX) / spanX)))
        floats.append(max(0.001, min(0.999, (p.y - polyMinZ) / spanZ)))
        floats.append(0.0)
        floats.append(-1.0)
        floats.append(0.85)
      }
      var indices: [UInt16] = []
      indices.reserveCapacity(polyTris.count * 3)
      for (ia, ib, ic) in polyTris {
        let a = polygon[ia]
        let b = polygon[ib]
        let c = polygon[ic]
        let ny = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
        if ny <= 0 {
          indices.append(UInt16(ia)); indices.append(UInt16(ib)); indices.append(UInt16(ic))
        } else {
          indices.append(UInt16(ia)); indices.append(UInt16(ic)); indices.append(UInt16(ib))
        }
      }
      chunks.append(BakedChunk(
        filename: "ceiling.jpg",
        jpegData: ceilRes.baked.jpegData,
        width: ceilRes.baked.width,
        height: ceilRes.baked.height,
        floats: floats,
        indices: indices,
        vertexCount: vCount
      ))
    }

    // 6. Write SCM1 binary mesh.bin + baked surface JPEGs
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

    let totalVerts = chunks.reduce(0) { $0 + $1.vertexCount }
    let totalIndices = chunks.reduce(0) { $0 + $1.indices.count }
    var binData = Data(capacity: 16 + totalVerts * 8 * 4 + totalIndices * 2)

    func appendUInt32LE(_ val: UInt32) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { binData.append(contentsOf: $0) }
    }

    appendUInt32LE(0x53434D31) // "SCM1"
    appendUInt32LE(1)
    appendUInt32LE(UInt32(totalVerts))
    appendUInt32LE(UInt32(totalIndices))

    for ch in chunks {
      for f in ch.floats {
        appendUInt32LE(f.bitPattern)
      }
    }

    for ch in chunks {
      for idxVal in ch.indices {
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

    var kfManifests: [[String: Any]] = []
    kfManifests.reserveCapacity(chunks.count)
    var vertOffset = 0
    var indexOffset = 0

    for (outIdx, ch) in chunks.enumerated() {
      let texURL = scanDir.appendingPathComponent(ch.filename)
      do {
        try ch.jpegData.write(to: texURL, options: .atomic)
      } catch {
        return nil
      }
      kfManifests.append([
        "id": "surf-\(outIdx)",
        "textureUri": texURL.absoluteString,
        "width": ch.width,
        "height": ch.height,
        "vertexOffset": vertOffset,
        "vertexCount": ch.vertexCount,
        "indexOffset": indexOffset,
        "indexCount": ch.indices.count,
        "colorGain": [1.0, 1.0, 1.0]
      ])
      vertOffset += ch.vertexCount
      indexOffset += ch.indices.count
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
