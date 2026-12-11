import Foundation
import ARKit
import AVFoundation

/// Starts ARKit's position tracking on the screen before the scan, because finding the first position took up to 9 s.
/// `ScanSpaceARView` takes the running view over when the scan starts. Nothing is recorded or saved here.
/// Main thread only.
final class WarmTrackingSession {
  static let shared = WarmTrackingSession()

  /// The camera does not stay on when someone leaves the start screen open.
  private static let maxSeconds: TimeInterval = 90

  private var sceneView: ARSCNView?
  private var startedAt = Date()
  private var timeout: DispatchWorkItem?

  private init() {}

  func start() {
    guard sceneView == nil,
          ARWorldTrackingConfiguration.isSupported,
          AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return }
    let view = ARSCNView(frame: UIScreen.main.bounds)
    view.session.run(ARWorldTrackingConfiguration())
    sceneView = view
    startedAt = Date()

    let stopLater = DispatchWorkItem { [weak self] in self?.stop() }
    timeout = stopLater
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.maxSeconds, execute: stopLater)
  }

  func stop() {
    timeout?.cancel()
    timeout = nil
    sceneView?.session.pause()
    sceneView = nil
  }

  /// Hands the running view over. nil when there is none, or when it lost its position and a fresh start is better.
  func take() -> (view: ARSCNView, seconds: Double, isTracking: Bool)? {
    guard let view = sceneView else { return nil }
    var isTracking = false
    switch view.session.currentFrame?.camera.trackingState {
    case .some(.normal):
      isTracking = true
    case .some(.limited(.relocalizing)), .some(.notAvailable):
      stop()
      return nil
    default:
      break
    }
    timeout?.cancel()
    timeout = nil
    sceneView = nil
    return (view, Date().timeIntervalSince(startedAt), isTracking)
  }
}
