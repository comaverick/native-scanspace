import Foundation
import ARKit
import CoreML
import CoreImage
import CoreGraphics
import CoreVideo
import ImageIO
import simd

struct DepthFramePacket {
  let cameraTransform: simd_float4x4
  let intrinsics: simd_float3x3
  let imageWidth: Float
  let imageHeight: Float
  let orientation: CGImagePropertyOrientation
  let fitWidth: Float
  let padX: Float
  let featurePoints: [SIMD3<Float>]
  let anchorPoints: [SIMD3<Float>]
  let planeSnapshots: [PlaneAnchorSnapshot]
  let captureKeyframe: Bool
  let captureDepthOnly: Bool
  let hasHighResKeyframe: Bool
  let highResIsPortrait: Bool
}

final class NeuralDepthEstimator {
  static let shared = NeuralDepthEstimator()
  static let preloadQueue = DispatchQueue(label: "com.anchorhardware.scanspace.depth.preload", qos: .utility)
  static let modelWidth = 518
  static let modelHeight = 392
  static let highResPortraitWidth = 1080
  static let highResPortraitHeight = 1440
  static let highResLandscapeWidth = 1440
  static let highResLandscapeHeight = 1080

  private let lock = NSLock()
  private var model: MLModel?
  private var isLoading = false
  private var _isReady = false
  private var _isBusy = false
  private var _hasProducedDepth = false
  private var lastValidCal: (a: Float, b: Float)? = nil

  private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
  private var inputBuffer: CVPixelBuffer?
  private var highResPortraitBuffer: CVPixelBuffer?
  private var highResLandscapeBuffer: CVPixelBuffer?

  var isReady: Bool {
    lock.lock()
    defer { lock.unlock() }
    return _isReady
  }

  var isBusy: Bool {
    lock.lock()
    defer { lock.unlock() }
    return _isBusy
  }

  var hasProducedDepth: Bool {
    lock.lock()
    defer { lock.unlock() }
    return _hasProducedDepth
  }

  static func findCompiledModelURL() -> URL? {
    let candidateNames = ["DepthAnythingV2SmallF16", "DepthAnythingV2SmallF16P6"]
    var bundles: [Bundle] = [Bundle.main, Bundle(for: NeuralDepthEstimator.self)]
    for b in [Bundle.main, Bundle(for: NeuralDepthEstimator.self)] {
      if let resURL = b.url(forResource: "ScanSpaceARKitResources", withExtension: "bundle"),
         let resBundle = Bundle(url: resURL) {
        bundles.append(resBundle)
      }
    }
    for bundle in bundles {
      for name in candidateNames {
        if let url = bundle.url(forResource: name, withExtension: "mlmodelc") {
          return url
        }
      }
    }
    return nil
  }

  static func isModelBundled() -> Bool {
    return findCompiledModelURL() != nil
  }

  func resetSessionFlag() {
    lock.lock()
    _hasProducedDepth = false
    lastValidCal = nil
    lock.unlock()
  }

  private static func makeBGRAPixelBuffer(width: Int, height: Int) -> CVPixelBuffer? {
    var pixelBuf: CVPixelBuffer?
    let attrs: [String: Any] = [
      kCVPixelBufferCGImageCompatibilityKey as String: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
      kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
    ]
    CVPixelBufferCreate(
      kCFAllocatorDefault,
      width,
      height,
      kCVPixelFormatType_32BGRA,
      attrs as CFDictionary,
      &pixelBuf
    )
    return pixelBuf
  }

