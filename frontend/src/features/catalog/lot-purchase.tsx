'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useShop } from '@/store/shop';
import { api, ApiError } from '@/lib/api';
import { ErrorBox } from '@/components/ui';
import { money } from '@/lib/format';
import { isCustomerUser } from '@/lib/access';
import type { Store } from '@/types';
type Plan = {
  confirmation: string;
  total: number;
  items: {
    skuId: string;
    name: string;
    quantity: number;
    price: number;
    expiresOn: string | null;
  }[];
};
export function LotPurchase({ skuId, store }: { skuId: string; store: Store }) {
  const shop = useShop(),
    router = useRouter(),
    [qty, setQty] = useState(1),
    [plan, setPlan] = useState<Plan | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [retry, setRetry] = useState(false);
  async function submit() {
    if (!shop.token) {
      shop.openAuth();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api<Plan>('/cart/products/' + skuId + '/lots', {
        token: shop.token,
        method: 'POST',
        idempotent: !!plan,
        body: { storeId: store.id, quantity: qty, confirmation: plan?.confirmation },
      });
      if (plan) {
        shop.setStore(store);
        router.push('/gio-hang');
      } else setPlan(result);
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.status > 0 && e.status < 500) {
        setPlan(null);
        setRetry(false);
      } else if (plan) setRetry(true);
    } finally {
      setBusy(false);
    }
  }
  if (shop.user && !isCustomerUser(shop.user)) return null;
  return (
    <form
      className="panel form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>Mua theo hạn dùng gần nhất</h3>
      <label>
        Số lượng muốn mua
        <input
          type="number"
          min={1}
          max={1000}
          required
          value={qty || ''}
          disabled={busy || retry}
          onChange={(e) => {
            setQty(Number(e.target.value));
            setPlan(null);
          }}
        />
      </label>
      {plan && (
        <>
          <div>
            {plan.items.map((i) => (
              <p key={i.skuId}>
                {i.name} · {i.quantity} × {money(i.price)}
                {i.expiresOn && ' · HSD ' + i.expiresOn.split('-').reverse().join('/')}
              </p>
            ))}
          </div>
          <strong>Tổng {money(plan.total)}</strong>
        </>
      )}
      <ErrorBox error={error} />
      <button className="button" disabled={busy}>
        {plan ? 'Thêm các lô đã chọn vào giỏ' : 'Xem lô và giá'}
      </button>
    </form>
  );
}
