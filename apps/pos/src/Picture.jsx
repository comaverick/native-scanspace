import drill from '../../ecommerce/assets/store/product-drill.webp';
import fasteners from '../../ecommerce/assets/store/product-fasteners.webp';
import hammer from '../../ecommerce/assets/store/product-hammer.webp';
import paint from '../../ecommerce/assets/store/product-paint.webp';
import { Icon } from './Icon.jsx';
import { ProductName } from './ProductName.jsx';
import tile from './pictures/tile.webp';
import wood from './pictures/wood.webp';

// What the customer app shows for the same products: its photos, and the colors of the paints and floors.
const LOOKS = {
  'prod-drill-18v': { photo: drill },
  'prod-impact-driver': { photo: drill },
  'prod-claw-hammer': { photo: hammer },
  'prod-laser-measure': { icon: 'measure' },
  'prod-fastener-kit': { photo: fasteners },
  'prod-masonry-bolts': { photo: fasteners },
  'prod-paint-warm-white-1l': { photo: paint },
  'prod-paint-warm-white-4l': { photo: paint },
  'prod-paint-sage-1l': { paint: '#a0afa4' },
  'prod-paint-sage-4l': { paint: '#a0afa4' },
  'prod-paint-mist-blue-4l': { paint: '#b3c0c7' },
  'prod-paint-clay-4l': { paint: '#d9b09a' },
  'prod-paint-sand-4l': { paint: '#e5d3a4' },
  'prod-paint-forest-4l': { paint: '#53665b' },
  'prod-paint-slate-4l': { paint: '#424e55' },
  'prod-paint-pure-white-4l': { paint: '#ffffff' },
  'prod-floor-oak': { floor: '#b99d7a', grain: wood },
  'prod-floor-walnut': { floor: '#765641', grain: wood },
  'prod-floor-light-vinyl': { floor: '#d1bb95', grain: wood },
  'prod-floor-stone-tile': { floor: '#c5c7c2', grain: tile },
  'prod-elec-wire': { icon: 'wire' },
  'prod-obj-shelving': { icon: 'shelves' },
  'prod-obj-sofa': { icon: 'sofa' },
  'prod-obj-table': { icon: 'table' }
};

// A product added by the shop has no photo, so it gets the icon of its category. The photo is for the category itself, on Sell.
const CATEGORIES = {
  Electrical: { icon: 'electrical' },
  Fasteners: { icon: 'fasteners', photo: fasteners },
  Flooring: { icon: 'flooring', floor: '#b99d7a', grain: wood },
  'Hand Tools': { icon: 'handTools', photo: hammer },
  Hardware: { icon: 'hardware' },
  Paint: { icon: 'paint', photo: paint },
  Plumbing: { icon: 'plumbing' },
  'Power Tools': { icon: 'powerTools', photo: drill },
  Safety: { icon: 'safety' }
};

/** A product's picture, by its `id`, or by its `category` alone. It adds nothing to the name beside it, so it is not read out. */
export function Picture({ id, category }) {
  const look = id ? LOOKS[id] || { icon: CATEGORIES[category]?.icon } : CATEGORIES[category] || {};
  const style = look.photo ? { backgroundImage: `url(${look.photo})` }
    : look.floor ? { backgroundColor: look.floor, backgroundImage: `url(${look.grain})`, backgroundBlendMode: 'soft-light' } : undefined;
  return <span className="picture" aria-hidden="true" style={style}>
      {look.paint ? <span className="lid" style={{ background: look.paint }} /> : !style && <Icon name={look.icon || 'stock'} />}
    </span>;
}

/** The picture and the name, for a row of a list. `product` needs an id, a name, and a category if there is one. */
export const PicturedName = ({ product }) => <span className="pictured"><Picture id={product.id} category={product.category} /><ProductName name={product.name} /></span>;
