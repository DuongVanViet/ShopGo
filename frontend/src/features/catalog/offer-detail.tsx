'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useShop } from '@/store/shop';
import { isCustomerUser } from '@/lib/access';
import { useResource } from '@/hooks/use-resource';
import { ErrorBox, Loading } from '@/components/ui';
import { ProductVisual } from '@/components/product-visual';
import { ProductPrice } from '@/components/product-price';
import { StockAlert } from './stock-alert';
import { LotPurchase } from './lot-purchase';
import type { Product, Store } from '@/types';

export function OfferDetail({ storeId, skuId }: { storeId: string; skuId: string }) {
  const shop = useShop(),
    router = useRouter(),
    store = useResource<Store>(`/stores/${storeId}`),
    offer = useResource<Product>(`/stores/${storeId}/products/${skuId}`, 15000);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function add() {
    if (!shop.token) {
      shop.openAuth();
      return;
    }
    if (!store.data) return;
    setBusy(true);
    setError(null);
    try {
      if (await shop.addOneToCart(storeId, skuId)) router.push('/gio-hang');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="container narrow">
      <section className="panel form-stack">
        <ErrorBox
          error={error ?? offer.error ?? store.error}
          retry={() => {
            offer.refresh();
            store.refresh();
          }}
        />
        {offer.loading && !offer.data && <Loading />}
        {offer.data && (
          <>
            <small>{store.data?.name}</small>
            <h1>{offer.data.name}</h1>
            <ProductVisual product={offer.data} large />
            <ProductPrice price={offer.data.price} originalPrice={offer.data.originalPrice} />
            <p>{offer.data.description}</p>
            {offer.data.hasLots && store.data && <LotPurchase skuId={skuId} store={store.data} />}
            <p>Còn {offer.data.available} đơn vị</p>
            {offer.data.available <= 0 ? (
              <StockAlert storeId={storeId} skuId={skuId} />
            ) : (
              (!shop.user || isCustomerUser(shop.user)) && (
                <button
                  className="button"
                  disabled={busy || !store.data}
                  onClick={() => void add()}
                >
                  Thêm vào giỏ
                </button>
              )
            )}
          </>
        )}
        <button
          className="text-button"
          onClick={async () => {
            if (await shop.openStore(storeId)) router.push('/?scope=store#san-pham');
          }}
        >
          Vào cửa hàng
        </button>
      </section>
    </div>
  );
}
