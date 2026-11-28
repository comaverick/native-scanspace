import ExpoModulesCore
import UIKit
import ARKit
import SceneKit

#if canImport(RoomPlan) && !targetEnvironment(simulator)
import RoomPlan
#endif

private struct DetectedPlaneSnapshot {
  let id: UUID
  let kind: String // "floor", "wall", "ceiling", "surface"
  let center: SIMD3<Float>
  let worldBoundaryXZ: [SIMD2<Float>]
  let minY: Float
  let maxY: Float
  let width: Float
  let height: Float
  let triangleCount: Int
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
  private var latestCameraY: Float = 1.4

  // Tier 2A: ARKit Live Surface Auto-Scan state (non-LiDAR iPhones like iPhone 14)
  private var detectedPlanes: [UUID: DetectedPlaneSnapshot] = [:]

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

  private func stopAllSessions() {
    arSceneView?.session.pause()
    arSceneView?.removeFromSuperview()
    arSceneView = nil
    reticleNode = nil
    ceilingGuideNode = nil
    detectedPlanes.removeAll()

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

  // MARK: - Tier 2A: ARKit Live Surface Auto-Scan (Non-LiDAR iPhones e.g. iPhone 14)

  private func startARKitAutoScanSession() {
    detectedPlanes.removeAll()
    detectedFloorY = nil
    latestCameraY = 1.4

    let sceneView = ARSCNView(frame: bounds)
    sceneView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    sceneView.delegate = self
    sceneView.session.delegate = self
    sceneView.session.delegateQueue = DispatchQueue.main
    sceneView.automaticallyUpdatesLighting = true
    sceneView.antialiasingMode = .multisampling4X
    sceneView.debugOptions = [ARSCNDebugOptions.showFeaturePoints]
    addSubview(sceneView)
    arSceneView = sceneView

    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.horizontal, .vertical]
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
      config.frameSemantics.insert(.sceneDepth)
    }
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])

    onTelemetry([
      "mode": "arkit-autoscan",
      "trackingState": "limited",
      "floorLocked": false,
      "liveDistance": 0,
      "liveCeilingHeight": 2.7,
      "cornerCount": 0,
      "wallCount": 0,
      "surfaceTriangles": 0,
      "estimatedArea": 0,
      "corners": [],
      "guidance": "Slowly pan your iPhone across the floor first, then sweep around each wall."
    ])
  }

  private func classifyPlane(_ planeAnchor: ARPlaneAnchor) -> String {
    if planeAnchor.alignment == .vertical {
      return "wall"
    }
    let y = planeAnchor.transform.columns.3.y
    if y > latestCameraY + 0.35 {
      return "ceiling"
    }
    if let existingFloorY = detectedFloorY {
      if abs(y - existingFloorY) <= 0.28 {
        return "floor"
      }
      if y < existingFloorY - 0.15 {
        return "floor"
      }
      return "surface"
    }
    if y < latestCameraY - 0.55 {
      return "floor"
    }
    return "surface"
  }

  private func colorsForPlaneKind(_ kind: String) -> (fill: UIColor, wire: UIColor) {
    switch kind {
    case "wall":
      return (
        UIColor(red: 0.91, green: 0.42, blue: 0.20, alpha: 0.24),
        UIColor(red: 1.0, green: 0.62, blue: 0.42, alpha: 0.88)
      )
    case "floor":
      return (
        UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 0.20),
        UIColor(red: 0.48, green: 0.96, blue: 0.66, alpha: 0.85)
      )
    case "ceiling":
      return (
        UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 0.16),
        UIColor(red: 0.49, green: 0.83, blue: 0.99, alpha: 0.80)
      )
    default:
      return (
        UIColor(red: 0.65, green: 0.55, blue: 0.98, alpha: 0.18),
        UIColor(red: 0.77, green: 0.71, blue: 0.99, alpha: 0.78)
      )
    }
  }

  private func buildPlaneSnapshot(from planeAnchor: ARPlaneAnchor, kind: String) -> DetectedPlaneSnapshot {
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

    if minY == Float.greatestFiniteMagnitude {
      minY = t.columns.3.y
      maxY = t.columns.3.y
    }

    let extentW: Float
    let extentH: Float
    if #available(iOS 16.0, *) {
      extentW = planeAnchor.planeExtent.width
      extentH = planeAnchor.planeExtent.height
    } else {
      extentW = planeAnchor.extent.x
      extentH = planeAnchor.extent.z
    }

    let center = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    return DetectedPlaneSnapshot(
      id: planeAnchor.identifier,
      kind: kind,
      center: center,
      worldBoundaryXZ: worldXZ,
      minY: minY,
      maxY: maxY,
      width: extentW,
      height: extentH,
      triangleCount: planeAnchor.geometry.triangleCount
    )
  }

  public func renderer(_ renderer: SCNSceneRenderer, didAdd node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan",
          let planeAnchor = anchor as? ARPlaneAnchor,
          let device = renderer.device,
          let fillGeo = ARSCNPlaneGeometry(device: device),
          let wireGeo = ARSCNPlaneGeometry(device: device) else {
      return
    }

    let kind = classifyPlane(planeAnchor)
    let palette = colorsForPlaneKind(kind)

    fillGeo.update(from: planeAnchor.geometry)
    let fillMat = SCNMaterial()
    fillMat.diffuse.contents = palette.fill
    fillMat.isDoubleSided = true
    fillMat.lightingModel = .constant
    fillMat.fillMode = .fill
    fillGeo.materials = [fillMat]
    let fillNode = SCNNode(geometry: fillGeo)
    fillNode.name = "scan-fill"
    node.addChildNode(fillNode)

    wireGeo.update(from: planeAnchor.geometry)
    let wireMat = SCNMaterial()
    wireMat.diffuse.contents = palette.wire
    wireMat.isDoubleSided = true
    wireMat.lightingModel = .constant
    wireMat.fillMode = .lines
    wireGeo.materials = [wireMat]
    let wireNode = SCNNode(geometry: wireGeo)
    wireNode.name = "scan-wire"
    wireNode.renderingOrder = 2
    node.addChildNode(wireNode)

    let snapshot = buildPlaneSnapshot(from: planeAnchor, kind: kind)
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.activeMode == "arkit-autoscan" else { return }
      if snapshot.kind == "floor" {
        if let cur = self.detectedFloorY {
          self.detectedFloorY = min(cur, snapshot.minY)
        } else {
          self.detectedFloorY = snapshot.minY
        }
      }
      self.detectedPlanes[snapshot.id] = snapshot
    }
  }

  public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan", let planeAnchor = anchor as? ARPlaneAnchor else { return }
    let kind = classifyPlane(planeAnchor)
    let palette = colorsForPlaneKind(kind)

    if let fillNode = node.childNode(withName: "scan-fill", recursively: false),
       let fillGeo = fillNode.geometry as? ARSCNPlaneGeometry {
      fillGeo.update(from: planeAnchor.geometry)
      fillGeo.firstMaterial?.diffuse.contents = palette.fill
    }
    if let wireNode = node.childNode(withName: "scan-wire", recursively: false),
       let wireGeo = wireNode.geometry as? ARSCNPlaneGeometry {
      wireGeo.update(from: planeAnchor.geometry)
      wireGeo.firstMaterial?.diffuse.contents = palette.wire
    }

    let snapshot = buildPlaneSnapshot(from: planeAnchor, kind: kind)
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.activeMode == "arkit-autoscan" else { return }
      if snapshot.kind == "floor" {
        if let cur = self.detectedFloorY {
          self.detectedFloorY = min(cur, snapshot.minY)
        } else {
          self.detectedFloorY = snapshot.minY
        }
      }
      self.detectedPlanes[snapshot.id] = snapshot
    }
  }

  public func renderer(_ renderer: SCNSceneRenderer, didRemove node: SCNNode, for anchor: ARAnchor) {
    guard activeMode == "arkit-autoscan", let planeAnchor = anchor as? ARPlaneAnchor else { return }
    let id = planeAnchor.identifier
    DispatchQueue.main.async { [weak self] in
      self?.detectedPlanes.removeValue(forKey: id)
    }
  }

  private func computeConvexHull(_ points: [SIMD2<Float>]) -> [SIMD2<Float>] {
    guard points.count >= 3 else { return points }
    let sorted = points.sorted { a, b in
      if abs(a.x - b.x) > 0.001 { return a.x < b.x }
      return a.y < b.y
    }

    func cross(_ o: SIMD2<Float>, _ a: SIMD2<Float>, _ b: SIMD2<Float>) -> Float {
      return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
    }

    var lower: [SIMD2<Float>] = []
    for p in sorted {
      while lower.count >= 2 && cross(lower[lower.count - 2], lower[lower.count - 1], p) <= 0 {
        lower.removeLast()
      }
      lower.append(p)
    }

    var upper: [SIMD2<Float>] = []
    for p in sorted.reversed() {
      while upper.count >= 2 && cross(upper[upper.count - 2], upper[upper.count - 1], p) <= 0 {
        upper.removeLast()
      }
      upper.append(p)
    }

    lower.removeLast()
    upper.removeLast()
    return lower + upper
  }

  private func simplifyPolygon(_ hull: [SIMD2<Float>]) -> [SIMD2<Float>] {
    guard hull.count > 4 else { return hull }
    // Merge very close vertices first (< 0.22 m)
    var pts: [SIMD2<Float>] = []
    for p in hull {
      if let last = pts.last, simd_distance(last, p) < 0.22 {
        continue
      }
      pts.append(p)
    }
    if pts.count > 3, let first = pts.first, let last = pts.last, simd_distance(first, last) < 0.22 {
      pts.removeLast()
    }
    guard pts.count > 3 else { return pts }

    // Remove nearly collinear vertices (turn angle < 14 degrees)
    var simplified: [SIMD2<Float>] = []
    let n = pts.count
    for i in 0..<n {
      let prev = pts[(i - 1 + n) % n]
      let curr = pts[i]
      let next = pts[(i + 1) % n]
      let d1 = curr - prev
      let d2 = next - curr
      let l1 = simd_length(d1)
      let l2 = simd_length(d2)
      guard l1 > 0.001 && l2 > 0.001 else { continue }
      let v1 = d1 / l1
      let v2 = d2 / l2
      let dot = max(-1.0, min(1.0, simd_dot(v1, v2)))
      let turnDeg = acos(dot) * 180.0 / .pi
      if turnDeg >= 14.0 || n <= 4 {
        simplified.append(curr)
      }
    }
    return simplified.count >= 3 ? simplified : pts
  }

  private func extractAutoScanRoomGeometry() -> (polygon: [SIMD2<Float>], areaSqm: Double, ceilingHeight: Double, wallCount: Int, floorLocked: Bool, triangles: Int, surfaces: [[String: Any]]) {
    var footprintPts: [SIMD2<Float>] = []
    var significantWalls = 0
    var floorLocked = false
    var totalTriangles = 0
    var lowestFloorY: Float? = detectedFloorY
    var ceilingY: Float? = nil
    var tallestWallTopY: Float? = nil
    var surfaceSnapshots: [DetectedPlaneSnapshot] = []

    for plane in detectedPlanes.values {
      totalTriangles += plane.triangleCount
      let majorDim = max(plane.width, plane.height)

      if plane.kind == "floor" {
        if plane.width * plane.height >= 0.20 {
          floorLocked = true
          footprintPts.append(contentsOf: plane.worldBoundaryXZ)
          if let cur = lowestFloorY {
            lowestFloorY = min(cur, plane.minY)
          } else {
            lowestFloorY = plane.minY
          }
        }
      } else if plane.kind == "wall" {
        if majorDim >= 0.45 {
          significantWalls += 1
          footprintPts.append(contentsOf: plane.worldBoundaryXZ)
          if let curTop = tallestWallTopY {
            tallestWallTopY = max(curTop, plane.maxY)
          } else {
            tallestWallTopY = plane.maxY
          }
          if lowestFloorY == nil {
            lowestFloorY = plane.minY
          }
        }
      } else if plane.kind == "ceiling" {
        if plane.width * plane.height >= 0.25 {
          ceilingY = plane.center.y
        }
      } else if plane.kind == "surface" {
        if plane.width >= 0.45 && plane.height >= 0.35 {
          surfaceSnapshots.append(plane)
        }
      }
    }

    let rawHull = computeConvexHull(footprintPts)
    let polygon = simplifyPolygon(rawHull)

    var areaSqm: Double = 0
    if polygon.count >= 3 {
      var sum: Float = 0
      for i in 0..<polygon.count {
        let a = polygon[i]
        let b = polygon[(i + 1) % polygon.count]
        sum += a.x * b.y - b.x * a.y
      }
      areaSqm = Double(abs(sum) * 0.5)
    }

    let floorY = lowestFloorY ?? 0
    var estCeiling = 2.7
    if let ceilY = ceilingY, Double(ceilY - floorY) >= 2.0 {
      estCeiling = max(2.0, min(5.5, Double(round((ceilY - floorY) * 100) / 100)))
    } else if let topY = tallestWallTopY, Double(topY - floorY) >= 1.95 {
      estCeiling = max(2.1, min(5.5, Double(round((topY - floorY) * 100) / 100)))
    }

    let minX = polygon.map(\.x).min() ?? 0
    let minZ = polygon.map(\.y).min() ?? 0
    var placedSurfaces: [[String: Any]] = []
    for (idx, surf) in surfaceSnapshots.prefix(12).enumerated() {
      let elev = surf.center.y - floorY
      if elev >= 0.32 && elev <= 1.35 {
        placedSurfaces.append([
          "id": "ar-surf-\(idx)",
          "name": elev > 0.65 ? "Table / Counter" : "Low Surface",
          "position": [
            "x": Double(round((surf.center.x - minX) * 100) / 100),
            "y": 0.0,
            "z": Double(round((surf.center.z - minZ) * 100) / 100)
          ],
          "rotation": 0.0,
          "dimensions": [
            "width": max(0.4, min(3.2, Double(round(surf.width * 100) / 100))),
            "height": max(0.35, min(1.3, Double(round(elev * 100) / 100))),
            "depth": max(0.4, min(2.4, Double(round(surf.height * 100) / 100)))
          ],
          "color": "#a88b6d"
        ])
      }
    }

    return (polygon, areaSqm, estCeiling, significantWalls, floorLocked, totalTriangles, placedSurfaces)
  }

  private func emitAutoScanTelemetry(frame: ARFrame) {
    let trackingStr: String
    switch frame.camera.trackingState {
    case .normal:
      trackingStr = "normal"
    case .limited:
      trackingStr = "limited"
    case .notAvailable:
      trackingStr = "unavailable"
    }

    let extracted = extractAutoScanRoomGeometry()
    let minX = extracted.polygon.map(\.x).min() ?? 0
    let minZ = extracted.polygon.map(\.y).min() ?? 0
    let mappedCorners = extracted.polygon.map { pt -> [String: Double] in
      [
        "x": Double(round((pt.x - minX) * 100) / 100),
        "z": Double(round((pt.y - minZ) * 100) / 100)
      ]
    }

    let guidance: String
    if trackingStr != "normal" {
      guidance = "Move your iPhone slowly side-to-side in good lighting to lock AR tracking."
    } else if !extracted.floorLocked {
      guidance = "Point down at the floor and sweep slowly until the green 3D floor mesh appears."
    } else if extracted.wallCount < 2 {
      guidance = "Floor locked! Slowly pan across your walls until orange 3D wall meshes cover them."
    } else if extracted.wallCount < 4 {
      guidance = "\(extracted.wallCount) walls locked (\(String(format: "%.1f", extracted.areaSqm)) m²). Keep panning or tap Finish Scan."
    } else {
      guidance = "\(extracted.wallCount) walls & floor scanned (\(String(format: "%.1f", extracted.areaSqm)) m²) — ready to build 3D room!"
    }

    onTelemetry([
      "mode": "arkit-autoscan",
      "trackingState": trackingStr,
      "floorLocked": extracted.floorLocked,
      "liveDistance": 0,
      "liveCeilingHeight": extracted.ceilingHeight,
      "cornerCount": mappedCorners.count,
      "wallCount": extracted.wallCount,
      "surfaceTriangles": extracted.triangles,
      "estimatedArea": round(extracted.areaSqm * 10) / 10,
      "corners": mappedCorners,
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
      if now - lastTelemetryAt >= 0.15 {
        lastTelemetryAt = now
        emitAutoScanTelemetry(frame: frame)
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
      detectedFloorY = pos.y
      return pos
    }
    if let query = sceneView.raycastQuery(from: point, allowing: .estimatedPlane, alignment: .horizontal),
       let hit = sceneView.session.raycast(query).first {
      let pos = SIMD3<Float>(hit.worldTransform.columns.3.x, hit.worldTransform.columns.3.y, hit.worldTransform.columns.3.z)
      let y = detectedFloorY ?? pos.y
      return SIMD3<Float>(pos.x, y, pos.z)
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
      let extracted = extractAutoScanRoomGeometry()
      guard extracted.polygon.count >= 3 && extracted.areaSqm >= 0.4 else {
        onError(["message": "Pan slowly across your floor and walls until the green/orange 3D mesh covers your room, then tap Finish Scan."])
        return
      }
      let minX = extracted.polygon.map(\.x).min() ?? 0
      let minZ = extracted.polygon.map(\.y).min() ?? 0
      let shifted = extracted.polygon.map { pt -> [String: Double] in
        [
          "x": Double(round((pt.x - minX) * 100) / 100),
          "z": Double(round((pt.y - minZ) * 100) / 100)
        ]
      }
      onRoomCaptured([
        "mode": "iphone-ar",
        "floorPolygon": shifted,
        "ceilingHeight": extracted.ceilingHeight,
        "placedProducts": extracted.surfaces,
        "openingCount": 0,
        "deviceInfo": "Apple ARKit Live Surface Auto-Scan"
      ])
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
    detectedPlanes.removeAll()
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
