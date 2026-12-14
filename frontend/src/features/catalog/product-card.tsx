import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { ProductVisual } from '@/components/product-visual';
import { ProductPrice } from '@/components/product-price';
import { productUnitLabel } from '@/lib/format';
import type { Product, Store } from '@/types';

type CardProduct = Pick<
  Product,
  'name' | 'unit' | 'imageUrl' | 'price' | 'originalPrice' | 'available' | 'hasLots' | 'lotParentId'
>;
const stockUnits: Record<string, string> = { piece: 'cái', kg: 'kg', g: 'g', l: 'lít', ml: 'ml' };

export function ProductCard({
  product,
  store,
  onOpen,
  onVisit,
  onAdd,
  favorite,
  busy,
  sellable = true,
}: {
  product: CardProduct;
  store: Store | null;
  onOpen: () => void;
  onVisit: () => void;
  onAdd: () => void;
  favorite: ReactNode;
  busy: boolean;
  sellable?: boolean;
}) {
  const unit = stockUnits[product.unit] ?? productUnitLabel(product.unit).toLocaleLowerCase('vi');
  const chooseLot = product.hasLots && (!product.lotParentId || product.available <= 0);
  const action = chooseLot ? 'Chọn lô hàng' : 'Thêm vào giỏ';
  return (
    <article className="product-card shopgo-retail-product-card">
      <button
        type="button"
        className={`product-picture${product.imageUrl ? ' has-image' : ''}`}
        onClick={onOpen}
        disabled={!sellable}
        aria-label={`Xem ${product.name}`}
      >
        <ProductVisual product={product} />
      </button>
      <div className="product-info">
        <button type="button" className="product-name" disabled={!sellable} onClick={onOpen}>
          {product.name}
        </button>
        {store && (
          <div className="product-card-seller">
            Bán bởi{' '}
            <button
              type="button"
              onClick={onVisit}
              disabled={busy || !sellable}
              aria-label={`Vào cửa hàng ${store.name} và xem sản phẩm khác`}
            >
              {store.name}
            </button>
          </div>
        )}
        <span className={`stock-tag${product.available <= 0 || !sellable ? ' sold' : ''}`}>
          {sellable ? `Còn ${product.available.toLocaleString('vi-VN')} ${unit}` : 'Tạm ngừng bán'}
        </span>
        <div className="product-bottom">
          <ProductPrice price={product.price} originalPrice={product.originalPrice} />
          {favorite && (
            <div
              className="product-card-actions"
              role="group"
              aria-label={`Thao tác với ${product.name}`}
            >
              <button
                type="button"
                className="product-card-add"
                aria-label={chooseLot ? `Chọn lô ${product.name}` : `Thêm ${product.name}`}
                title={action}
                disabled={busy || !sellable || !store || (product.available <= 0 && !chooseLot)}
                onClick={chooseLot ? onOpen : onAdd}
              >
                <Plus size={21} aria-hidden="true" />
              </button>
              {favorite}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