  func loadModelAsync(on queue: DispatchQueue) {
    lock.lock()
    if _isReady || isLoading {
      lock.unlock()
      return
    }
    isLoading = true
    lock.unlock()

    queue.async { [weak self] in
      guard let self = self else { return }
      var loadedModel: MLModel? = nil

      if let modelURL = Self.findCompiledModelURL() {
        let primaryConfig = MLModelConfiguration()
        primaryConfig.computeUnits = .all
        if let m = try? MLModel(contentsOf: modelURL, configuration: primaryConfig) {
          loadedModel = m
        } else {
          let fallbackConfig = MLModelConfiguration()
          fallbackConfig.computeUnits = .cpuAndGPU
          loadedModel = try? MLModel(contentsOf: modelURL, configuration: fallbackConfig)
        }
      }

      var pixelBuf: CVPixelBuffer?
      var hiPortraitBuf: CVPixelBuffer?
      var hiLandscapeBuf: CVPixelBuffer?
      if loadedModel != nil {
        pixelBuf = Self.makeBGRAPixelBuffer(width: Self.modelWidth, height: Self.modelHeight)
        hiPortraitBuf = Self.makeBGRAPixelBuffer(width: Self.highResPortraitWidth, height: Self.highResPortraitHeight)
        hiLandscapeBuf = Self.makeBGRAPixelBuffer(width: Self.highResLandscapeWidth, height: Self.highResLandscapeHeight)
      }
      // The first prediction is much slower than the rest. Run it now, not on the first view of the room.
      if let warmModel = loadedModel, let blank = pixelBuf,
         let provider = try? MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: blank)]) {
        _ = try? warmModel.prediction(from: provider)
      }

      self.lock.lock()
      self.model = loadedModel
      self.inputBuffer = pixelBuf
      self.highResPortraitBuffer = hiPortraitBuf
      self.highResLandscapeBuffer = hiLandscapeBuf
      self._isReady = (loadedModel != nil && pixelBuf != nil)
      self.isLoading = false
      self.lock.unlock()
    }
  }

  /// Synchronously copies camera metadata and renders the current frame into the reusable
  /// 518x392 pixel buffer (plus an optional high-res keyframe buffer) so ARFrame / capturedImage
  /// are NEVER retained across queues.
  func tryPreparePacket(
    from frame: ARFrame,
    planeSnapshots: [PlaneAnchorSnapshot],
    anchorPoints: [SIMD3<Float>],
    captureKeyframe: Bool = false,
    captureDepthOnly: Bool = false
  ) -> DepthFramePacket? {
    lock.lock()
    guard _isReady, !_isBusy, let inputBuf = inputBuffer else {
      lock.unlock()
      return nil
    }
    let hiPortraitBuf = highResPortraitBuffer
    let hiLandscapeBuf = highResLandscapeBuffer
    _isBusy = true
    lock.unlock()

    var handoffSucceeded = false
    defer {
      if !handoffSucceeded {
        lock.lock()
        _isBusy = false
        lock.unlock()
      }
    }

    let capturedImage = frame.capturedImage
    let imgW = CVPixelBufferGetWidth(capturedImage)
    let imgH = CVPixelBufferGetHeight(capturedImage)
    guard imgW > 64, imgH > 64 else { return nil }

    let t = frame.camera.transform
    let camRightY = t.columns.0.y
    let camUpY = t.columns.1.y

    let orientation: CGImagePropertyOrientation
    let isPortrait: Bool
    if camRightY < -0.5 {
      orientation = .right
      isPortrait = true
    } else if camRightY > 0.5 {
      orientation = .left
      isPortrait = true
    } else if camUpY < -0.5 {
      orientation = .down
      isPortrait = false
    } else {
      orientation = .up
      isPortrait = false
    }

    let fitW: Float
    let padX: Float
    if isPortrait {
      let computedFit = Float(round(Double(Self.modelHeight) * Double(imgH) / Double(imgW)))
      fitW = max(120.0, min(Float(Self.modelWidth), computedFit))
      padX = floor((Float(Self.modelWidth) - fitW) * 0.5)
    } else {
      fitW = Float(Self.modelWidth)
      padX = 0.0
    }

    let oriented = CIImage(cvPixelBuffer: capturedImage).oriented(orientation)
    let extW = max(1.0, oriented.extent.width)
    let extH = max(1.0, oriented.extent.height)
    let normalized = oriented.transformed(
      by: CGAffineTransform(translationX: -oriented.extent.origin.x, y: -oriented.extent.origin.y)
    )
    let scaled = normalized.transformed(
      by: CGAffineTransform(
        scaleX: CGFloat(fitW) / extW,
        y: CGFloat(Self.modelHeight) / extH
      )
    )
    let prepared = scaled
      .transformed(by: CGAffineTransform(translationX: CGFloat(padX), y: 0))
      .clampedToExtent()
      .cropped(to: CGRect(x: 0, y: 0, width: Self.modelWidth, height: Self.modelHeight))

    ciContext.render(
      prepared,
      to: inputBuf,
      bounds: CGRect(x: 0, y: 0, width: Self.modelWidth, height: Self.modelHeight),
      colorSpace: CGColorSpaceCreateDeviceRGB()
    )

    var hasHighRes = false
    if captureKeyframe, let hiBuf = isPortrait ? hiPortraitBuf : hiLandscapeBuf {
      let hiW = isPortrait ? Self.highResPortraitWidth : Self.highResLandscapeWidth
      let hiH = isPortrait ? Self.highResPortraitHeight : Self.highResLandscapeHeight
      let hiPrepared = normalized
        .transformed(
          by: CGAffineTransform(
            scaleX: CGFloat(hiW) / extW,
            y: CGFloat(hiH) / extH
          )
        )
        .clampedToExtent()
        .cropped(to: CGRect(x: 0, y: 0, width: hiW, height: hiH))

      ciContext.render(
        hiPrepared,
        to: hiBuf,
        bounds: CGRect(x: 0, y: 0, width: hiW, height: hiH),
        colorSpace: CGColorSpaceCreateDeviceRGB()
      )
      hasHighRes = true
    }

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

    handoffSucceeded = true
    return DepthFramePacket(
      cameraTransform: t,
      intrinsics: frame.camera.intrinsics,
      imageWidth: Float(imgW),
      imageHeight: Float(imgH),
      orientation: orientation,
      fitWidth: fitW,
      padX: padX,
      featurePoints: sampledFeatures,
      anchorPoints: anchorPoints,
      planeSnapshots: planeSnapshots,
      captureKeyframe: captureKeyframe,
      captureDepthOnly: captureDepthOnly,
      hasHighResKeyframe: hasHighRes,
      highResIsPortrait: isPortrait
    )
  }

  func processPacket(_ packet: DepthFramePacket) -> CalibratedDepthBatch? {
    defer {
      lock.lock()
      _isBusy = false
      lock.unlock()
    }

    lock.lock()
    guard let activeModel = model, let inputBuf = inputBuffer else {
      lock.unlock()
      return nil
    }
    let hiPortraitBuf = highResPortraitBuffer
    let hiLandscapeBuf = highResLandscapeBuffer
    let cachedCal = lastValidCal
    lock.unlock()

    guard let provider = try? MLDictionaryFeatureProvider(dictionary: [
      "image": MLFeatureValue(pixelBuffer: inputBuf)
    ]),
    let output = try? activeModel.prediction(from: provider) else {
      return nil
    }

    let outputFeatureName = output.featureNames.contains("depth")
      ? "depth"
      : (output.featureNames.first ?? "depth")

    guard let depthBuf = output.featureValue(for: outputFeatureName)?.imageBufferValue else {
      return nil
    }

    CVPixelBufferLockBaseAddress(depthBuf, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(depthBuf, .readOnly) }

    CVPixelBufferLockBaseAddress(inputBuf, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(inputBuf, .readOnly) }

    let rgbBase = CVPixelBufferGetBaseAddress(inputBuf)
    let rgbW = CVPixelBufferGetWidth(inputBuf)
    let rgbH = CVPixelBufferGetHeight(inputBuf)
    let rgbBpr = CVPixelBufferGetBytesPerRow(inputBuf)

    @inline(__always)
    func sampleRGB(mx: Float, my: Float) -> SIMD3<Float> {
      guard let rgbBase = rgbBase, rgbW > 0, rgbH > 0 else {
        return SIMD3<Float>(0.85, 0.83, 0.80)
      }
      let px = max(0, min(rgbW - 1, Int(round(mx))))
      let py = max(0, min(rgbH - 1, Int(round(my))))
      let ptr = rgbBase.advanced(by: py * rgbBpr).assumingMemoryBound(to: UInt8.self)
      let off = px * 4
      let b = Float(ptr[off]) / 255.0
      let g = Float(ptr[off + 1]) / 255.0
      let r = Float(ptr[off + 2]) / 255.0
      return SIMD3<Float>(r, g, b)
    }

    guard let baseAddr = CVPixelBufferGetBaseAddress(depthBuf) else { return nil }
    let outW = CVPixelBufferGetWidth(depthBuf)
    let outH = CVPixelBufferGetHeight(depthBuf)
    let bytesPerRow = CVPixelBufferGetBytesPerRow(depthBuf)
    let pixelFmt = CVPixelBufferGetPixelFormatType(depthBuf)

    guard outW > 32, outH > 32 else { return nil }

    let scaleOutX = Float(outW) / Float(Self.modelWidth)
    let scaleOutY = Float(outH) / Float(Self.modelHeight)

    @inline(__always)
    func sampleDisparity(mx: Float, my: Float) -> Float? {
      let ox = Int(round(mx * scaleOutX))
      let oy = Int(round(my * scaleOutY))
      guard ox >= 0, ox < outW, oy >= 0, oy < outH else { return nil }

      let val: Float
      if pixelFmt == kCVPixelFormatType_OneComponent16Half ||
         pixelFmt == kCVPixelFormatType_DepthFloat16 ||
         pixelFmt == kCVPixelFormatType_DisparityFloat16 {
        let rowPtr = baseAddr.advanced(by: oy * bytesPerRow).assumingMemoryBound(to: UInt16.self)
        val = Self.float16BitsToFloat(rowPtr[ox])
      } else if pixelFmt == kCVPixelFormatType_OneComponent32Float ||
                pixelFmt == kCVPixelFormatType_DepthFloat32 ||
                pixelFmt == kCVPixelFormatType_DisparityFloat32 {
        let rowPtr = baseAddr.advanced(by: oy * bytesPerRow).assumingMemoryBound(to: Float.self)
        val = rowPtr[ox]
      } else if pixelFmt == kCVPixelFormatType_OneComponent8 {
        let rowPtr = baseAddr.advanced(by: oy * bytesPerRow).assumingMemoryBound(to: UInt8.self)
        val = Float(rowPtr[ox]) / 255.0
      } else {
        return nil
      }
      guard val.isFinite else { return nil }
      return val
    }

    // 1. Collect metric inverse-depth calibration pairs: (disparity d, metric invZ = 1 / Z)
    let invCamTransform = simd_inverse(packet.cameraTransform)
    let fx = packet.intrinsics[0][0]
    let fy = packet.intrinsics[1][1]
    let cx = packet.intrinsics[2][0]
    let cy = packet.intrinsics[2][1]
    guard fx > 1, fy > 1 else { return nil }

    var pairs: [(d: Float, invZ: Float)] = []
    pairs.reserveCapacity(400)

    func appendWorldMetricPoint(_ pWorld: SIMD3<Float>) {
      let pCam = invCamTransform * SIMD4<Float>(pWorld.x, pWorld.y, pWorld.z, 1.0)
      let depth = -pCam.z
      guard depth >= 0.35, depth <= 6.2 else { return }
      let u = fx * (pCam.x / depth) + cx
      let v = cy - fy * (pCam.y / depth)
      guard u >= 8, u <= packet.imageWidth - 8, v >= 8, v <= packet.imageHeight - 8 else { return }
      let mPt = Self.sensorToModel(
        u: u,
        v: v,
        origW: packet.imageWidth,
        origH: packet.imageHeight,
        orientation: packet.orientation,
        fitW: packet.fitWidth,
        padX: packet.padX
      )
      guard mPt.x >= packet.padX + 6, mPt.x <= packet.padX + packet.fitWidth - 6,
            mPt.y >= 6, mPt.y <= Float(Self.modelHeight) - 6,
            let d = sampleDisparity(mx: mPt.x, my: mPt.y) else {
        return
      }
      pairs.append((d: d, invZ: 1.0 / depth))
    }

    for pt in packet.featurePoints {
      appendWorldMetricPoint(pt)
    }
    for pt in packet.anchorPoints {
      appendWorldMetricPoint(pt)
    }

    // Analytical ray hits against ARKit planes (gives dense metric anchors on floors/walls)
    if !packet.planeSnapshots.isEmpty {
      let camOrigin = SIMD3<Float>(
        packet.cameraTransform.columns.3.x,
        packet.cameraTransform.columns.3.y,
        packet.cameraTransform.columns.3.z
      )
      let xStart = packet.padX + 16
      let xEnd = packet.padX + packet.fitWidth - 16
      let yStart: Float = 20
      let yEnd = Float(Self.modelHeight) - 20
      if xEnd > xStart + 20 {
        for gx in 0..<8 {
          let mx = xStart + (Float(gx) + 0.5) * (xEnd - xStart) / 8.0
          for gy in 0..<8 {
            let my = yStart + (Float(gy) + 0.5) * (yEnd - yStart) / 8.0
            guard let d = sampleDisparity(mx: mx, my: my) else { continue }
            let sPt = Self.modelToSensor(
              mx: mx,
              my: my,
              origW: packet.imageWidth,
              origH: packet.imageHeight,
              orientation: packet.orientation,
              fitW: packet.fitWidth,
              padX: packet.padX
            )
            let rayCam = simd_normalize(SIMD3<Float>(
              (sPt.x - cx) / fx,
              (cy - sPt.y) / fy,
              -1.0
            ))
            let rayWorld4 = packet.cameraTransform * SIMD4<Float>(rayCam.x, rayCam.y, rayCam.z, 0.0)
            let rayWorld = simd_normalize(SIMD3<Float>(rayWorld4.x, rayWorld4.y, rayWorld4.z))

            var bestDepth: Float = Float.greatestFiniteMagnitude
            for plane in packet.planeSnapshots {
              let denom = simd_dot(rayWorld, plane.normalWorld)
              guard abs(denom) > 0.25 else { continue }
              let tHit = simd_dot(plane.center - camOrigin, plane.normalWorld) / denom
              guard tHit >= 0.4, tHit <= 5.8, tHit < bestDepth else { continue }
              let hitWorld = camOrigin + rayWorld * tHit
              let invPlane = simd_inverse(plane.transform)
              let local = invPlane * SIMD4<Float>(hitWorld.x, hitWorld.y, hitWorld.z, 1.0)
              if abs(local.x) <= plane.width * 0.46 && abs(local.z) <= plane.height * 0.46 {
                let pCam = invCamTransform * SIMD4<Float>(hitWorld.x, hitWorld.y, hitWorld.z, 1.0)
                let camDepth = -pCam.z
                if camDepth >= 0.4 && camDepth <= 5.8 {
                  bestDepth = camDepth
                }
              }
            }
            if bestDepth < Float.greatestFiniteMagnitude {
              pairs.append((d: d, invZ: 1.0 / bestDepth))
            }
          }
        }
      }
    }

    let cal: (a: Float, b: Float, inlierCount: Int, medianRelError: Float)
    var usedFallbackCal = false
    if let directCal = Self.calibrateInverseDepth(pairs) {
      cal = directCal
      if directCal.medianRelError < 0.12 {
        lock.lock()
        lastValidCal = (a: directCal.a, b: directCal.b)
        lock.unlock()
      }
    } else if packet.captureKeyframe, let prev = cachedCal {
      cal = (a: prev.a, b: prev.b, inlierCount: 0, medianRelError: 0.145)
      usedFallbackCal = true
    } else {
      return nil
    }

    // 2. Unproject dense, edge-filtered metric 3D samples with surface normals
    let xMin = packet.padX + 8
    let xMax = packet.padX + packet.fitWidth - 8
    let yMin: Float = 8
    let yMax = Float(Self.modelHeight) - 8
    guard xMax > xMin + 24, yMax > yMin + 24 else { return nil }

    let cols = 44
    let rows = 32
    let step: Float = 4.0
    let camPos = SIMD3<Float>(
      packet.cameraTransform.columns.3.x,
      packet.cameraTransform.columns.3.y,
      packet.cameraTransform.columns.3.z
    )

    @inline(__always)
    func unprojectModelPoint(mx: Float, my: Float) -> (world: SIMD3<Float>, depth: Float)? {
      guard let d = sampleDisparity(mx: mx, my: my) else { return nil }
      let invZ = cal.a * d + cal.b
      guard invZ > 0.14 else { return nil }
      let z = 1.0 / invZ
      guard z >= 0.45 && z <= 5.8 else { return nil }

      let sPt = Self.modelToSensor(
        mx: mx,
        my: my,
        origW: packet.imageWidth,
        origH: packet.imageHeight,
        orientation: packet.orientation,
        fitW: packet.fitWidth,
        padX: packet.padX
      )
      let xCam = ((sPt.x - cx) / fx) * z
      let yCam = ((cy - sPt.y) / fy) * z
      let pW = packet.cameraTransform * SIMD4<Float>(xCam, yCam, -z, 1.0)
      return (SIMD3<Float>(pW.x, pW.y, pW.z), z)
    }

    var samples: [DepthPointSample] = []
    samples.reserveCapacity(cols * rows)
    let pCols = cols
    let pRows = rows
    let pCount = pCols * pRows
    var previewPoints = [SIMD3<Float>](repeating: .zero, count: pCount)
    var previewNormals = [SIMD3<Float>](repeating: SIMD3<Float>(0, 1, 0), count: pCount)
    var previewDepths = [Float](repeating: 0, count: pCount)
    let conf = max(0.35, min(1.0, 1.0 - cal.medianRelError * 3.5))

    for gx in 0..<cols {
      let mx = xMin + (Float(gx) + 0.5) * (xMax - xMin) / Float(cols)
      for gy in 0..<rows {
        let my = yMin + (Float(gy) + 0.5) * (yMax - yMin) / Float(rows)
        guard let cRes = unprojectModelPoint(mx: mx, my: my),
              let lRes = unprojectModelPoint(mx: mx - step, my: my),
              let rRes = unprojectModelPoint(mx: mx + step, my: my),
              let uRes = unprojectModelPoint(mx: mx, my: my - step),
              let dRes = unprojectModelPoint(mx: mx, my: my + step) else {
          continue
        }

        // Flying-pixel depth discontinuity rejection
        let relGrad = max(abs(rRes.depth - lRes.depth), abs(dRes.depth - uRes.depth)) / cRes.depth
        guard relGrad <= 0.16 else { continue }

        let tangentX = rRes.world - lRes.world
        let tangentY = dRes.world - uRes.world
        let crossN = simd_cross(tangentX, tangentY)
        let crossLen = simd_length(crossN)
        guard crossLen > 1e-6 else { continue }

        var normal = crossN / crossLen
        if simd_dot(normal, camPos - cRes.world) < 0 {
          normal = -normal
        }

        let pIdx = gy * pCols + gx
        previewPoints[pIdx] = cRes.world
        previewNormals[pIdx] = normal
        previewDepths[pIdx] = cRes.depth

        let kind: SurfaceKind
        if abs(normal.y) > 0.80 {
          if cRes.world.y < camPos.y - 0.48 {
            kind = .floor
          } else if cRes.world.y > camPos.y + 0.30 {
            kind = .ceiling
          } else {
            kind = .surface
          }
        } else if abs(normal.y) < 0.35 {
          kind = .wall
        } else {
          continue
        }

        if !usedFallbackCal {
          let distFactor: Float = cRes.depth <= 2.8 ? 1.0 : (cRes.depth <= 4.0 ? 0.50 : 0.22)
          let sampleConf = conf * distFactor

          samples.append(DepthPointSample(
            position: cRes.world,
            normal: normal,
            color: sampleRGB(mx: mx, my: my),
            kind: kind,
            confidence: sampleConf
          ))
        }
      }
    }

    guard !samples.isEmpty || usedFallbackCal else { return nil }

    var capturedKeyframe: CapturedDepthKeyframe? = nil
    var capturedDepthOnly: CapturedDepthKeyframe? = nil
    var kfRejectedReason: String? = nil
    var depthOnlyRejectedReason: String? = nil
    if packet.captureKeyframe && cal.medianRelError < 0.18 {
      var encodedJPEG: (data: Data, width: Int, height: Int, uvIsUnpadded: Bool, cropX0: Int)? = nil
      if packet.hasHighResKeyframe,
         let hiBuf = packet.highResIsPortrait ? hiPortraitBuf : hiLandscapeBuf {
        CVPixelBufferLockBaseAddress(hiBuf, .readOnly)
        if let hiRes = ScanMeshBuilder.encodeFullJPEG(pixelBuf: hiBuf, quality: 0.85) {
          encodedJPEG = (data: hiRes.data, width: hiRes.width, height: hiRes.height, uvIsUnpadded: true, cropX0: 0)
        }
        CVPixelBufferUnlockBaseAddress(hiBuf, .readOnly)
      }
      if encodedJPEG == nil,
         let cropped = ScanMeshBuilder.encodeCroppedJPEG(
           inputBuf: inputBuf,
           padX: packet.padX,
           fitWidth: packet.fitWidth
         ) {
        encodedJPEG = (data: cropped.data, width: cropped.width, height: cropped.height, uvIsUnpadded: false, cropX0: cropped.cropX0)
      }

      if let texJPEG = encodedJPEG {
        let isPortrait = packet.fitWidth < Float(Self.modelWidth) * 0.9
        let gridCols = isPortrait ? 96 : 128
        let gridRows = isPortrait ? 128 : 96
        let totalGrid = gridCols * gridRows
        let kfStep: Float = 3.0

        var worldPoints = [SIMD3<Float>](repeating: .zero, count: totalGrid)
        var worldNormals = [SIMD3<Float>](repeating: SIMD3<Float>(0, 1, 0), count: totalGrid)
        var depths = [Float](repeating: 0, count: totalGrid)
        var rgbGrid = [SIMD3<Float>](repeating: .zero, count: totalGrid)
        var uvGrid = [SIMD2<Float>](repeating: .zero, count: totalGrid)
        var validGridCount = 0

        for gy in 0..<gridRows {
          let my = yMin + (Float(gy) + 0.5) * (yMax - yMin) / Float(gridRows)
          for gx in 0..<gridCols {
            let mx = xMin + (Float(gx) + 0.5) * (xMax - xMin) / Float(gridCols)
            let idx = gy * gridCols + gx

            let uCoord: Float
            let vCoord: Float
            if texJPEG.uvIsUnpadded {
              uCoord = max(0.0, min(1.0, (mx - packet.padX) / max(1.0, packet.fitWidth)))
              vCoord = max(0.0, min(1.0, my / Float(Self.modelHeight)))
            } else {
              uCoord = max(0.0, min(1.0, (mx - Float(texJPEG.cropX0)) / Float(texJPEG.width)))
              vCoord = max(0.0, min(1.0, my / Float(texJPEG.height)))
            }
            uvGrid[idx] = SIMD2<Float>(uCoord, vCoord)
            rgbGrid[idx] = sampleRGB(mx: mx, my: my)

            guard let cRes = unprojectModelPoint(mx: mx, my: my) else {
              continue
            }

            var normal = simd_normalize(camPos - cRes.world)
            if let lRes = unprojectModelPoint(mx: mx - kfStep, my: my),
               let rRes = unprojectModelPoint(mx: mx + kfStep, my: my),
               let uRes = unprojectModelPoint(mx: mx, my: my - kfStep),
               let dRes = unprojectModelPoint(mx: mx, my: my + kfStep) {
              let tangentX = rRes.world - lRes.world
              let tangentY = dRes.world - uRes.world
              let crossN = simd_cross(tangentX, tangentY)
              let crossLen = simd_length(crossN)
              if crossLen > 1e-6 {
                var n = crossN / crossLen
                if simd_dot(n, camPos - cRes.world) < 0 {
                  n = -n
                }
                normal = n
              }
            }

            worldPoints[idx] = cRes.world
            worldNormals[idx] = normal
            depths[idx] = cRes.depth
            validGridCount += 1
          }
        }

        if usedFallbackCal && validGridCount < 40 {
          return nil
        }

        let rawFwd = SIMD3<Float>(
          -packet.cameraTransform.columns.2.x,
          -packet.cameraTransform.columns.2.y,
          -packet.cameraTransform.columns.2.z
        )
        let fLen = simd_length(rawFwd)
        let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)

        capturedKeyframe = CapturedDepthKeyframe(
          jpegData: texJPEG.data,
          texWidth: texJPEG.width,
          texHeight: texJPEG.height,
          uvIsUnpadded: texJPEG.uvIsUnpadded,
          cropX0: texJPEG.cropX0,
          gridCols: gridCols,
          gridRows: gridRows,
          worldPoints: worldPoints,
          worldNormals: worldNormals,
          depths: depths,
          rgbGrid: rgbGrid,
          uvGrid: uvGrid,
          cameraPos: camPos,
          cameraFwd: camFwd,
          cameraTransform: packet.cameraTransform,
          invCameraTransform: invCamTransform,
          intrinsics: packet.intrinsics,
          imageWidth: packet.imageWidth,
          imageHeight: packet.imageHeight,
          orientation: packet.orientation,
          fitWidth: packet.fitWidth,
          padX: packet.padX,
          medianRelError: cal.medianRelError
        )
      } else {
        kfRejectedReason = "jpeg_encode_failed"
      }
    } else if packet.captureKeyframe {
      kfRejectedReason = "high_cal_error"
    } else if packet.captureDepthOnly && cal.medianRelError < 0.14 {
      let isPortrait = packet.fitWidth < Float(Self.modelWidth) * 0.9
      let gridCols = isPortrait ? 48 : 64
      let gridRows = isPortrait ? 64 : 48
      let totalGrid = gridCols * gridRows
      let kfStep: Float = 3.0

      var worldPoints = [SIMD3<Float>](repeating: .zero, count: totalGrid)
      var worldNormals = [SIMD3<Float>](repeating: SIMD3<Float>(0, 1, 0), count: totalGrid)
      var depths = [Float](repeating: 0, count: totalGrid)
      var rgbGrid = [SIMD3<Float>](repeating: .zero, count: totalGrid)

      for gy in 0..<gridRows {
        let my = yMin + (Float(gy) + 0.5) * (yMax - yMin) / Float(gridRows)
        for gx in 0..<gridCols {
          let mx = xMin + (Float(gx) + 0.5) * (xMax - xMin) / Float(gridCols)
          let idx = gy * gridCols + gx
          rgbGrid[idx] = sampleRGB(mx: mx, my: my)

          guard let cRes = unprojectModelPoint(mx: mx, my: my) else {
            continue
          }

          var normal = simd_normalize(camPos - cRes.world)
          if let lRes = unprojectModelPoint(mx: mx - kfStep, my: my),
             let rRes = unprojectModelPoint(mx: mx + kfStep, my: my),
             let uRes = unprojectModelPoint(mx: mx, my: my - kfStep),
             let dRes = unprojectModelPoint(mx: mx, my: my + kfStep) {
            let tangentX = rRes.world - lRes.world
            let tangentY = dRes.world - uRes.world
            let crossN = simd_cross(tangentX, tangentY)
            let crossLen = simd_length(crossN)
            if crossLen > 1e-6 {
              var n = crossN / crossLen
              if simd_dot(n, camPos - cRes.world) < 0 {
                n = -n
              }
              normal = n
            }
          }

          worldPoints[idx] = cRes.world
          worldNormals[idx] = normal
          depths[idx] = cRes.depth
        }
      }

      let rawFwd = SIMD3<Float>(
        -packet.cameraTransform.columns.2.x,
        -packet.cameraTransform.columns.2.y,
        -packet.cameraTransform.columns.2.z
      )
      let fLen = simd_length(rawFwd)
      let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)

      capturedDepthOnly = CapturedDepthKeyframe(
        jpegData: Data(),
        texWidth: 0,
        texHeight: 0,
        uvIsUnpadded: true,
        cropX0: 0,
        gridCols: gridCols,
        gridRows: gridRows,
        worldPoints: worldPoints,
        worldNormals: worldNormals,
        depths: depths,
        rgbGrid: rgbGrid,
        uvGrid: [],
        cameraPos: camPos,
        cameraFwd: camFwd,
        cameraTransform: packet.cameraTransform,
        invCameraTransform: invCamTransform,
        intrinsics: packet.intrinsics,
        imageWidth: packet.imageWidth,
        imageHeight: packet.imageHeight,
        orientation: packet.orientation,
        fitWidth: packet.fitWidth,
        padX: packet.padX,
        medianRelError: cal.medianRelError
      )
    } else if packet.captureDepthOnly {
      depthOnlyRejectedReason = "high_cal_error"
    }

    lock.lock()
    _hasProducedDepth = true
    lock.unlock()

    let previewGrid = LiveDepthPreviewGrid(
      cols: pCols,
      rows: pRows,
      worldPoints: previewPoints,
      worldNormals: previewNormals,
      depths: previewDepths,
      cameraPos: camPos
    )

    return CalibratedDepthBatch(
      samples: samples,
      calibrationError: cal.medianRelError,
      inlierCount: cal.inlierCount,
      keyframe: capturedKeyframe,
      depthOnlyFrame: capturedDepthOnly,
      previewGrid: previewGrid,
      kfRejectedReason: kfRejectedReason,
      depthOnlyRejectedReason: depthOnlyRejectedReason
    )
  }

  // MARK: - Orientation-Exact Sensor <-> Model Coordinate Mapping

  static func sensorToModel(
    u: Float,
    v: Float,
    origW: Float,
    origH: Float,
    orientation: CGImagePropertyOrientation,
    fitW: Float,
    padX: Float
  ) -> SIMD2<Float> {
    let h = Float(modelHeight)
    let w = Float(modelWidth)
    switch orientation {
    case .right:
      return SIMD2<Float>(padX + (1.0 - v / origH) * fitW, (u / origW) * h)
    case .left:
      return SIMD2<Float>(padX + (v / origH) * fitW, (1.0 - u / origW) * h)
    case .down:
      return SIMD2<Float>((1.0 - u / origW) * w, (1.0 - v / origH) * h)
    default:
      return SIMD2<Float>((u / origW) * w, (v / origH) * h)
    }
  }

  static func modelToSensor(
    mx: Float,
    my: Float,
    origW: Float,
    origH: Float,
    orientation: CGImagePropertyOrientation,
    fitW: Float,
    padX: Float
  ) -> SIMD2<Float> {
    let h = Float(modelHeight)
    let w = Float(modelWidth)
    switch orientation {
    case .right:
      return SIMD2<Float>((my / h) * origW, (1.0 - (mx - padX) / fitW) * origH)
    case .left:
      return SIMD2<Float>((1.0 - my / h) * origW, ((mx - padX) / fitW) * origH)
    case .down:
      return SIMD2<Float>((1.0 - mx / w) * origW, (1.0 - my / h) * origH)
    default:
      return SIMD2<Float>((mx / w) * origW, (my / h) * origH)
    }
  }

  // MARK: - RANSAC + OLS Inverse-Depth Calibration (1/Z = a*d + b)

  private static func calibrateInverseDepth(_ pairs: [(d: Float, invZ: Float)]) -> (a: Float, b: Float, inlierCount: Int, medianRelError: Float)? {
    guard pairs.count >= 8 else { return nil }

    var minD = Float.greatestFiniteMagnitude
    var maxD = -Float.greatestFiniteMagnitude
    var minInvZ = Float.greatestFiniteMagnitude
    var maxInvZ = -Float.greatestFiniteMagnitude
    for p in pairs {
      if p.d < minD { minD = p.d }
      if p.d > maxD { maxD = p.d }
      if p.invZ < minInvZ { minInvZ = p.invZ }
      if p.invZ > maxInvZ { maxInvZ = p.invZ }
    }
    guard (maxD - minD) > 1e-4, (maxInvZ - minInvZ) > 0.03 else { return nil }

    var bestInliers: [Int] = []
    let n = pairs.count
    let maxTrials = min(80, n * (n - 1) / 2)
    let strideA = max(1, n / 17)
    let strideB = max(1, n / 13)

    for t in 0..<maxTrials {
      let i1 = (t * strideA) % n
      let i2 = (i1 + 1 + ((t * strideB) % max(1, n - 1))) % n
      if i1 == i2 { continue }
      let p1 = pairs[i1]
      let p2 = pairs[i2]
      let dd = p2.d - p1.d
      guard abs(dd) > 1e-4 else { continue }
      let a = (p2.invZ - p1.invZ) / dd
      guard a > 0 else { continue }
      let b = p1.invZ - a * p1.d

      var inliers: [Int] = []
      inliers.reserveCapacity(n)
      for idx in 0..<n {
        let p = pairs[idx]
        let predInvZ = a * p.d + b
        guard predInvZ > 0.12 else { continue }
        let predZ = 1.0 / predInvZ
        let trueZ = 1.0 / p.invZ
        if abs(predZ - trueZ) / trueZ < 0.20 {
          inliers.append(idx)
        }
      }
      if inliers.count > bestInliers.count {
        bestInliers = inliers
      }
    }

    guard bestInliers.count >= 6 else { return nil }

    // OLS refinement on RANSAC inliers
    var sumD: Double = 0
    var sumY: Double = 0
    for idx in bestInliers {
      sumD += Double(pairs[idx].d)
      sumY += Double(pairs[idx].invZ)
    }
    let countD = Double(bestInliers.count)
    let meanD = sumD / countD
    let meanY = sumY / countD

    var num: Double = 0
    var den: Double = 0
    for idx in bestInliers {
      let dd = Double(pairs[idx].d) - meanD
      let dy = Double(pairs[idx].invZ) - meanY
      num += dd * dy
      den += dd * dd
    }
    guard den > 1e-9 else { return nil }
    let a = Float(num / den)
    guard a > 0 else { return nil }
    let b = Float(meanY - Double(a) * meanD)

    var finalInliers = 0
    var relErrors: [Float] = []
    relErrors.reserveCapacity(n)
    for p in pairs {
      let predInvZ = a * p.d + b
      guard predInvZ > 0.12 else { continue }
      let predZ = 1.0 / predInvZ
      let trueZ = 1.0 / p.invZ
      let rel = abs(predZ - trueZ) / trueZ
      if rel < 0.20 {
        finalInliers += 1
        relErrors.append(rel)
      }
    }

    let inlierRatio = Float(finalInliers) / Float(n)
    guard finalInliers >= 6, inlierRatio >= 0.35, !relErrors.isEmpty else { return nil }
    relErrors.sort()
    let medianErr = relErrors[relErrors.count / 2]
    guard medianErr < 0.20 else { return nil }

    return (a: a, b: b, inlierCount: finalInliers, medianRelError: medianErr)
  }

  /// IEEE-754 binary16 -> binary32 decoder (safe across arm64 and x86_64).
  @inline(__always)
  static func float16BitsToFloat(_ bits: UInt16) -> Float {
    let sign = UInt32(bits & 0x8000) << 16
    let exp = UInt32((bits >> 10) & 0x1F)
    let mant = UInt32(bits & 0x03FF)

    if exp == 0 {
      if mant == 0 {
        return Float(bitPattern: sign)
      }
      // Subnormal half-float
      var m = mant
      var e: Int32 = -14
      while (m & 0x0400) == 0 {
        m <<= 1
        e -= 1
      }
      m &= 0x03FF
      let fExp = UInt32(e + 127) << 23
      let fMant = m << 13
      return Float(bitPattern: sign | fExp | fMant)
    } else if exp == 31 {
      let fExp = UInt32(0xFF) << 23
      let fMant = mant << 13
      return Float(bitPattern: sign | fExp | fMant)
    } else {
      let fExp = UInt32(exp + 112) << 23
      let fMant = mant << 13
      return Float(bitPattern: sign | fExp | fMant)
    }
  }
}
