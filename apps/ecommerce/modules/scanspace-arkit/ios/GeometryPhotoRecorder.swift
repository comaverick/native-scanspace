import Foundation
import ARKit
import CoreImage
import ImageIO
import simd

/// Extra photos for the cloud's shape step, besides the scan's texture photos: while the phone moves to a new view,
/// the sharpest frame of a short moment every few hundred milliseconds. At most `maxPhotos` are kept: past that, each new
/// one takes the place of the photo most like another, so a long walk is covered to its end. Each photo is written to
/// disk as soon as it is encoded; only its pose stays in memory. At the end they are packed into `raw_geo.scraw`
/// (SCR1, header `kind: "geometry"`), uploaded beside `raw_scan.scraw`.
///
/// `offer` runs on the main thread (ARSession delegate); encoding runs on a serial background queue, one at a time.
final class GeometryPhotoRecorder {
  static let maxPhotos = 240
  /// Packed file limit: the storage upload limit is 50 MB.
  static let maxFileBytes = 45_000_000
  private static let minIntervalSec: TimeInterval = 0.35
  private static let minMoveM: Float = 0.08
  private static let minTurnCos: Float = cos(6.0 * Float.pi / 180.0)
  /// Longest side of the saved photo: what the cloud depth model works at.
  private static let longSide: CGFloat = 1008
  private static let quality: CGFloat = 0.78

  private struct Entry {
    let url: URL
    let bytes: Int
    let width: Int
    let height: Int
    let cameraTransform: simd_float4x4
    let intrinsics: simd_float3x3
    let imageWidth: Int
    let imageHeight: Int
    let orientation: CGImagePropertyOrientation
  }

  private let picker = SharpestFramePicker()
  private let queue = DispatchQueue(label: "scanspace.geometry-photos", qos: .utility)
  private let ciContext = CIContext(options: [.cacheIntermediates: false])
  private let lock = NSLock()
  private var entries: [Entry] = []
  /// Photos saved in this scan, dropped ones too: names are never used twice (the app sends photos while the scan runs).
  private var savedCount = 0
  private var encoding = false
  private var lastAt: TimeInterval = 0
  private var lastPos: SIMD3<Float>?
  private var lastFwd: SIMD3<Float>?
  private var dir: URL?
  private var generation = 0

