import * as THREE from 'three';
import { ballOf } from '../core/scanFloor';

/**
 * What keeps the photo room quick to draw and to touch on a phone, where every line of JavaScript takes its time: the
 * room is some thousand meshes, and three.js goes through all of them for things that are the same as a moment ago.
 */

/** Parts that never move within it: where they stand is worked out again only when the group itself was moved. */
export class RigidGroup extends THREE.Group {
  settled = null;

  add(...parts) {
    this.settled = null;
    return super.add(...parts);
  }

  updateMatrixWorld(force) {
    this.updateMatrix();
    if (!force && this.settled?.equals(this.matrix)) return;
    this.settled = (this.settled || new THREE.Matrix4()).copy(this.matrix);
    super.updateMatrixWorld(true);
  }
}

const frustum = new THREE.Frustum();
const seen = new THREE.Matrix4();
/** Shows of a group that stands still in the room's own frame only what `camera` can see (three.js asks for each part by
 * way of its place in the world, at several times the cost). `userData.none`: parts with nothing in them. */
export function showInView(group, camera) {
  const { planes } = frustum.setFromProjectionMatrix(seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  for (const mesh of group.children) {
    const { center, radius } = mesh.geometry.boundingSphere;
    const { x, y, z } = center;
    let visible = !mesh.userData.none;
    for (let i = 0; visible && i < 6; i++) {
      const { normal, constant } = planes[i];
      visible = normal.x * x + normal.y * y + normal.z * z + constant >= -radius;
    }
    mesh.visible = visible;
  }
}

/** The geometry's bounding ball, without which three.js works it out corner by corner (as here, but slowly). */
export function giveBall(geometry) {
  if (geometry.boundingSphere || !geometry.attributes.position?.isBufferAttribute) return geometry;
  const { x, y, z, r } = ballOf(geometry.attributes.position.array);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), r);
  return geometry;
}

const local = new THREE.Ray();
const back = new THREE.Matrix4();
const ball = new THREE.Sphere();
const spot = new THREE.Vector3();
/** What of `objects` lies under the finger, nearest first: [{ object, distance, corner }] (corner: of the triangle hit). */
export function hitsAlong(ray, objects) {
  const hits = [];
  const test = mesh => {
    const { geometry, material } = mesh;
    if (!mesh.isMesh || !material || !geometry.attributes.position?.isBufferAttribute) return;
    if (!ray.intersectsSphere(ball.copy(giveBall(geometry).boundingSphere).applyMatrix4(mesh.matrixWorld))) return;
    local.copy(ray).applyMatrix4(back.copy(mesh.matrixWorld).invert());
    const { x: ox, y: oy, z: oz } = local.origin, { x: dx, y: dy, z: dz } = local.direction;
    const P = geometry.attributes.position.array, I = geometry.index ? geometry.index.array : null;
    const { side } = Array.isArray(material) ? material[0] : material;
    const from = geometry.drawRange.start, to = Math.min(I ? I.length : P.length / 3, from + geometry.drawRange.count);
    for (let i = from; i + 2 < to; i += 3) {
      const a = (I ? I[i] : i) * 3, b = (I ? I[i + 1] : i + 1) * 3, c = (I ? I[i + 2] : i + 2) * 3;
      // (Möller-Trumbore)
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      const ux = P[b] - ax, uy = P[b + 1] - ay, uz = P[b + 2] - az, vx = P[c] - ax, vy = P[c + 1] - ay, vz = P[c + 2] - az;
      const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx;
      const facing = ux * px + uy * py + uz * pz;
      if (facing === 0 || (side === THREE.FrontSide && facing < 0) || (side === THREE.BackSide && facing > 0)) continue;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * px + sy * py + sz * pz) / facing;
      if (u < 0 || u > 1) continue;
      const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
      const v = (dx * qx + dy * qy + dz * qz) / facing;
      if (v < 0 || u + v > 1) continue;
      const t = (vx * qx + vy * qy + vz * qz) / facing;
      if (t < 0) continue;
      spot.set(ox + dx * t, oy + dy * t, oz + dz * t).applyMatrix4(mesh.matrixWorld);
      hits.push({ object: mesh, distance: spot.distanceTo(ray.origin), point: spot.clone(), corner: a / 3 });
    }
  };
  for (const object of objects) object.traverse(test);
  return hits.sort((p, q) => p.distance - q.distance);
}

/**
 * How far away the room is, for the crisp furniture to hide behind. All that stands still is one mesh (drawing the
 * room's hundreds a second time took half of every frame), and what moves is a twin of the real thing.
 */
export function createCover() {
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const material = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
  const twins = new THREE.Group();
  scene.add(twins);
  let still = null;
  let parts = [];
  return {
    scene,
    /** parts: [{ positions, indices, count, version }], `count` of its indices drawn. Only what changed is written again. */
    setStill(next) {
      const fits = still && next.length === parts.length && next.every((p, i) => p.positions === parts[i].positions && p.indices.length === parts[i].indices.length);
      if (!fits) {
        if (still) {
          scene.remove(still);
          still.geometry.dispose();
        }
        const geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(next.reduce((n, p) => n + p.positions.length, 0));
        let at = 0;
        for (const p of next) {
          positions.set(p.positions, at);
          at += p.positions.length;
        }
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(next.reduce((n, p) => n + p.indices.length, 0)), 1));
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000);
        still = new THREE.Mesh(geometry, material);
        still.frustumCulled = false;
        scene.add(still);
      }
      const { index } = still.geometry, all = index.array;
      let corners = 0, from = 0;
      next.forEach((p, i) => {
        const had = parts[i], I = p.indices;
        if (!fits || p.indices !== had.indices || p.count !== had.count || p.version !== had.version) {
          for (let k = 0; k < p.count; k++) all[from + k] = I[k] + corners;
          // (what is not drawn: triangles without a surface)
          all.fill(0, from + p.count, from + I.length);
          if (fits) index.addUpdateRange(from, I.length);
          index.needsUpdate = true;
        }
        corners += p.positions.length / 3;
        from += I.length;
      });
      parts = next;
    },
    /** Real things that may move, or have holes (`userData.cover`: what draws only their depth): all that is seen of them
     * and hides what is behind it. */
    setMoving(objects) {
      twins.clear();
      for (const object of objects) object.traverse(it => {
        if (!it.material || !(Array.isArray(it.material) ? it.material[0] : it.material).depthWrite) return;
        const twin = it.isLineSegments ? new THREE.LineSegments(it.geometry, material) : it.isMesh ? new THREE.Mesh(it.geometry, it.userData.cover || material) : null;
        if (!twin) return;
        twin.matrixAutoUpdate = false;
        twin.matrixWorld = it.matrixWorld;
        twins.add(twin);
      });
    },
    dispose() {
      still?.geometry.dispose();
      material.dispose();
    }
  };
}
