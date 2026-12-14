import ExpoModulesCore
import ARKit

#if canImport(RoomPlan) && !targetEnvironment(simulator)
import RoomPlan
#endif

public class ScanSpaceARKitModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ScanSpaceARKit")

    Function("getCapabilities") { () -> [String: Any] in
      #if targetEnvironment(simulator)
      return [
        "nativeModuleAvailable": true,
        "arkitSupported": false,
        "lidarSupported": false,
        "roomPlanSupported": false,
        "neuralDepthAvailable": false,
        "recommendedMode": "unsupported"
      ]
      #else
      let arkitSupported = ARWorldTrackingConfiguration.isSupported
      let lidarSupported = ARWorldTrackingConfiguration.supportsSceneReconstruction(.meshWithClassification)
      let neuralDepthAvailable = NeuralDepthEstimator.isModelBundled()
      if neuralDepthAvailable {
        NeuralDepthEstimator.shared.loadModelAsync(on: NeuralDepthEstimator.preloadQueue)
      }
      var roomPlanSupported = false
      #if canImport(RoomPlan)
      if #available(iOS 16.0, *) {
        roomPlanSupported = RoomCaptureSession.isSupported
      }
      #endif
      let recommendedMode: String
      if roomPlanSupported {
        recommendedMode = "roomplan"
      } else if arkitSupported {
        // Non-LiDAR iPhones (e.g. iPhone 14) default to live ARKit + Neural Depth Auto-Scan
        recommendedMode = "arkit-autoscan"
      } else {
        recommendedMode = "unsupported"
      }
      return [
        "nativeModuleAvailable": true,
        "arkitSupported": arkitSupported,
        "lidarSupported": lidarSupported,
        "roomPlanSupported": roomPlanSupported,
        "neuralDepthAvailable": neuralDepthAvailable,
        "recommendedMode": recommendedMode
      ]
      #endif
    }

    Function("startWarmTracking") {
      DispatchQueue.main.async {
        WarmTrackingSession.shared.start()
      }
    }

    Function("stopWarmTracking") {
      DispatchQueue.main.async {
        WarmTrackingSession.shared.stop()
      }
    }

    View(ScanSpaceARView.self) {
      Events("onTelemetry", "onRoomCaptured", "onError")

      Prop("scanMode") { (view: ScanSpaceARView, scanMode: String) in
        view.setScanMode(scanMode)
      }

      Prop("active") { (view: ScanSpaceARView, active: Bool) in
        view.setActive(active)
      }

      Prop("phase") { (view: ScanSpaceARView, phase: String) in
        view.setPhase(phase)
      }

      Prop("debugRecording") { (view: ScanSpaceARView, enabled: Bool) in
        view.setDebugRecording(enabled)
      }

      AsyncFunction("markCorner") { (view: ScanSpaceARView) in
        DispatchQueue.main.async {
          view.markCorner()
        }
      }

      AsyncFunction("undoCorner") { (view: ScanSpaceARView) in
        DispatchQueue.main.async {
          view.undoCorner()
        }
      }

      AsyncFunction("captureCeiling") { (view: ScanSpaceARView) in
        DispatchQueue.main.async {
          view.captureCeiling()
        }
      }

      AsyncFunction("finishScan") { (view: ScanSpaceARView) in
        DispatchQueue.main.async {
          view.finishScan()
        }
      }

      AsyncFunction("geoPhotoFiles") { (view: ScanSpaceARView) -> [[String: Any]] in
        return view.geoPhotoFiles()
      }

      AsyncFunction("resetScan") { (view: ScanSpaceARView) in
        DispatchQueue.main.async {
          view.resetScan()
        }
      }
    }
  }
}
