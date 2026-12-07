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
}

final class TSDFSurfaceReconstructor {
  private static let voxelSize: Float = 0.06
  private static let truncPos: Float = 0.24
  private static let truncNeg: Float = 0.20
  private static let blockDim: Int32 = 8
  private static let blockVoxels: Int = 512
  private static let maxBlocks: Int = 4500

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
    vertexCount: Int,
    minTriangles: Int = 36
  ) -> [Int] {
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

      if component.count >= minTriangles {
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

    let minBoundX = minPolyX - 1.4
    let maxBoundX = maxPolyX + 1.4
    let minBoundZ = minPolyZ - 1.4
    let maxBoundZ = maxPolyZ + 1.4
    let minBoundY = floorY - 0.18
    let maxBoundY = floorY + Float(ceilingHeight) + 0.35

    let vs = voxelSize
    let invVs = 1.0 / vs
    var blocks: [BlockKey: TSDFBlock] = [:]
    blocks.reserveCapacity(1024)

    // Step A: Sparse active block allocation around valid surface observations
    let rayOffsets: [Float] = [-0.20, -0.10, 0.0, 0.11, 0.22]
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
              guard cosView >= 0.06 else { continue }

              let nx = abs((mx - centerMX) / halfMX)
              let ny = abs((my - centerMY) / halfMY)
              let centerBoost = max(0.55, 1.0 - 0.35 * max(nx, ny))
              let baseW = max(Float(0.35), min(Float(1.5), (0.45 + 0.55 * cosView) * centerBoost / (0.65 + 0.25 * zCam) / calFactor))

              let vIdx = (lz << 6) | (ly << 3) | lx
              let tsdfVal = sdf >= 0.0 ? min(1.0, sdf / truncPos) : max(-1.0, sdf / truncNeg)
              let oldW = block.weight[vIdx]
              let oldT = block.tsdf[vIdx]
              let newW = oldW + baseW
              block.tsdf[vIdx] = (oldT * oldW + tsdfVal * baseW) / newW
              block.weight[vIdx] = min(40.0, newW)

              if abs(sdf) <= truncPos * 0.70 {
                let cw = baseW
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

    // Step C1: Floor planar stabilization near floorY
    for bKey in blockKeys {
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
            guard let up = sampleVoxel(gx, gy + 1, gz, in: blocks),
                  let down = sampleVoxel(gx, gy - 1, gz, in: blocks),
                  up.weight >= 0.25, down.weight >= 0.25,
                  (up.tsdf - down.tsdf) > 0.15 else {
              continue
            }
            let targetTsdf = max(-1.0, min(1.0, (vyPos - floorY) / truncPos))
            block.tsdf[vIdx] = block.tsdf[vIdx] * 0.78 + targetTsdf * 0.22
          }
        }
      }
    }

    // Step C2: Batched 1-pass small-hole morphological bridge (non-mutating read)
    struct BridgePatch {
      let block: TSDFBlock
      let idx: Int
      let tsdf: Float
      let rgb: SIMD3<Float>
    }
    var bridgePatches: [BridgePatch] = []
    bridgePatches.reserveCapacity(2048)

    for bKey in blockKeys {
      guard let block = blocks[bKey] else { continue }
      let baseGX = bKey.bx * blockDim
      let baseGY = bKey.by * blockDim
      let baseGZ = bKey.bz * blockDim

      for lz in 0..<8 {
        let gz = baseGZ + Int32(lz)
        for ly in 0..<8 {
          let gy = baseGY + Int32(ly)
          for lx in 0..<8 {
            let gx = baseGX + Int32(lx)
            let vIdx = (lz << 6) | (ly << 3) | lx
            guard block.weight[vIdx] == 0.0 else { continue }

            let nPX = sampleVoxel(gx + 1, gy, gz, in: blocks)
            let nNX = sampleVoxel(gx - 1, gy, gz, in: blocks)
            let nPY = sampleVoxel(gx, gy + 1, gz, in: blocks)
            let nNY = sampleVoxel(gx, gy - 1, gz, in: blocks)
            let nPZ = sampleVoxel(gx, gy, gz + 1, in: blocks)
            let nNZ = sampleVoxel(gx, gy, gz - 1, in: blocks)

            let okPX = (nPX?.weight ?? 0) >= 0.25
            let okNX = (nNX?.weight ?? 0) >= 0.25
            let okPY = (nPY?.weight ?? 0) >= 0.25
            let okNY = (nNY?.weight ?? 0) >= 0.25
            let okPZ = (nPZ?.weight ?? 0) >= 0.25
            let okNZ = (nNZ?.weight ?? 0) >= 0.25

            let nbCount = (okPX ? 1 : 0) + (okNX ? 1 : 0) +
                          (okPY ? 1 : 0) + (okNY ? 1 : 0) +
                          (okPZ ? 1 : 0) + (okNZ ? 1 : 0)
            let hasOppositePair = (okPX && okNX) || (okPY && okNY) || (okPZ && okNZ)
            guard nbCount >= 4 && hasOppositePair else { continue }

            var sumT: Float = 0
            var sumRGB = SIMD3<Float>(0, 0, 0)
            var sumW: Float = 0
            for (ok, nb) in [(okPX, nPX), (okNX, nNX), (okPY, nPY), (okNY, nNY), (okPZ, nPZ), (okNZ, nNZ)] {
              if ok, let s = nb {
                sumT += s.tsdf * s.weight
                sumRGB += s.rgb * s.weight
                sumW += s.weight
              }
            }
            if sumW > 0 {
              bridgePatches.append(BridgePatch(
                block: block,
                idx: vIdx,
                tsdf: sumT / sumW,
                rgb: sumRGB / sumW
              ))
            }
          }
        }
      }
    }

    for patch in bridgePatches {
      patch.block.tsdf[patch.idx] = patch.tsdf
      patch.block.weight[patch.idx] = 0.35
      patch.block.colorR[patch.idx] = patch.rgb.x * 0.35
      patch.block.colorG[patch.idx] = patch.rgb.y * 0.35
      patch.block.colorB[patch.idx] = patch.rgb.z * 0.35
      patch.block.colorWeight[patch.idx] = 0.35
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

    for bKey in blockKeys {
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

    for bKey in blockKeys {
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

    // Step E1: Connected-component dust pruning + vertex compaction
    let cleanIndicesRaw = removeSmallIslands(indices: rawIndices, vertexCount: rawVerts.count, minTriangles: 24)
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

    // Step E2: Detect boundary vertices & build 1-ring adjacency for shrinkage-free Taubin smoothing
    var edgeTriCount: [UInt64: Int] = [:]
    edgeTriCount.reserveCapacity(triCount * 2)
    var neighbors = [Set<Int>](repeating: [], count: vCount)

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
    }

    var isBoundary = [Bool](repeating: false, count: vCount)
    for (ek, count) in edgeTriCount where count == 1 {
      let a = Int(ek >> 32)
      let b = Int(ek & 0xFFFFFFFF)
      if a < vCount { isBoundary[a] = true }
      if b < vCount { isBoundary[b] = true }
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

    for _ in 0..<2 {
      taubinPass(factor: 0.45)
      taubinPass(factor: -0.47)
    }

    // Step E3: Recompute smooth area-weighted vertex normals
    var normals = [SIMD3<Float>](repeating: .zero, count: vCount)
    for t in 0..<triCount {
      let base = t * 3
      let i0 = indices[base]
      let i1 = indices[base + 1]
      let i2 = indices[base + 2]
      let fn = simd_cross(vertices[i1] - vertices[i0], vertices[i2] - vertices[i0])
      normals[i0] += fn
      normals[i1] += fn
      normals[i2] += fn
    }
    for v in 0..<vCount {
      let len = simd_length(normals[v])
      normals[v] = len > 1e-6 ? (normals[v] / len) : SIMD3<Float>(0, 1, 0)
    }

    return FusedSurfaceMesh(
      vertices: vertices,
      normals: normals,
      colors: colors,
      indices: indices
    )
  }
}
