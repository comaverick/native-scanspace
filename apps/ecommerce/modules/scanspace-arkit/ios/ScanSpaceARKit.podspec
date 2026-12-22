Pod::Spec.new do |s|
  s.name             = 'ScanSpaceARKit'
  s.version          = '1.0.0'
  s.summary          = 'Native iOS ARKit and RoomPlan room scanner for Anchor Hardware ScanSpace.'
  s.description      = 'Adaptive iPhone AR room scanning: Apple RoomPlan on LiDAR Pro iPhones, ARKit + CoreML Neural Depth on non-LiDAR iPhones, and ARKit 6-DoF SLAM Tap-to-Measure.'
  s.license          = 'MIT'
  s.author           = 'Anchor Hardware'
  s.homepage         = 'https://expo.dev'
  s.platforms        = { :ios => '16.4' }
  s.source           = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks       = 'ARKit', 'SceneKit', 'UIKit', 'CoreML', 'CoreImage', 'Accelerate', 'AVFoundation', 'CoreMedia', 'CoreVideo'
  s.weak_frameworks  = 'RoomPlan'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_VERSION' => '5.0',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,swift}'
end
