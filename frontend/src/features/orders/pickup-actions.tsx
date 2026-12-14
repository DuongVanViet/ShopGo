'use client';
import { Fragment, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useShop } from '@/store/shop';
import { useResource } from '@/hooks/use-resource';
import { api, ApiError } from '@/lib/api';
import { dateTime, money, shortCode } from '@/lib/format';
import { ErrorBox, Modal, Loading } from '@/components/ui';
import type { Order } from '@/types';
import { BagSummary } from '@/features/fulfillment/bag-locations';

export function ArrivalButton({ order, refresh }: { order: Order; refresh: () => void }) {
  const { token } = useShop();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function arrive() {
    setBusy(true);
    setError(null);
    try {
      await api(`/orders/${order.id}/arrival`, { token, method: 'PUT' });
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      {order.arrivedAt ? (
        <p className="info-note">Quầy đã nhận thông báo bạn đến lúc {dateTime(order.arrivedAt)}.</p>
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => void arrive()}>
          Tôi đã đến
        </button>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

export function ArrivalQueue({ storeId }: { storeId: string }) {
  const queue = useResource<
    { id: string; code: string; waitMinutes: number; arrivedAt: string; bags?: Order['bags'] }[]
  >(`/stores/${storeId}/pickup/arrivals`, 5000);
  return (
    <section className="panel form-stack">
      <h2>Khách đang chờ</h2>
      <ErrorBox error={queue.error} retry={queue.refresh} />
      {queue.loading && !queue.data && <Loading />}
      {queue.data?.length === 0 && <p className="muted">Chưa có khách báo đã đến.</p>}
      {queue.data?.map((row) => (
        <div className="row between" key={row.id}>
          <strong title={row.code}>{shortCode(row.code)}</strong>
          <BagSummary bags={row.bags} />
          <span>{row.waitMinutes ? `Đã chờ ${row.waitMinutes} phút` : 'Vừa đến'}</span>
        </div>
      ))}
    </section>
  );
}

interface Preview {
  cartId: string;
  cartVersion: number;
  items: {
    skuId: string;
    familyId: string;
    familyName: string;
    expiresOn: string | null;
    missingQuantity: number;
    name: string;
    oldQuantity: number;
    oldAmount: number;
    price: number | null;
    canAdd: number;
    inCart: number;
    unavailableReason: 'DISCONTINUED' | 'EXPIRED' | 'OUT_OF_STOCK' | 'IN_CART' | null;
  }[];
}
export function ReorderButton({ order }: { order: Order }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => {
      if (window.location.hash === '#mua-lai') setOpen(true);
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, [order.id]);
  return (
    <>
      <button type="button" className="button secondary" onClick={() => setOpen(true)}>
        Mua lại tại cửa hàng này
      </button>
      <Modal
        title="Mua lại tại cửa hàng này"
        open={open}
        onClose={() => {
          setOpen(false);
          if (window.location.hash === '#mua-lai')
            window.history.replaceState(
              window.history.state,
              '',
              window.location.pathname + window.location.search,
            );
        }}
      >
        {open && <ReorderForm order={order} />}
      </Modal>
    </>
  );
}
function ReorderForm({ order }: { order: Order }) {
  const shop = useShop(),
    router = useRouter(),
    path = `/orders/${order.id}/reorder`;
  const preview = useResource<Preview>(path);
  const [excluded, setExcluded] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [retrying, setRetrying] = useState(false),
    [error, setError] = useState<unknown>(null);
  const selected =
    preview.data?.items.filter(
      (i) => i.price !== null && i.canAdd > 0 && !excluded.includes(i.skuId),
    ) ?? [];
  async function add() {
    if (!preview.data || !selected.length) return;
    setBusy(true);
    setError(null);
    try {
      if (!order.store && !(await shop.openStore(order.storeId))) return;
      await api(path, {
        method: 'POST',
        token: shop.token,
        idempotent: true,
        body: {
          cartId: preview.data.cartId,
          cartVersion: preview.data.cartVersion,
          items: selected.map((i) => ({
            skuId: i.skuId,
            quantity: Math.min(i.canAdd, i.oldQuantity),
            price: i.price,
          })),
        },
      });
      if (order.store) shop.setStore(order.store);
      shop.notice('Đã thêm các món đã chọn vào giỏ.');
      router.push('/gio-hang');
    } catch (e) {
      setError(e);
      setRetrying(e instanceof ApiError && (e.status === 0 || e.status >= 500));
      if (e instanceof ApiError && e.status === 409) preview.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="form-stack">
      <p>{order.store?.name} · Giá hiện tại của cửa hàng</p>
      <ErrorBox error={error ?? preview.error} retry={error ? undefined : preview.refresh} />
      {preview.loading && !preview.data && <Loading />}
      {preview.data?.items.map((i, index, items) => (
        <Fragment key={i.skuId}>
          {(index === 0 || i.familyId !== items[index - 1].familyId) && (
            <div>
              <strong>{i.familyName}</strong>
              <p>
                Lần trước {i.oldQuantity} món · {money(i.oldAmount)}
              </p>
              {i.missingQuantity > 0 && i.missingQuantity < i.oldQuantity && (
                <small>
                  Chỉ thêm được {i.oldQuantity - i.missingQuantity} trong {i.oldQuantity} món.
                </small>
              )}
            </div>
          )}
          <label className="row" key={i.skuId}>
            <input
              type="checkbox"
              checked={selected.some((line) => line.skuId === i.skuId)}
              disabled={!i.canAdd || busy || retrying}
              onChange={(e) =>
                setExcluded(
                  e.target.checked
                    ? excluded.filter((id) => id !== i.skuId)
                    : [...excluded, i.skuId],
                )
              }
            />
            <span>
              <strong>{i.name}</strong>
              <br />
              {i.expiresOn && (
                <small>Hạn dùng {i.expiresOn.split('-').reverse().join('/')} · </small>
              )}
              {i.price === null || !i.canAdd ? (
                i.unavailableReason ? (
                  {
                    DISCONTINUED: 'Đã ngừng bán',
                    EXPIRED: 'Đã hết hạn sử dụng',
                    OUT_OF_STOCK: 'Tạm hết hàng',
                    IN_CART: 'Đã thêm hết số lượng có thể mua',
                  }[i.unavailableReason]
                ) : (
                  'Chưa thể thêm vào giỏ'
                )
              ) : (
                <>
                  Thêm {Math.min(i.canAdd, i.oldQuantity)} × {money(i.price)}
                  {i.price * i.oldQuantity !== i.oldAmount ? ' · Giá đã đổi' : ''}
                </>
              )}
              {i.inCart > 0 && <small> · Đã có {i.inCart} trong giỏ</small>}
            </span>
          </label>
        </Fragment>
      ))}
      <button
        className="button"
        disabled={busy || preview.loading || !selected.length}
        onClick={() => void add()}
      >
        {retrying ? 'Thử lại cùng lựa chọn' : 'Thêm món đã chọn vào giỏ'}
      </button>
    </div>
  );
}
