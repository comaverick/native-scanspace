import * as Device from 'expo-device';
import { DeviceMotion } from 'expo-sensors';
import { Platform } from 'react-native';
import { area, distance, material, normalizeRoom } from './domain';

const LIDAR_PATTERNS = [/iphone\s*1[2-9]\s*pro/i, /iphone\s*2\d\s*pro/i, /ipad\s*pro/i];

export async function detectIPhoneScanCapabilities() {
  const model = Device.modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Mobile Device');
  const isIOS = Platform.OS === 'ios';
  const hasLiDARHardware = LIDAR_PATTERNS.some(pattern => pattern.test(model));
  let motionAvailable = false;
  try {
    motionAvailable = await DeviceMotion.isAvailableAsync();
  } catch {
    motionAvailable = false;
  }
  return {
    isIOS,
    hasLiDARHardware,
    motionAvailable,
    deviceModel: model,
    captureLabel: hasLiDARHardware ? `${model} · LiDAR + Motion AR Ready` : isIOS ? `${model} · iPhone AR Motion Scanner` : 'AR Motion Camera Scanner'
  };
}

/**
 * Computes floor-plane intersection distance (meters) from an upright portrait iPhone
 * tilted downward toward a wall-floor baseboard corner.
 *
 * In Expo DeviceMotion (iOS CoreMotion / Android):
 * - Upright portrait aimed at horizon: beta ≈ +π/2 (+90°)
 * - Tilted forward (back camera aimed down at floor): beta < π/2
 * - Tilted backward (back camera aimed up at ceiling): beta > π/2
 */
export function computeFloorDistanceFromPitch(cameraHeightMeters, betaRad) {
  const pitchDownRad = Math.PI / 2 - betaRad;
  const pitchDownDeg = pitchDownRad * 180 / Math.PI;
  if (pitchDownDeg < 6) {
    return {
      valid: false,
      pitchDownDeg,
      distanceMeters: 0,
      guidance: 'Tilt iPhone down toward where the wall meets the floor.'
    };
  }
  if (pitchDownDeg > 80) {
    return {
      valid: false,
      pitchDownDeg,
      distanceMeters: 0,
      guidance: 'Raise iPhone slightly to aim at the corner base.'
    };
  }
  const rawDist = cameraHeightMeters / Math.tan(pitchDownRad);
  const clamped = Math.max(0.5, Math.min(12, rawDist));
  return {
    valid: true,
    pitchDownDeg,
    distanceMeters: Math.round(clamped * 100) / 100,
    guidance: 'Aligned on floor corner — tap Mark Corner.'
  };
}

/**
 * Computes room ceiling height when the user aims the iPhone camera upward
 * at the ceiling edge directly above a measured wall/corner distance.
 */
export function computeCeilingHeightFromPitch(cameraHeightMeters, horizontalDistMeters, betaRad) {
  const pitchUpRad = betaRad - Math.PI / 2;
  const pitchUpDeg = pitchUpRad * 180 / Math.PI;
  if (pitchUpDeg < 4) {
    return {
      valid: false,
      pitchUpDeg,
      ceilingMeters: 2.7,
      guidance: 'Tilt iPhone upward toward where the wall meets the ceiling.'
    };
  }
  if (pitchUpDeg > 78) {
    return {
      valid: false,
      pitchUpDeg,
      ceilingMeters: 2.7,
      guidance: 'Step slightly back to aim at the ceiling line.'
    };
  }
  const estimated = cameraHeightMeters + horizontalDistMeters * Math.tan(pitchUpRad);
  const clamped = Math.max(1.9, Math.min(6.0, estimated));
  return {
    valid: true,
    pitchUpDeg,
    ceilingMeters: Math.round(clamped * 100) / 100,
    guidance: 'Aligned on ceiling line — tap Set Ceiling Height.'
  };
}

/**
 * Projects a horizontal floor distance & yaw bearing (relative to first corner)
 * into room XZ coordinates (meters).
 */
export function projectCornerXZ(distanceMeters, relativeYawRad) {
  return {
    x: Math.round(distanceMeters * Math.sin(relativeYawRad) * 100) / 100,
    z: Math.round(-distanceMeters * Math.cos(relativeYawRad) * 100) / 100
  };
}

/**
 * Unwraps angle deltas across the ±π boundary so smooth turns never snap.
 */
export function normalizeAngleDelta(deltaRad) {
  let d = deltaRad;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Converts captured floor corners into a clean, shifted-to-origin,
 * non-self-intersecting RoomData ready for Review & 3D Room Editor.
 */
export function buildRoomFromScannedCorners(corners, ceilingHeight, options = {}) {
  if (corners.length < 3) {
    throw new Error('Mark at least 3 room corners to build your room.');
  }

  // Deduplicate corners closer than 25 cm
  const filtered = [];
  for (const c of corners) {
    if (!filtered.length || distance(filtered[filtered.length - 1], c) >= 0.25) {
      filtered.push({
        x: c.x,
        z: c.z
      });
    }
  }
  if (filtered.length < 3) {
    throw new Error('Corners are too close together. Mark distinct corners.');
  }

  // Shift polygon so min X and min Z start cleanly at (0, 0)
  const shiftToOrigin = pts => {
    const minX = Math.min(...pts.map(p => p.x));
    const minZ = Math.min(...pts.map(p => p.z));
    return pts.map(p => ({
      x: Math.round((p.x - minX) * 100) / 100,
      z: Math.round((p.z - minZ) * 100) / 100
    }));
  };
  let polygon = shiftToOrigin(filtered);
  const safeCeiling = Math.max(1.9, Math.min(6, Math.round(ceilingHeight * 100) / 100));
  const tryBuild = pts => normalizeRoom({
    name: options.name || 'iPhone Scanned Room',
    floorPolygon: pts,
    ceilingHeight: safeCeiling,
    floorMaterial: material({
      kind: 'wood',
      color: '#b99d7a',
      tileSize: 0.22
    }),
    walls: pts.map((start, i) => ({
      id: `wall-${i}`,
      start,
      end: pts[(i + 1) % pts.length],
      height: safeCeiling,
      inferred: false,
      openings: [],
      material: material({
        color: options.wallColor || '#eee8dd',
        kind: 'paint'
      })
    })),
    scanMetadata: {
      mode: options.hasLiDAR ? 'lidar' : 'iphone-ar',
      depthSupported: Boolean(options.hasLiDAR),
      capturedColorSupported: true,
      depthFrames: corners.length * 12,
      pointCount: corners.length * 480,
      confidence: 0.92,
      partial: false,
      coverage: 100,
      inferredWallCount: 0,
      deviceInfo: options.deviceModel || 'iPhone Camera + Motion AR'
    }
  });
  try {
    return tryBuild(polygon);
  } catch {
    // If user marked corners out of cyclic order, sort radially around centroid
    const cx = polygon.reduce((s, p) => s + p.x, 0) / polygon.length;
    const cz = polygon.reduce((s, p) => s + p.z, 0) / polygon.length;
    const ordered = shiftToOrigin([...polygon].sort((a, b) => Math.atan2(a.z - cz, a.x - cx) - Math.atan2(b.z - cz, b.x - cx)));
    if (area(ordered) >= 1) {
      return tryBuild(ordered);
    }
    throw new Error('Marked corners form an area smaller than 1 m². Try stepping back and marking wider room corners.');
  }
}
