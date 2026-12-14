'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { ProductCard } from '@/features/catalog/product-card';
import { messageOf } from '@/lib/api';
import { Empty, ErrorBox, Loading, PageTitle } from '@/components/ui';
import { isCustomerUser } from '@/lib/access';
import { useShop } from '@/store/shop';
import { FavoriteToggle } from './favorite-toggle';
import { favoriteKey, useFavorites, type FavoriteOffer } from './use-favorites';

export function FavoritesView() {
  const shop = useShop();
  const router = useRouter();
  const favorites = useFavorites();
  const [opening, setOpening] = useState(false);

  async function visit(offer: FavoriteOffer) {
    setOpening(true);
    try {
      if (await shop.openStore(offer.store.id)) {
        router.push('/?scope=store#san-pham');
      }
    } finally {
      setOpening(false);
    }
  }
  async function add(offer: FavoriteOffer) {
    setOpening(true);
    try {
      if (await shop.addOneToCart(offer.store.id, offer.id))
        shop.notice(`Đã thêm ${offer.name} vào giỏ của ${offer.store.name}.`);
    } catch (error) {
      shop.notice(messageOf(error), true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="container retail-favorites-page">
      <PageTitle title="Sản phẩm yêu thích" />
      {!shop.user ? (
        <Empty title="Đăng nhập để xem sản phẩm yêu thích">
          <Link href="/login" className="button">
            Đăng nhập
          </Link>
        </Empty>
      ) : !isCustomerUser(shop.user) ? (
        <Empty title="Danh sách yêu thích dành cho khách hàng" />
      ) : (
        <>
          <ErrorBox error={favorites.error} retry={favorites.refresh} />
          {favorites.loading && !favorites.data && <Loading label="Đang tải sản phẩm yêu thích…" />}
          {favorites.data?.length === 0 && (
            <Empty title="Bạn chưa lưu sản phẩm nào">
              <p>Bấm vào biểu tượng tim trên sản phẩm để lưu lại.</p>
              <Link href="/#san-pham" className="button">
                Khám phá sản phẩm <ArrowRight size={16} />
              </Link>
            </Empty>
          )}
          {!!favorites.data?.length && (
            <div className="shopgo-retail-product-results">
              <div className="product-grid">
                {favorites.data.map((offer) => {
                  const openDetails = () =>
                    router.push(`/cua-hang/${offer.store.id}/san-pham/${offer.id}`);
                  return (
                    <ProductCard
                      key={favoriteKey(offer)}
                      product={offer}
                      store={offer.store}
                      busy={opening}
                      sellable={offer.sellable}
                      onOpen={openDetails}
                      onVisit={() => void visit(offer)}
                      onAdd={() => void add(offer)}
                      favorite={
                        <FavoriteToggle
                          name={offer.name}
                          saved
                          disabled={favorites.busy}
                          onToggle={() => void favorites.toggle(offer)}
                        />
                      }
                    />
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
