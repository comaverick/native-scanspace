import { randomUuid } from '@/lib/crypto';
import { material, placementValid, roomCenter } from './domain';

/** What a paint, floor or tile from the shop makes of a surface: the values for `material`. */
export function productLook(product) {
  const m = product.scanSpace;
  return {
    productId: product._id,
    color: m.color || '#e6e1d8',
    kind: m.materialType,
    paintFinish: m.paintFinish || 'Matte',
    textureUrl: m.textureUrl || '',
    tileSize: m.tileSize || 0.6,
    coats: m.recommendedCoats || 2,
    waste: m.wastePercentage ?? 0.1
  };
}

/** A shop object as it stands in the middle of a room. Throws when it cannot stand there. */
export function productObject(product, room) {
  const dimensions = product.scanSpace?.modelDimensions;
  if (!dimensions?.width || !dimensions.height || !dimensions.depth) {
    throw new Error('This product needs dimensions before it can be placed.');
  }
  const center = roomCenter(room);
  const item = {
    id: randomUuid(),
    productId: product._id,
    name: product.name,
    modelUrl: '',
    position: {
      x: Math.round(center.x * 100) / 100,
      y: 0,
      z: Math.round(center.z * 100) / 100
    },
    rotation: 0,
    dimensions,
    color: product.scanSpace?.color || '#ad8563'
  };
  if (!placementValid(item, room.floorPolygon)) {
    throw new Error('This object is too large for the current room outline.');
  }
  return item;
}

/** Changes `room`: a paint goes on every wall, a floor on the floor, an object in the middle. Returns what is chosen then. */
export function putProduct(room, product) {
  if (product.scanSpace.materialType === 'object') {
    const item = productObject(product, room);
    room.placedProducts.push(item);
    return item.id;
  }
  // (what has a new look keeps its scanned one beside it)
  const wear = (owner, look, scanned) => {
    owner[scanned] ||= owner[look];
    owner[look] = material({ ...owner[look], ...productLook(product) });
  };
  if (product.scanSpace.materialType === 'paint') {
    for (const wall of room.walls) wear(wall, 'material', 'scannedMaterial');
    return 'walls';
  }
  wear(room, 'floorMaterial', 'scannedFloorMaterial');
  return 'floor';
}
