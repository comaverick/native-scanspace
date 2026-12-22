import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GLView } from 'expo-gl';
import { Ionicons } from '@expo/vector-icons';
import * as THREE from 'three';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { floorFinishes } from '../core/finishCatalog';
import { computeFloorTintColor, createProceduralSurfaceTexture, loadPbrFloorMaps } from '../core/glTextures';

const PAINT_ROUGHNESS = {
  Matte: 0.96,
  Eggshell: 0.74,
  Satin: 0.48
};

export function ScanMeshViewport3D({
  customization,
  triangleCount,
  colorCoverage
}) {
  const {
    colors
  } = useShopTheme();
  const [readyTick, setReadyTick] = useState(0);
  const [pbrTick, setPbrTick] = useState(0);
  const wallMatRef = useRef(null);
  const floorMatRef = useRef(null);
  const rafRef = useRef(null);
  const rendererRef = useRef(null);
  const pbrMapsRef = useRef({});
  const camRef = useRef({
    yaw: 0.65,
    pitch: 0.34,
    startX: 0,
    startY: 0,
    startYaw: 0.65,
    startPitch: 0.34
  });
  useEffect(() => {
    let active = true;
    void Promise.all([loadPbrFloorMaps('wood'), loadPbrFloorMaps('tile')]).then(([wood, tile]) => {
      if (!active) return;
      if (wood) pbrMapsRef.current.wood = wood;
      if (tile) pbrMapsRef.current.tile = tile;
      setPbrTick(v => v + 1);
    });
    return () => {
      active = false;
    };
  }, []);

  // Update wall & floor materials reactively when customization changes
  useEffect(() => {
    const wallMat = wallMatRef.current;
    const floorMat = floorMatRef.current;
    if (!wallMat || !floorMat) return;
    const wallColor = customization?.walls?.color || '#ddd7cd';
    const wallFinish = customization?.walls?.finish || 'Matte';
    wallMat.color.set(wallColor);
    wallMat.roughness = PAINT_ROUGHNESS[wallFinish] ?? 0.92;
    wallMat.needsUpdate = true;
    const floorDef = floorFinishes.find(f => f.id === customization?.floor?.finishId) || floorFinishes[0];
    const kindKey = floorDef.kind === 'Tile' ? 'tile' : 'wood';
    const pbr = pbrMapsRef.current[kindKey];
    const dirRot = customization?.floor?.direction === 'crosswise' ? Math.PI / 2 : 0;
    if (pbr) {
      const metres = kindKey === 'wood' ? 1.7 : 2.4;
      [pbr.diff, pbr.normal, pbr.roughness].forEach(t => {
        t.center.set(0.5, 0.5);
        t.repeat.set(1 / metres, 1 / metres);
        t.rotation = dirRot + (kindKey === 'wood' ? Math.PI / 2 : 0);
      });
      floorMat.map = pbr.diff;
      floorMat.normalMap = pbr.normal;
      floorMat.roughnessMap = pbr.roughness;
      floorMat.color.copy(computeFloorTintColor(floorDef.color, kindKey));
      floorMat.roughness = floorDef.kind === 'Tile' ? 0.72 : 0.88;
      floorMat.needsUpdate = true;
    } else {
      const proc = createProceduralSurfaceTexture({
        color: floorDef.color,
        kind: floorDef.kind.toLowerCase(),
        tileSize: floorDef.kind === 'Tile' ? 0.6 : 0.25,
        rotation: customization?.floor?.direction === 'crosswise' ? 90 : 0
      });
      floorMat.map = proc;
      floorMat.color.set('#ffffff');
      floorMat.needsUpdate = true;
    }
  }, [customization, readyTick, pbrTick]);
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rendererRef.current?.dispose();
    };
  }, []);
  const handleContextCreate = useCallback(gl => {
    const w = gl.drawingBufferWidth || 1;
    const h = Math.max(1, gl.drawingBufferHeight || 1);
    const canvasShim = {
      width: w,
      height: h,
      clientWidth: w,
      clientHeight: h,
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const renderer = new THREE.WebGLRenderer({
      canvas: canvasShim,
      context: gl,
      antialias: true
    });
    renderer.setSize(w, h, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    rendererRef.current = renderer;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#18211e');
    scene.add(new THREE.HemisphereLight('#fff8ed', '#66756f', 2.0));
    scene.add(new THREE.AmbientLight('#ffffff', 0.35));
    const dir = new THREE.DirectionalLight('#fff8eb', 1.55);
    dir.position.set(3, 6, 4);
    scene.add(dir);
    const wallMat = new THREE.MeshStandardMaterial({
      color: '#ddd7cd',
      roughness: 0.92,
      metalness: 0,
      side: THREE.DoubleSide
    });
    wallMatRef.current = wallMat;
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#b99d7a',
      roughness: 0.88,
      metalness: 0,
      side: THREE.DoubleSide
    });
    floorMatRef.current = floorMat;

    // 2-wall corner captured surface mesh + floor
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.7), wallMat);
    backWall.position.set(0, 1.35, -1.8);
    scene.add(backWall);
    const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.7), wallMat);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(-2.1, 1.35, 0);
    scene.add(leftWall);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 3.6), floorMat);
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const camera = new THREE.PerspectiveCamera(46, w / h, 0.05, 80);
    setReadyTick(v => v + 1);
    const render = () => {
      rafRef.current = requestAnimationFrame(render);
      const c = camRef.current;
      const dist = 5.0;
      camera.position.set(dist * Math.cos(c.pitch) * Math.sin(c.yaw), 1.15 + dist * Math.sin(c.pitch), dist * Math.cos(c.pitch) * Math.cos(c.yaw));
      camera.lookAt(-0.3, 1.0, -0.3);
      renderer.render(scene, camera);
      gl.endFrameEXP();
    };
    render();
  }, []);
  function handleGrant(event) {
    camRef.current.startX = event.nativeEvent.pageX;
    camRef.current.startY = event.nativeEvent.pageY;
    camRef.current.startYaw = camRef.current.yaw;
    camRef.current.startPitch = camRef.current.pitch;
  }
  function handleMove(event) {
    const dx = event.nativeEvent.pageX - camRef.current.startX;
    const dy = event.nativeEvent.pageY - camRef.current.startY;
    camRef.current.yaw = Math.max(-0.3, Math.min(1.85, camRef.current.startYaw - dx * 0.008));
    camRef.current.pitch = Math.max(0.05, Math.min(1.1, camRef.current.startPitch + dy * 0.006));
  }
  return <View style={styles.wrap}>
      <View style={styles.canvas} onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderGrant={handleGrant} onResponderMove={handleMove}>
        <GLView style={styles.gl} msaaSamples={Platform.OS === 'ios' ? 4 : 0} onContextCreate={handleContextCreate} />
      </View>

      <Pressable onPress={() => {
      camRef.current.yaw = 0.65;
      camRef.current.pitch = 0.34;
    }} style={[styles.resetBtn, {
      backgroundColor: colors.glass,
      borderColor: colors.line
    }]}>
        <Ionicons name="refresh" size={14} color={colors.ink} />
        <Text style={[styles.resetText, {
        color: colors.ink
      }]}>Reset</Text>
      </Pressable>

      <View style={styles.metaBar}>
        <Text style={styles.metaText}>
          Three.js PBR · {triangleCount.toLocaleString()} triangles ·{' '}
          {colorCoverage}% color coverage · Drag to orbit
        </Text>
      </View>
    </View>;
}

const styles = StyleSheet.create({
  wrap: {
    borderRadius: Radii.card,
    overflow: 'hidden',
    backgroundColor: '#18211e',
    position: 'relative'
  },
  canvas: {
    height: 230
  },
  gl: {
    flex: 1
  },
  resetBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    borderWidth: 1
  },
  resetText: {
    fontSize: 11,
    fontWeight: '600'
  },
  metaBar: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center'
  },
  metaText: {
    color: 'rgba(255,255,255,0.84)',
    fontSize: 11,
    fontWeight: '600'
  }
});