  var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return entries.count
  }

  /// The photos saved so far (file URL, file name, size), so the app can send them while the scan goes on.
  func writtenFiles() -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    return entries.map { ["uri": $0.url.absoluteString, "file": $0.url.lastPathComponent, "bytes": $0.bytes] }
  }

  /// A new scan: forgets the photos of the last one and removes their files.
  func reset() {
    picker.reset()
    lock.lock()
    generation += 1
    let old = dir
    entries.removeAll()
    savedCount = 0
    encoding = false
    dir = nil
    lock.unlock()
    lastAt = 0
    lastPos = nil
    lastFwd = nil
    if let old = old { try? FileManager.default.removeItem(at: old) }
  }

  /// Called for every camera frame while scanning. `busy` is true while the texture photo picker holds a frame, so the
  /// two never keep camera frames at the same time.
  func offer(_ frame: ARFrame, isTracking: Bool, isSteady: Bool, busy: Bool, linearSpeed: Float, angularSpeed: Float) {
    guard isTracking, !busy else {
      picker.cancel()
      return
    }
    lock.lock()
    let isEncoding = encoding
    lock.unlock()

    let now = frame.timestamp
    if !picker.isOpen {
      guard !isEncoding, now - lastAt >= Self.minIntervalSec, isNewView(frame.camera.transform) else { return }
      picker.open(at: now)
    }
    guard let picked = picker.offer(frame, isSteady: isSteady, linearSpeed: linearSpeed, angularSpeed: angularSpeed) else { return }
    lastAt = now
    let t = picked.camera.transform
    lastPos = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    lastFwd = Self.forward(t)
    save(picked)
  }

  private func isNewView(_ t: simd_float4x4) -> Bool {
    guard let p = lastPos, let f = lastFwd else { return true }
    let pos = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    return simd_distance(pos, p) >= Self.minMoveM || simd_dot(Self.forward(t), f) <= Self.minTurnCos
  }

  private static func forward(_ t: simd_float4x4) -> SIMD3<Float> {
    let f = SIMD3<Float>(-t.columns.2.x, -t.columns.2.y, -t.columns.2.z)
    let l = simd_length(f)
    return l > 1e-4 ? f / l : SIMD3<Float>(0, 0, -1)
  }

  /// Upright orientation of the sensor image, the same rule as the depth model's input.
  private static func orientation(of t: simd_float4x4) -> CGImagePropertyOrientation {
    if t.columns.0.y < -0.5 { return .right }
    if t.columns.0.y > 0.5 { return .left }
    if t.columns.1.y < -0.5 { return .down }
    return .up
  }

  private func save(_ frame: ARFrame) {
    let image = frame.capturedImage
    let transform = frame.camera.transform
    let intrinsics = frame.camera.intrinsics
    let imgW = CVPixelBufferGetWidth(image)
    let imgH = CVPixelBufferGetHeight(image)
    let orientation = Self.orientation(of: transform)
    lock.lock()
    encoding = true
    let gen = generation
    if dir == nil {
      let d = FileManager.default.temporaryDirectory.appendingPathComponent("scanspace-geo-\(UUID().uuidString)", isDirectory: true)
      try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
      dir = d
    }
    let folder = dir
    let index = savedCount
    savedCount += 1
    lock.unlock()

    queue.async { [weak self] in
      guard let self = self else { return }
      var entry: Entry? = nil
      autoreleasepool {
        let oriented = CIImage(cvPixelBuffer: image).oriented(orientation)
        let ext = oriented.extent
        let scale = Self.longSide / max(ext.width, ext.height)
        let scaled = oriented
          .transformed(by: CGAffineTransform(translationX: -ext.origin.x, y: -ext.origin.y))
          .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let w = Int((ext.width * scale).rounded())
        let h = Int((ext.height * scale).rounded())
        let cropped = scaled.cropped(to: CGRect(x: 0, y: 0, width: w, height: h))
        let options: [CIImageRepresentationOption: Any] = [
          CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): Self.quality
        ]
        guard let folder = folder,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let data = self.ciContext.jpegRepresentation(of: cropped, colorSpace: space, options: options) else { return }
        let url = folder.appendingPathComponent(String(format: "geo_%03d.jpg", index))
        guard (try? data.write(to: url, options: .atomic)) != nil else { return }
        entry = Entry(url: url, bytes: data.count, width: w, height: h, cameraTransform: transform, intrinsics: intrinsics,
                      imageWidth: imgW, imageHeight: imgH, orientation: orientation)
      }
      var dropped: URL? = nil
      self.lock.lock()
      if self.generation == gen {
        if let e = entry {
          self.entries.append(e)
          if self.entries.count > Self.maxPhotos {
            dropped = self.entries.remove(at: Self.mostRepeated(self.entries.map { $0.cameraTransform })).url
          }
        }
        self.encoding = false
      }
      self.lock.unlock()
      if let url = dropped { try? FileManager.default.removeItem(at: url) }
    }
  }

  /// The photo the others can best do without: of the two views most alike (place and direction), the one that also
  /// has the closer third view.
  private static func mostRepeated(_ views: [simd_float4x4]) -> Int {
    let places = views.map { SIMD3<Float>($0.columns.3.x, $0.columns.3.y, $0.columns.3.z) }
    let looks = views.map { forward($0) }
    var best = 0
    var bestNearest = Float.greatestFiniteMagnitude
    var bestSecond = Float.greatestFiniteMagnitude
    for i in 0..<views.count {
      var nearest = Float.greatestFiniteMagnitude
      var second = Float.greatestFiniteMagnitude
      for j in 0..<views.count where j != i {
        // in steps of a "new view": 8 cm or 6 degrees
        let turn = acos(max(-1, min(1, simd_dot(looks[i], looks[j])))) / acos(minTurnCos)
        let d = simd_distance(places[i], places[j]) / minMoveM + turn
        if d < nearest {
          second = nearest
          nearest = d
        } else if d < second {
          second = d
        }
      }
      if nearest < bestNearest || (nearest == bestNearest && second < bestSecond) {
        best = i
        bestNearest = nearest
        bestSecond = second
      }
    }
    return best
  }

  /// Packs the photos into `raw_geo.scraw` in `scanDir`, streamed from disk. Positions are in the same room
  /// coordinates as `raw_scan.scraw` (`minX` / `floorY` / `minZ` in the header, like there). nil without photos.
  func writeBundle(to scanDir: URL, floorY: Float, minX: Float, minZ: Float) -> (url: URL, bytes: Int, count: Int)? {
    queue.sync {}  // the last photo finishes encoding
    lock.lock()
    var picked = entries
    lock.unlock()
    guard !picked.isEmpty else { return nil }
    // Over the size limit: an even spread of the photos
    let total = picked.reduce(0) { $0 + $1.bytes }
    if total > Self.maxFileBytes {
      let all = picked
      let keep = max(1, Int(Double(all.count) * Double(Self.maxFileBytes) / Double(total)))
      picked = (0..<keep).map { all[min(all.count - 1, $0 * all.count / keep)] }
    }

    var headers: [[String: Any]] = []
    var offset = 0
    for e in picked {
      let ct = e.cameraTransform
      let k = e.intrinsics
      headers.append([
        "jpegOffset": offset,
        "jpegLength": e.bytes,
        "file": e.url.lastPathComponent,
        "texWidth": e.width,
        "texHeight": e.height,
        "cameraTransform": [
          ct.columns.0.x, ct.columns.0.y, ct.columns.0.z, ct.columns.0.w,
          ct.columns.1.x, ct.columns.1.y, ct.columns.1.z, ct.columns.1.w,
          ct.columns.2.x, ct.columns.2.y, ct.columns.2.z, ct.columns.2.w,
          ct.columns.3.x, ct.columns.3.y, ct.columns.3.z, ct.columns.3.w
        ],
        "intrinsics": [
          k.columns.0.x, k.columns.0.y, k.columns.0.z,
          k.columns.1.x, k.columns.1.y, k.columns.1.z,
          k.columns.2.x, k.columns.2.y, k.columns.2.z
        ],
        "imageWidth": e.imageWidth,
        "imageHeight": e.imageHeight,
        "orientation": Int(e.orientation.rawValue)
      ])
      offset += e.bytes
    }
    let header: [String: Any] = ["version": 1, "kind": "geometry", "floorY": floorY, "minX": minX, "minZ": minZ, "keyframes": headers]
    guard let headerData = try? JSONSerialization.data(withJSONObject: header, options: []) else { return nil }

    let url = scanDir.appendingPathComponent("raw_geo.scraw")
    FileManager.default.createFile(atPath: url.path, contents: nil)
    guard let out = try? FileHandle(forWritingTo: url) else { return nil }
    defer { try? out.close() }
    var prefix = Data()
    for v in [UInt32(0x53435231), UInt32(1), UInt32(headerData.count)] {
      var le = v.littleEndian
      withUnsafeBytes(of: &le) { prefix.append(contentsOf: $0) }
    }
    prefix.append(headerData)
    out.write(prefix)
    var written = prefix.count
    for e in picked {
      guard let data = try? Data(contentsOf: e.url), data.count == e.bytes else {
        try? FileManager.default.removeItem(at: url)
        return nil
      }
      out.write(data)
      written += data.count
    }
    return (url: url, bytes: written, count: picked.count)
  }

  func exportDictionary() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    return ["photos": entries.count, "megabytes": (Double(entries.reduce(0) { $0 + $1.bytes }) / 1e5).rounded() / 10]
  }
}
