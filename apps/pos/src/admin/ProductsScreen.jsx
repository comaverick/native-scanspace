import { useState } from 'react';
import { formatPrice } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { Pane } from '../Pane.jsx';
import { ProductList } from '../ProductList.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { useLoad } from '../useLoad.js';

const blank = () => ({
  id: `prod-${crypto.randomUUID()}`, sku: '', barcode: '', name: '', brand: '', category: '', description: '', unit: 'piece', price: '',
  allowFraction: false, lowStockAt: 5, active: true
});

export function ProductsScreen({ refreshProducts }) {
  const { data, error, refresh } = useLoad(shop.catalog);
  const [editing, setEditing] = useState(null);
  return <Pane title="Products" error={error} loading={!data} action={<button className="plain strong" onClick={() => setEditing(blank())}>Add Product</button>}>
      {data && <ProductList products={data} row={p => <button className="row" onClick={() => setEditing(p)}>
            <span className="row-text"><span>{p.name}</span><small>{p.sku}{!p.active && ' · Not sold'}</small></span>
            <span className="row-end"><span>{formatPrice(p.price)}</span><small>per {p.unit}</small></span><Icon name="chevron" />
          </button>} />}
      {editing && <ProductSheet product={editing} categories={[...new Set(data.map(p => p.category).filter(Boolean))]} onClose={() => setEditing(null)} onDone={async () => {
        setEditing(null);
        await Promise.all([refresh(), refreshProducts().catch(() => {})]);
      }} />}
    </Pane>;
}

function ProductSheet({ product, categories, onClose, onDone }) {
  const [p, setP] = useState({ ...product, price: String(product.price), lowStockAt: String(product.lowStockAt) });
  const text = key => ({ value: p[key], onChange: e => setP({ ...p, [key]: e.target.value }) });
  const check = key => ({ type: 'checkbox', checked: p[key], onChange: e => setP({ ...p, [key]: e.target.checked }) });
  const valid = p.name.trim() && p.sku.trim() && p.unit.trim() && p.price !== '' && Number(p.price) >= 0 && p.lowStockAt !== '';
  return <SheetForm title={product.name ? 'Edit Product' : 'New Product'} action="Save" valid={Boolean(valid)} onClose={onClose} onSubmit={async () => {
    await shop.saveProduct({ ...p, price: Number(p.price), lowStockAt: Number(p.lowStockAt) });
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>Name</span><input required maxLength={150} {...text('name')} /></label>
        <label className="field"><span>SKU</span><input required maxLength={40} {...text('sku')} /></label>
        <label className="field"><span>Barcode</span><input maxLength={60} placeholder="Scan or type, optional" {...text('barcode')} onKeyDown={e => e.key === 'Enter' && e.preventDefault()} /></label>
        <label className="field"><span>Brand</span><input maxLength={80} placeholder="Optional" {...text('brand')} /></label>
        <label className="field"><span>Category</span><input maxLength={80} list="categories" placeholder="Optional" {...text('category')} /></label>
        <datalist id="categories">{categories.map(c => <option key={c} value={c} />)}</datalist>
      </div>
      <div className="group">
        <label className="field"><span>Price</span><input type="number" min="0" step="0.01" required placeholder="0.00" {...text('price')} /></label>
        <label className="field"><span>Sold per</span><input required maxLength={20} {...text('unit')} /></label>
        <label className="field"><span>Part quantities, like 0.5</span><input {...check('allowFraction')} /></label>
        <label className="field"><span>Low stock at</span><input type="number" min="0" step="0.001" required {...text('lowStockAt')} /></label>
      </div>
      <div className="group">
        <label className="field tall"><span>Description</span><textarea rows={4} maxLength={2000} {...text('description')} /></label>
        <label className="field"><span>Sold in all branches</span><input {...check('active')} /></label>
      </div>
    </SheetForm>;
}
