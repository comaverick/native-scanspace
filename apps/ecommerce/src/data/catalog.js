const drillImg = require('@/assets/store/product-drill.webp');
const hammerImg = require('@/assets/store/product-hammer.webp');
const fastenersImg = require('@/assets/store/product-fasteners.webp');

export const STORE_BRANCHES = [{
  _id: 'branch-makati',
  name: 'Makati Main Branch',
  code: 'MKT-01',
  address: '124 Ayala Ave. Ext., Makati City, Metro Manila',
  phone: '(02) 8555-0142'
}, {
  _id: 'branch-qc',
  name: 'Quezon City Depot',
  code: 'QC-02',
  address: '482 Commonwealth Ave., Diliman, Quezon City',
  phone: '(02) 8555-0188'
}, {
  _id: 'branch-bgc',
  name: 'BGC High Street Hardware',
  code: 'BGC-03',
  address: '9th Ave. cor. 28th St., Bonifacio Global City, Taguig',
  phone: '(02) 8555-0195'
}];

export const STORE_PRODUCTS = [{
  _id: 'prod-drill-18v',
  name: '18V Brushless Cordless Hammer Drill Kit',
  sku: 'MLR-PT-1801',
  brand: 'Multirays Pro',
  category: 'Power Tools',
  description: 'High-torque 18V brushless motor delivers up to 65 Nm for masonry, hardwood, and steel fastening. Includes two 2.0Ah lithium-ion battery packs, fast charger, and contractor carrying case.',
  unit: 'set',
  sellingPrice: 6490,
  localImage: drillImg,
  branchStock: {
    'branch-makati': 14,
    'branch-qc': 9,
    'branch-bgc': 6
  }
}, {
  _id: 'prod-impact-driver',
  name: '20V Compact Impact Driver (Bare Tool)',
  sku: 'MLR-PT-2045',
  brand: 'Multirays Pro',
  category: 'Power Tools',
  description: 'Ultra-compact 130 mm head length reaches tight framing and cabinetry spaces with 180 Nm peak fastening torque and 3-speed LED work light.',
  unit: 'unit',
  sellingPrice: 4250,
  localImage: drillImg,
  branchStock: {
    'branch-makati': 8,
    'branch-qc': 0,
    'branch-bgc': 5
  }
}, {
  _id: 'prod-claw-hammer',
  name: 'Forged Steel Curved Claw Hammer · 16 oz',
  sku: 'MLR-HT-1602',
  brand: 'ForgeCraft',
  category: 'Hand Tools',
  description: 'One-piece drop-forged high-carbon steel head with anti-vibration textured rubber grip and magnetic nail starter for smooth framing and finish work.',
  unit: 'piece',
  sellingPrice: 685,
  localImage: hammerImg,
  branchStock: {
    'branch-makati': 42,
    'branch-qc': 28,
    'branch-bgc': 19
  }
}, {
  _id: 'prod-laser-measure',
  name: 'Digital Laser Distance Measurer · 40 m',
  sku: 'MLR-HT-4010',
  brand: 'Multirays Pro',
  category: 'Hand Tools',
  description: 'Pocket-sized ±2 mm precision laser meter with area, volume, and continuous tracking modes — ideal companion for verifying ScanSpace room layouts.',
  unit: 'unit',
  sellingPrice: 1890,
  branchStock: {
    'branch-makati': 16,
    'branch-qc': 12,
    'branch-bgc': 7
  }
}, {
  _id: 'prod-fastener-kit',
  name: 'Stainless Steel Screw & Wall Anchor Assortment · 240 pcs',
  sku: 'MLR-FS-2400',
  brand: 'GripHold',
  category: 'Fasteners',
  description: 'Corrosion-resistant 304 stainless pan-head screws paired with ribbed nylon masonry and drywall expansion anchors in a latching organizer tray.',
  unit: 'box',
  sellingPrice: 540,
  localImage: fastenersImg,
  branchStock: {
    'branch-makati': 65,
    'branch-qc': 40,
    'branch-bgc': 32
  }
}, {
  _id: 'prod-masonry-bolts',
  name: 'Heavy-Duty Concrete Wedge Anchors · M10 × 90 mm (20 pcs)',
  sku: 'MLR-FS-1090',
  brand: 'GripHold',
  category: 'Fasteners',
  description: 'Zinc-plated carbon steel expansion wedge anchors engineered for structural shelving, brackets, and machinery mounting in solid concrete.',
  unit: 'pack',
  sellingPrice: 790,
  localImage: fastenersImg,
  branchStock: {
    'branch-makati': 24,
    'branch-qc': 18,
    'branch-bgc': 0
  }
},
// Paint catalog (ScanSpace-integrated with multi-size variant packages for knapsack optimization!)
{
  _id: 'prod-paint-warm-white-1l',
  name: 'Warm White Interior Latex Paint · Matte (1 L)',
  sku: 'MLR-PNT-WW1',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Low-VOC, ultra-washable interior acrylic latex in Warm White. Smooth matte sheen hides minor wall imperfections with 10 m²/L coverage per coat.',
  unit: 'can',
  sellingPrice: 285,
  branchStock: {
    'branch-makati': 45,
    'branch-qc': 30,
    'branch-bgc': 25
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#eee8dd',
    paintFinish: 'Matte',
    variantGroup: 'warm-white-matte',
    coveragePerLiter: 10,
    packageVolume: 1,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-warm-white-4l',
  name: 'Warm White Interior Latex Paint · Matte (4 L)',
  sku: 'MLR-PNT-WW4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: '4-liter low-VOC Warm White matte interior paint for living rooms and bedrooms. Fast recoat in 2 hours with superior hiding power.',
  unit: 'can',
  sellingPrice: 980,
  branchStock: {
    'branch-makati': 34,
    'branch-qc': 22,
    'branch-bgc': 18
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#eee8dd',
    paintFinish: 'Matte',
    variantGroup: 'warm-white-matte',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-sage-4l',
  name: 'Sage Leaf Interior Latex Paint · Matte (4 L)',
  sku: 'MLR-PNT-SG4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Calming botanical sage matte acrylic wall finish. Odorless formula ideal for bedrooms, home offices, and accent walls.',
  unit: 'can',
  sellingPrice: 1040,
  branchStock: {
    'branch-makati': 20,
    'branch-qc': 15,
    'branch-bgc': 12
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#a0afa4',
    paintFinish: 'Matte',
    variantGroup: 'sage-matte',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-sage-1l',
  name: 'Sage Leaf Interior Latex Paint · Matte (1 L)',
  sku: 'MLR-PNT-SG1',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Touch-up and trim 1-liter tin in Sage Leaf matte acrylic latex.',
  unit: 'can',
  sellingPrice: 310,
  branchStock: {
    'branch-makati': 28,
    'branch-qc': 19,
    'branch-bgc': 14
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#a0afa4',
    paintFinish: 'Matte',
    variantGroup: 'sage-matte',
    coveragePerLiter: 10,
    packageVolume: 1,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-mist-blue-4l',
  name: 'Mist Blue Interior Paint · Eggshell (4 L)',
  sku: 'MLR-PNT-MB4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Soft coastal blue with a wipeable eggshell lustre tailored for hallways, nurseries, and sunlit living spaces.',
  unit: 'can',
  sellingPrice: 1090,
  branchStock: {
    'branch-makati': 16,
    'branch-qc': 10,
    'branch-bgc': 11
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#b3c0c7',
    paintFinish: 'Eggshell',
    variantGroup: 'mist-blue-eggshell',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-clay-4l',
  name: 'Terracotta Clay Interior Paint · Matte (4 L)',
  sku: 'MLR-PNT-CL4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Warm earthen clay pigment that adds depth to feature walls and dining rooms with rich matte coverage.',
  unit: 'can',
  sellingPrice: 1120,
  branchStock: {
    'branch-makati': 14,
    'branch-qc': 8,
    'branch-bgc': 10
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#d9b09a',
    paintFinish: 'Matte',
    variantGroup: 'clay-matte',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-sand-4l',
  name: 'Warm Sand Interior Paint · Satin (4 L)',
  sku: 'MLR-PNT-SN4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Moisture-resistant satin sheen in soft sandstone neutral — great for kitchens, baths, and trim.',
  unit: 'can',
  sellingPrice: 1150,
  branchStock: {
    'branch-makati': 18,
    'branch-qc': 14,
    'branch-bgc': 9
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#e5d3a4',
    paintFinish: 'Satin',
    variantGroup: 'sand-satin',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-forest-4l',
  name: 'Deep Forest Interior Paint · Matte (4 L)',
  sku: 'MLR-PNT-FR4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Architectural deep evergreen matte finish designed for dramatic study walls and modern millwork.',
  unit: 'can',
  sellingPrice: 1180,
  branchStock: {
    'branch-makati': 12,
    'branch-qc': 9,
    'branch-bgc': 7
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#53665b',
    paintFinish: 'Matte',
    variantGroup: 'forest-matte',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-slate-4l',
  name: 'Charcoal Slate Interior Paint · Satin (4 L)',
  sku: 'MLR-PNT-SL4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Scuff-resistant charcoal slate satin finish formulated for high-traffic interiors and architectural contrast.',
  unit: 'can',
  sellingPrice: 1190,
  branchStock: {
    'branch-makati': 11,
    'branch-qc': 12,
    'branch-bgc': 8
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#424e55',
    paintFinish: 'Satin',
    variantGroup: 'slate-satin',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-paint-pure-white-4l',
  name: 'Pure Ceiling & Wall White · Matte (4 L)',
  sku: 'MLR-PNT-WH4',
  brand: 'Multirays Coat',
  category: 'Paint',
  description: 'Crisp non-yellowing pure white matte latex paint for bright ceilings and clean architectural walls.',
  unit: 'can',
  sellingPrice: 920,
  branchStock: {
    'branch-makati': 50,
    'branch-qc': 40,
    'branch-bgc': 35
  },
  scanSpace: {
    enabled: true,
    materialType: 'paint',
    color: '#ffffff',
    paintFinish: 'Matte',
    variantGroup: 'white-matte',
    coveragePerLiter: 10,
    packageVolume: 4,
    recommendedCoats: 2,
    wastePercentage: 0.1
  }
},
// Flooring catalog (ScanSpace-integrated)
{
  _id: 'prod-floor-oak',
  name: 'Natural Oak Engineered Wood Planks · 2.2 m²',
  sku: 'MLR-FLR-OAK22',
  brand: 'TimberLine',
  category: 'Flooring',
  description: 'Click-lock 12 mm engineered oak flooring with brushed natural grain and AC4 wear layer. Each box covers 2.20 m².',
  unit: 'box',
  sellingPrice: 1650,
  branchStock: {
    'branch-makati': 48,
    'branch-qc': 36,
    'branch-bgc': 24
  },
  scanSpace: {
    enabled: true,
    materialType: 'wood',
    floorFinishId: 'oak',
    color: '#b99d7a',
    coveragePerPack: 2.2,
    tileSize: 0.22,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-floor-walnut',
  name: 'Smoked Walnut Hardwood Planks · 2.0 m²',
  sku: 'MLR-FLR-WLN20',
  brand: 'TimberLine',
  category: 'Flooring',
  description: 'Rich espresso walnut plank flooring with beveled edges and moisture-sealed tongue-and-groove locking. Each box covers 2.00 m².',
  unit: 'box',
  sellingPrice: 1890,
  branchStock: {
    'branch-makati': 30,
    'branch-qc': 20,
    'branch-bgc': 16
  },
  scanSpace: {
    enabled: true,
    materialType: 'wood',
    floorFinishId: 'walnut',
    color: '#765641',
    coveragePerPack: 2.0,
    tileSize: 0.22,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-floor-stone-tile',
  name: 'Soft Stone Matte Porcelain Tiles 60×60 cm · 1.44 m²',
  sku: 'MLR-FLR-STN14',
  brand: 'TerraTile',
  category: 'Flooring',
  description: 'Rectified 600×600 mm slip-resistant porcelain stone tiles (4 tiles per box, 1.44 m² coverage) for living areas, kitchens, and baths.',
  unit: 'box',
  sellingPrice: 760,
  branchStock: {
    'branch-makati': 75,
    'branch-qc': 60,
    'branch-bgc': 44
  },
  scanSpace: {
    enabled: true,
    materialType: 'tile',
    floorFinishId: 'stone',
    color: '#c5c7c2',
    coveragePerPack: 1.44,
    tileSize: 0.6,
    wastePercentage: 0.1
  }
}, {
  _id: 'prod-floor-light-vinyl',
  name: 'Light Oak Waterproof SPC Vinyl Planks · 2.4 m²',
  sku: 'MLR-FLR-VNL24',
  brand: 'TimberLine',
  category: 'Flooring',
  description: '100% waterproof rigid-core SPC vinyl with attached IXPE acoustic underlayment. Easy score-and-snap installation; 2.40 m² per box.',
  unit: 'box',
  sellingPrice: 1420,
  branchStock: {
    'branch-makati': 52,
    'branch-qc': 38,
    'branch-bgc': 28
  },
  scanSpace: {
    enabled: true,
    materialType: 'vinyl',
    floorFinishId: 'light-vinyl',
    color: '#d1bb95',
    coveragePerPack: 2.4,
    tileSize: 0.2,
    wastePercentage: 0.1
  }
},
// Electrical, Plumbing, Safety
{
  _id: 'prod-elec-wire',
  name: 'THHN Stranded Copper Building Wire · 3.5 mm² (150 m)',
  sku: 'MLR-EL-35150',
  brand: 'VoltGuard',
  category: 'Electrical',
  description: 'PNS-certified 99.9% pure annealed copper conductor with flame-retardant nylon-jacketed PVC insulation rated 600V.',
  unit: 'box',
  sellingPrice: 4380,
  branchStock: {
    'branch-makati': 18,
    'branch-qc': 25,
    'branch-bgc': 10
  }
}, {
  _id: 'prod-elec-outlet',
  name: 'Duplex Grounded Universal Wall Outlet w/ USB-C',
  sku: 'MLR-EL-8820',
  brand: 'VoltGuard',
  category: 'Electrical',
  description: 'Polycarbonate matte-white duplex universal receptacle with 20W PD USB-C fast charging port and child safety shutters.',
  unit: 'piece',
  sellingPrice: 495,
  branchStock: {
    'branch-makati': 60,
    'branch-qc': 45,
    'branch-bgc': 52
  }
}, {
  _id: 'prod-plumb-mixer',
  name: 'Brushed Nickel Pull-Down Kitchen Faucet Mixer',
  sku: 'MLR-PL-4412',
  brand: 'AquaFlow',
  category: 'Plumbing',
  description: 'Lead-free 304 stainless steel single-handle kitchen mixer with ceramic disc cartridge and dual-mode magnetic pull-down spray head.',
  unit: 'set',
  sellingPrice: 3290,
  branchStock: {
    'branch-makati': 11,
    'branch-qc': 14,
    'branch-bgc': 8
  }
}, {
  _id: 'prod-safety-kit',
  name: 'Contractor Safety Kit (Hard Hat, Glasses & Gloves)',
  sku: 'MLR-SF-1003',
  brand: 'SafeBuild',
  category: 'Safety',
  description: 'ANSI-rated vented ABS hard hat with ratchet suspension, anti-fog polycarbonate safety glasses, and nitrile-dipped cut-resistant gloves.',
  unit: 'set',
  sellingPrice: 1180,
  branchStock: {
    'branch-makati': 30,
    'branch-qc': 22,
    'branch-bgc': 16
  }
},
// Furniture & Fixtures (ScanSpace 3D placeable objects)
{
  _id: 'prod-obj-shelving',
  name: 'Heavy-Duty 5-Tier Steel Storage Rack (1.2×0.5×1.8 m)',
  sku: 'MLR-FX-5012',
  brand: 'Multirays Pro',
  category: 'Hardware',
  description: 'Boltless powder-coated steel shelving unit supporting 175 kg per shelf. Preview exact floor footprint in ScanSpace before pickup.',
  unit: 'unit',
  sellingPrice: 3490,
  branchStock: {
    'branch-makati': 15,
    'branch-qc': 12,
    'branch-bgc': 9
  },
  scanSpace: {
    enabled: true,
    materialType: 'object',
    color: '#4f5a61',
    modelDimensions: {
      width: 1.2,
      height: 1.8,
      depth: 0.5
    }
  }
}, {
  _id: 'prod-obj-workbench',
  name: 'Solid Hardwood Garage Workbench (1.5×0.65×0.85 m)',
  sku: 'MLR-FX-6515',
  brand: 'ForgeCraft',
  category: 'Hardware',
  description: 'Thick 35 mm butcher-block oak worktop on a reinforced steel frame with adjustable leveling feet.',
  unit: 'unit',
  sellingPrice: 7850,
  branchStock: {
    'branch-makati': 6,
    'branch-qc': 4,
    'branch-bgc': 5
  },
  scanSpace: {
    enabled: true,
    materialType: 'object',
    color: '#b28c61',
    modelDimensions: {
      width: 1.5,
      height: 0.85,
      depth: 0.65
    }
  }
}, {
  _id: 'prod-obj-cabinet',
  name: 'Modular Base Utility Cabinet (1.5×0.45×0.85 m)',
  sku: 'MLR-FX-4515',
  brand: 'TimberLine',
  category: 'Hardware',
  description: 'Moisture-sealed laminated oak sideboard & utility base cabinet with soft-close hinges for living spaces or utility rooms.',
  unit: 'unit',
  sellingPrice: 7200,
  branchStock: {
    'branch-makati': 9,
    'branch-qc': 7,
    'branch-bgc': 6
  },
  scanSpace: {
    enabled: true,
    materialType: 'object',
    color: '#b2956e',
    modelDimensions: {
      width: 1.5,
      height: 0.85,
      depth: 0.45
    }
  }
}, {
  _id: 'prod-obj-sofa',
  name: '3-Seater Linen Living Sofa (2.3×0.9×0.85 m)',
  sku: 'MLR-FX-2309',
  brand: 'HomeCraft',
  category: 'Hardware',
  description: 'Full-scale reference 3-seater sofa for testing room clearance and wall color pairings in ScanSpace.',
  unit: 'unit',
  sellingPrice: 12900,
  branchStock: {
    'branch-makati': 5,
    'branch-qc': 4,
    'branch-bgc': 3
  },
  scanSpace: {
    enabled: true,
    materialType: 'object',
    color: '#bb7756',
    modelDimensions: {
      width: 2.3,
      height: 0.85,
      depth: 0.9
    }
  }
}, {
  _id: 'prod-obj-table',
  name: 'Solid Oak Coffee Table (1.15×0.6×0.42 m)',
  sku: 'MLR-FX-1156',
  brand: 'HomeCraft',
  category: 'Hardware',
  description: 'Low-profile kiln-dried oak coffee table with chamfered edges for living room layout planning.',
  unit: 'unit',
  sellingPrice: 2490,
  branchStock: {
    'branch-makati': 10,
    'branch-qc': 8,
    'branch-bgc': 7
  },
  scanSpace: {
    enabled: true,
    materialType: 'object',
    color: '#886444',
    modelDimensions: {
      width: 1.15,
      height: 0.42,
      depth: 0.6
    }
  }
}];

/**
 * Puts the shop's own products, prices and stock in place of the built-in ones. What only the app knows (photos, 3D
 * models) stays with the product it belongs to. The lists keep their identity, since the whole app holds on to them.
 */
export function applyShopCatalog({ branches, products }) {
  STORE_BRANCHES.splice(0, STORE_BRANCHES.length, ...branches.map(({ id, ...branch }) => ({ ...branch, _id: id })));
  const known = new Map(STORE_PRODUCTS.map(p => [p._id, p]));
  STORE_PRODUCTS.splice(0, STORE_PRODUCTS.length, ...products.map(({ id, price, stock, ...product }) => ({
    ...known.get(id),
    ...product,
    description: product.description || known.get(id)?.description || '',
    _id: id,
    sellingPrice: price,
    branchStock: stock
  })));
}

export function getBranchStock(product, branchId, reservedByBranchProduct = {}) {
  if (!branchId) return 99;
  const base = product.branchStock[branchId] ?? 0;
  const reserved = reservedByBranchProduct[`${branchId}:${product._id}`] ?? 0;
  return Math.max(0, base - reserved);
}

export function getCatalogForBranch(branchId, reservedByBranchProduct = {}) {
  return STORE_PRODUCTS.map(product => ({
    ...product,
    availableQuantity: branchId ? getBranchStock(product, branchId, reservedByBranchProduct) : undefined
  }));
}

export function getProductById(id, branchId = '', reservedByBranchProduct = {}) {
  const found = STORE_PRODUCTS.find(p => p._id === id);
  if (!found) return undefined;
  return {
    ...found,
    availableQuantity: branchId ? getBranchStock(found, branchId, reservedByBranchProduct) : undefined
  };
}

export function getBranchById(branchId) {
  return STORE_BRANCHES.find(b => b._id === branchId);
}

/** "Claw Hammer · 16 oz" is the product and its size, so a card can show each on its own line. The staff system has the same in packages/shared. */
export function splitName(name) {
  const [, title, size, bracket] = name.match(/^(.*?)(?: · (.*)| \(([^()]*)\))?$/);
  return { title, detail: size || bracket || '' };
}

/** "Sage Leaf" for "Sage Leaf Interior Latex Paint · Matte (4 L)" */
export function paintName(paint) {
  return splitName(paint.name).title.replace(/ Interior( Latex)? Paint$/, '');
}

/** Whole pesos without ".00", so a price is short. */
export function formatPrice(price) {
  const amount = Math.round(Number(price || 0) * 100) / 100;
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "Makati Main Branch" is "Makati Main" where there is little room. */
export function branchLabel(branch) {
  return branch ? branch.name.replace(/ (Branch|Depot|Hardware)$/, '') : '';
}

/** One product for each paint colour. Where a colour comes in several sizes it is the size of `like`, or else 4 L. */
export function distinctPaints(products, like) {
  const size = like?.scanSpace?.packageVolume ?? 4;
  const byColor = new Map();
  for (const product of products) {
    if (product.scanSpace?.materialType !== 'paint' || !product.scanSpace.color) continue;
    const key = product.scanSpace.color.toLowerCase();
    if (!byColor.has(key) || product.scanSpace.packageVolume === size) byColor.set(key, product);
  }
  return [...byColor.values()];
}
