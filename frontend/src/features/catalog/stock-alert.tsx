'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useShop } from '@/store/shop';
import { isCustomerUser } from '@/lib/access';
import { api } from '@/lib/api';
import { useResource } from '@/hooks/use-resource';
import { ErrorBox } from '@/components/ui';

export function StockAlert({ storeId, skuId }: { storeId: string; skuId: string }) {
  const shop = useShop(),
    path = `/stores/${storeId}/products/${skuId}/stock-alert`;
  const alert = useResource<{ subscribed: boolean; availableSkuId?: string }>(
    isCustomerUser(shop.user) ? path : null,
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function toggle() {
    if (!shop.user) {
      shop.openAuth();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api<{ subscribed: boolean }>(path, {
        token: shop.token,
        method: alert.data?.subscribed ? 'DELETE' : 'PUT',
      });
      alert.updateData(() => saved);
    } catch (e) {
      setError(e);
      alert.refresh();
    } finally {
      setBusy(false);
    }
  }
  if (shop.user && !isCustomerUser(shop.user)) return null;
  if (alert.data?.availableSkuId && alert.data.availableSkuId !== skuId)
    return (
      <Link
        className="button secondary"
        href={`/cua-hang/${storeId}/san-pham/${alert.data.availableSkuId}`}
      >
        Xem lô còn hàng
      </Link>
    );
  return (
    <div>
      <button
        className="button secondary"
        disabled={busy || (!!shop.user && !alert.data)}
        onClick={() => void toggle()}
      >
        {alert.data?.subscribed ? 'Hủy nhắc khi có hàng' : 'Báo tôi khi có hàng'}
      </button>
      <ErrorBox error={error ?? alert.error} retry={alert.refresh} />
    </div>
  );
}
