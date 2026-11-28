export const paintColors = [{
  id: 'warm-white',
  name: 'Warm white',
  color: '#eee8dd'
}, {
  id: 'sage',
  name: 'Sage',
  color: '#a0afa4'
}, {
  id: 'mist-blue',
  name: 'Mist blue',
  color: '#b3c0c7'
}, {
  id: 'clay',
  name: 'Clay',
  color: '#d9b09a'
}, {
  id: 'sand',
  name: 'Sand',
  color: '#e5d3a4'
}, {
  id: 'forest',
  name: 'Forest',
  color: '#53665b'
}, {
  id: 'slate',
  name: 'Slate',
  color: '#424e55'
}, {
  id: 'white',
  name: 'White',
  color: '#ffffff'
}];

export const paintFinishes = ['Matte', 'Eggshell', 'Satin'];

export const floorFinishes = [{
  id: 'oak',
  name: 'Natural oak',
  kind: 'Wood',
  pattern: 'plank',
  color: '#b99d7a'
}, {
  id: 'walnut',
  name: 'Walnut',
  kind: 'Wood',
  pattern: 'plank',
  color: '#765641'
}, {
  id: 'stone',
  name: 'Soft stone',
  kind: 'Tile',
  pattern: 'tile',
  color: '#c5c7c2'
}, {
  id: 'light-vinyl',
  name: 'Light oak',
  kind: 'Vinyl',
  pattern: 'plank',
  color: '#d1bb95'
}];

export function defaultFinishSelections() {
  return {
    walls: {
      color: '#eee8dd',
      finish: 'Matte'
    },
    floor: {
      finishId: 'oak',
      direction: 'lengthwise'
    }
  };
}

export function sanitizeScanCustomization(value) {
  const raw = value;
  if (!raw || raw.version !== 1) return null;
  const result = {
    version: 1
  };
  const paint = raw.walls;
  if (typeof paint?.color === 'string' && /^#[0-9a-f]{6}$/i.test(paint.color) && paintFinishes.includes(paint.finish)) {
    result.walls = {
      color: paint.color.toLowerCase(),
      finish: paint.finish
    };
  }
  if (raw.floor && floorFinishes.some(finish => finish.id === raw.floor?.finishId) && ['lengthwise', 'crosswise'].includes(raw.floor.direction)) {
    result.floor = {
      finishId: raw.floor.finishId,
      direction: raw.floor.direction
    };
  }
  return result.walls || result.floor ? result : null;
}
