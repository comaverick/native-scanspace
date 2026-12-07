import ExpoModulesCore
import UIKit
import ARKit
import SceneKit
import simd

#if canImport(RoomPlan) && !targetEnvironment(simulator)
import RoomPlan
#endif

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

  // Tier 2A: ARKit + CoreML Neural Depth + SLAM Auto-Scan state
  private let depthEstimator = NeuralDepthEstimator.shared
  private let reconstructor = RoomReconstructor()
  private let depthQueue = DispatchQueue(label: "com.anchorhardware.scanspace.depth", qos: .userInitiated)
  private let reconQueue = DispatchQueue(label: "com.anchorhardware.scanspace.recon", qos: .userInitiated)
  private let anchorLock = NSLock()
  private var cachedPlanesForDepth: [PlaneAnchorSnapshot] = []
  private var cachedAnchorsForDepth: [SIMD3<Float>] = []
  private var wantKeyframeForDepth: Bool = true
  private var scannedMaskNode: SCNNode?
  private var unscannedVeilNode: SCNNode?
  private var scannedWireNode: SCNNode?
  private var roomPreviewNode: SCNNode?
  private var isReconstructingFrame = false
  private var sessionGeneration: Int = 0
  private var prevFrameCamPos: SIMD3<Float>? = nil
  private var prevFrameCamFwd: SIMD3<Float>? = nil
  private var prevFrameTimestamp: TimeInterval = 0
  private lazy var gridTileImage: UIImage = ScanSpaceARView.makeGridTileTexture()

  private static func makeGridTileTexture() -> UIImage {
    let size = CGSize(width: 64, height: 64)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: size, format: format)
    return renderer.image { ctx in
      let cg = ctx.cgContext
      cg.clear(CGRect(origin: .zero, size: size))
      cg.setStrokeColor(UIColor(white: 1.0, alpha: 0.54).cgColor)
      cg.setLineWidth(1.8)
      cg.stroke(CGRect(x: 1, y: 1, width: 62, height: 62))

      cg.setStrokeColor(UIColor(white: 1.0, alpha: 0.16).cgColor)
      cg.setLineWidth(1.0)
      cg.move(to: CGPoint(x: 32, y: 1))
      cg.addLine(to: CGPoint(x: 32, y: 63))
      cg.move(to: CGPoint(x: 1, y: 32))
      cg.addLine(to: CGPoint(x: 63, y: 32))
      cg.strokePath()
    }
  }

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
    arSceneView?.session.pause()
    arSceneView?.removeFromSuperview()
    arSceneView = nil
    reticleNode = nil
    ceilingGuideNode = nil
    scannedMaskNode = nil
    unscannedVeilNode?.removeFromParentNode()
    unscannedVeilNode = nil
    scannedWireNode = nil
    roomPreviewNode = nil
    isReconstructingFrame = false
    prevFrameCamPos = nil
    prevFrameCamFwd = nil
    prevFrameTimestamp = 0
    depthEstimator.resetSessionFlag()

    anchorLock.lock()
    cachedPlanesForDepth.removeAll()
    cachedAnchorsForDepth.removeAll()
    wantKeyframeForDepth = true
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
    depthEstimator.resetSessionFlag()
    depthEstimator.loadModelAsync(on: depthQueue)

    anchorLock.lock()
    cachedPlanesForDepth.removeAll()
    cachedAnchorsForDepth.removeAll()
    wantKeyframeForDepth = true
    anchorLock.unlock()

    reconQueue.async { [weak self] in
      self?.reconstructor.reset()
    }

    let sceneView = ARSCNView(frame: bounds)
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

    let veilGeo = SCNPlane(width: 60.0, height: 60.0)
    let veilMat = SCNMaterial()
    veilMat.diffuse.contents = UIColor(red: 0.14, green: 0.27, blue: 0.95, alpha: 0.66)
    veilMat.lightingModel = .constant
    veilMat.readsFromDepthBuffer = true
    veilMat.writesToDepthBuffer = false
    veilMat.isDoubleSided = true
    veilGeo.materials = [veilMat]
    let veilNode = SCNNode(geometry: veilGeo)
    veilNode.name = "scanspace-unscanned-veil"
    veilNode.position = SCNVector3(0, 0, -12.0)
    veilNode.renderingOrder = 0
    veilNode.isHidden = true
    sceneView.pointOfView?.addChildNode(veilNode)
    unscannedVeilNode = veilNode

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

    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.horizontal, .vertical]
    config.environmentTexturing = .automatic
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
      config.frameSemantics.insert(.sceneDepth)
    }
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])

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
      "guidance": "Move your iPhone slowly to start scanning."
    ])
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

  private func updateAutoScanScenePreview(_ snapshot: ReconstructedRoomSnapshot, trackingStr: String) {
    if let veilNode = unscannedVeilNode {
      if veilNode.parent == nil {
        arSceneView?.pointOfView?.addChildNode(veilNode)
      }
      veilNode.isHidden = (trackingStr != "normal")
    }

    let surfels = snapshot.previewSurfels
    if surfels.isEmpty {
      scannedMaskNode?.geometry = nil
      scannedWireNode?.geometry = nil
    } else {
      let halfMask: Float = 0.056
      let halfWire: Float = 0.051
      let maskInset: Float = 0.015
      let wireOffset: Float = 0.012

      var maskVerts: [SCNVector3] = []
      maskVerts.reserveCapacity(surfels.count * 4)
      var maskIndices: [Int32] = []
      maskIndices.reserveCapacity(surfels.count * 6)

      var wireVerts: [SCNVector3] = []
      wireVerts.reserveCapacity(surfels.count * 4)
      var wireUVs: [CGPoint] = []
      wireUVs.reserveCapacity(surfels.count * 4)
      var wireIndices: [Int32] = []
      wireIndices.reserveCapacity(surfels.count * 6)

      for (idx, s) in surfels.enumerated() {
        let nLen = simd_length(s.normal)
        let n = nLen > 1e-4 ? (s.normal / nLen) : SIMD3<Float>(0, 1, 0)
        let ref = abs(n.y) < 0.5 ? SIMD3<Float>(0, 1, 0) : SIMD3<Float>(1, 0, 0)
        let t1 = simd_normalize(simd_cross(ref, n))
        let t2 = simd_normalize(simd_cross(n, t1))

        let p = s.position
        let mp = p - n * maskInset
        let m0 = mp - t1 * halfMask - t2 * halfMask
        let m1 = mp + t1 * halfMask - t2 * halfMask
        let m2 = mp + t1 * halfMask + t2 * halfMask
        let m3 = mp - t1 * halfMask + t2 * halfMask
        let base = Int32(idx * 4)
        maskVerts.append(SCNVector3(m0.x, m0.y, m0.z))
        maskVerts.append(SCNVector3(m1.x, m1.y, m1.z))
        maskVerts.append(SCNVector3(m2.x, m2.y, m2.z))
        maskVerts.append(SCNVector3(m3.x, m3.y, m3.z))
        maskIndices.append(contentsOf: [base, base + 1, base + 2, base, base + 2, base + 3])

        let wp = p + n * wireOffset
        let w0 = wp - t1 * halfWire - t2 * halfWire
        let w1 = wp + t1 * halfWire - t2 * halfWire
        let w2 = wp + t1 * halfWire + t2 * halfWire
        let w3 = wp - t1 * halfWire + t2 * halfWire
        wireVerts.append(SCNVector3(w0.x, w0.y, w0.z))
        wireVerts.append(SCNVector3(w1.x, w1.y, w1.z))
        wireVerts.append(SCNVector3(w2.x, w2.y, w2.z))
        wireVerts.append(SCNVector3(w3.x, w3.y, w3.z))
        wireUVs.append(contentsOf: [
          CGPoint(x: 0, y: 0),
          CGPoint(x: 1, y: 0),
          CGPoint(x: 1, y: 1),
          CGPoint(x: 0, y: 1)
        ])
        wireIndices.append(contentsOf: [base, base + 1, base + 2, base, base + 2, base + 3])
      }

      if let maskNode = scannedMaskNode {
        let mSrc = SCNGeometrySource(vertices: maskVerts)
        let mElem = SCNGeometryElement(indices: maskIndices, primitiveType: .triangles)
        let mGeo = SCNGeometry(sources: [mSrc], elements: [mElem])
        let mMat = SCNMaterial()
        mMat.diffuse.contents = UIColor.white
        mMat.colorBufferWriteMask = []
        mMat.writesToDepthBuffer = true
        mMat.readsFromDepthBuffer = true
        mMat.isDoubleSided = true
        mMat.lightingModel = .constant
        mGeo.materials = [mMat]
        maskNode.geometry = mGeo
      }

      if let wireNode = scannedWireNode {
        let wSrc = SCNGeometrySource(vertices: wireVerts)
        let uvSrc = SCNGeometrySource(textureCoordinates: wireUVs)
        let wElem = SCNGeometryElement(indices: wireIndices, primitiveType: .triangles)
        let wGeo = SCNGeometry(sources: [wSrc, uvSrc], elements: [wElem])
        let wMat = SCNMaterial()
        wMat.diffuse.contents = gridTileImage
        wMat.diffuse.minificationFilter = .linear
        wMat.diffuse.mipFilter = .linear
        wMat.transparencyMode = .aOne
        wMat.isDoubleSided = true
        wMat.lightingModel = .constant
        wMat.readsFromDepthBuffer = true
        wMat.writesToDepthBuffer = false
        wGeo.materials = [wMat]
        wireNode.geometry = wGeo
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

  private func emitAutoScanTelemetry(trackingStr: String, snapshot: ReconstructedRoomSnapshot) {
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

    let guidance: String
    if trackingStr != "normal" {
      guidance = "Move your iPhone slowly to start scanning."
    } else if !snapshot.floorLocked {
      guidance = "Sweep slowly across the floor and walls to clear the blue areas into 3D mesh."
    } else if snapshot.scannedWallCount < 2 {
      guidance = "Floor locked! Sweep across each wall to replace the blue tint with white 3D mesh."
    } else if snapshot.scannedWallCount >= 2 && snapshot.inferredWallCount > 0 && snapshot.keyframeCount < 4 {
      guidance = "Pause ~1s facing each wall for sharper 3D textures (\(snapshot.keyframeCount) views)."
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
      "scannedSurfelCount": snapshot.previewSurfels.count,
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

      let t = frame.camera.transform
      let camPos = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
      let rawFwd = SIMD3<Float>(-t.columns.2.x, -t.columns.2.y, -t.columns.2.z)
      let fLen = simd_length(rawFwd)
      let camFwd = fLen > 1e-4 ? (rawFwd / fLen) : SIMD3<Float>(0, 0, -1)

      var isSteadyForKeyframe = false
      if let prevPos = prevFrameCamPos, let prevFwd = prevFrameCamFwd {
        let dt = now - prevFrameTimestamp
        if dt > 0.004 && dt < 0.5 {
          let linearSpeed = simd_distance(camPos, prevPos) / Float(dt)
          let angularSpeed = acos(max(-1.0, min(1.0, simd_dot(camFwd, prevFwd)))) / Float(dt)
          isSteadyForKeyframe = (linearSpeed < 0.45 && angularSpeed < 0.55)
        }
      }
      prevFrameCamPos = camPos
      prevFrameCamFwd = camFwd
      prevFrameTimestamp = now

      let currentGen = currentSessionGeneration()

      if trackingStr == "normal",
         now - lastDepthAt >= 0.22,
         depthEstimator.isReady,
         !depthEstimator.isBusy {
        anchorLock.lock()
        let planesSnapshot = cachedPlanesForDepth
        let anchorsSnapshot = cachedAnchorsForDepth
        let captureKf = wantKeyframeForDepth && isSteadyForKeyframe
        if captureKf {
          wantKeyframeForDepth = false
        }
        anchorLock.unlock()

        if let packet = depthEstimator.tryPreparePacket(
          from: frame,
          planeSnapshots: planesSnapshot,
          anchorPoints: anchorsSnapshot,
          captureKeyframe: captureKf
        ) {
          lastDepthAt = now
          depthQueue.async { [weak self] in
            guard let self = self else { return }
            if let batch = self.depthEstimator.processPacket(packet) {
              self.reconQueue.async { [weak self] in
                guard let self = self, self.currentSessionGeneration() == currentGen else { return }
                self.reconstructor.ingestDepthBatch(batch)
                let nextNeedKf = self.reconstructor.shouldCaptureKeyframe(cameraTransform: packet.cameraTransform)
                self.anchorLock.lock()
                self.wantKeyframeForDepth = nextNeedKf
                self.anchorLock.unlock()
              }
            } else if captureKf {
              self.anchorLock.lock()
              self.wantKeyframeForDepth = true
              self.anchorLock.unlock()
            }
          }
        } else if captureKf {
          anchorLock.lock()
          wantKeyframeForDepth = true
          anchorLock.unlock()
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
          let anchors = self.reconstructor.getVisibleAnchorPoints(cameraTransform: camTransform, maxCount: 200)
          let allPlanes = self.reconstructor.getPlaneSnapshots()
          let needKf = self.reconstructor.shouldCaptureKeyframe(cameraTransform: camTransform)

          self.anchorLock.lock()
          self.cachedAnchorsForDepth = anchors
          self.cachedPlanesForDepth = allPlanes
          self.wantKeyframeForDepth = needKf
          self.anchorLock.unlock()

          DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.isReconstructingFrame = false
            guard self.currentSessionGeneration() == currentGen,
                  self.activeMode == "arkit-autoscan",
                  self.isRunning else { return }
            self.updateAutoScanScenePreview(snapshot, trackingStr: trackingStr)
            self.emitAutoScanTelemetry(trackingStr: trackingStr, snapshot: snapshot)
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
      let camTransform = arSceneView?.session.currentFrame?.camera.transform ?? matrix_identity_float4x4
      let result: (snapshot: ReconstructedRoomSnapshot, minX: Float, minZ: Float, capturedMesh: [[Double]], scanMesh: [String: Any]?) = reconQueue.sync {
        let snap = reconstructor.reconstruct(cameraTransform: camTransform)
        let mx = snap.polygon.map(\.x).min() ?? 0
        let mz = snap.polygon.map(\.y).min() ?? 0
        let valid = (snap.polygon.count >= 3 && snap.areaSqm >= 1.0)
        let mesh = valid
          ? reconstructor.exportCapturedMesh(snapshot: snap, minX: mx, minZ: mz, maxCount: 1400)
          : []
        let textured = valid
          ? reconstructor.exportTexturedScanMesh(snapshot: snap, minX: mx, minZ: mz)
          : nil
        return (snap, mx, mz, mesh, textured)
      }

      let snapshot = result.snapshot
      let minX = result.minX
      let minZ = result.minZ
      let capturedMesh = result.capturedMesh
      let scanMeshManifest = result.scanMesh

      guard snapshot.polygon.count >= 3 && snapshot.areaSqm >= 1.0 else {
        onError(["message": "Sweep a bit more of your floor and at least 1 wall (min 1 m²), then tap Finish & Build 3D Room."])
        return
      }

      var roundedPts: [SIMD2<Float>] = []
      var roundedInferred: [Bool] = []

      for (idx, pt) in snapshot.polygon.enumerated() {
        let sx = Float(round((pt.x - minX) * 100) / 100)
        let sz = Float(round((pt.y - minZ) * 100) / 100)
        let candidate = SIMD2<Float>(sx, sz)
        let inf = idx < snapshot.wallsInferred.count ? snapshot.wallsInferred[idx] : false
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
      guard roundedPts.count >= 3 && roundedPts.count <= 32 && finalArea >= 1.0 else {
        onError(["message": "Room outline too small or incomplete. Sweep a bit wider across the room before finishing."])
        return
      }

      let shifted = roundedPts.map { pt -> [String: Double] in
        ["x": Double(pt.x), "z": Double(pt.y)]
      }
      let usedNeuralDepth = depthEstimator.hasProducedDepth
      var payload: [String: Any] = [
        "mode": "iphone-ar",
        "floorPolygon": shifted,
        "wallsInferred": roundedInferred,
        "ceilingHeight": snapshot.ceilingHeight,
        "placedProducts": snapshot.placedSurfaces,
        "sampledWallColor": snapshot.sampledWallColor,
        "sampledFloorColor": snapshot.sampledFloorColor,
        "capturedMesh": capturedMesh,
        "openingCount": 0,
        "depthSupported": usedNeuralDepth,
        "depthFrames": snapshot.depthFrames,
        "pointCount": snapshot.pointCount,
        "coverage": snapshot.coverage,
        "inferredWallCount": roundedInferred.filter { $0 }.count,
        "confidence": snapshot.confidence,
        "partial": roundedInferred.contains(true),
        "deviceInfo": usedNeuralDepth ? "Apple ARKit + CoreML Neural Depth" : "Apple ARKit 6-DoF SLAM Point Cloud"
      ]
      if let scanMeshManifest = scanMeshManifest {
        payload["scanMesh"] = scanMeshManifest
      }
      onRoomCaptured(payload)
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
    anchorLock.unlock()
    prevFrameCamPos = nil
    prevFrameCamFwd = nil
    prevFrameTimestamp = 0
    depthEstimator.resetSessionFlag()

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
