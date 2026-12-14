'use client';
import { useState } from 'react';
import { api, query } from '@/lib/api';
import { money } from '@/lib/format';
import { useResource } from '@/hooks/use-resource';
import { useShop } from '@/store/shop';
import { ErrorBox, Loading } from '@/components/ui';
import type { Order, OrderItem, Product, Page } from '@/types';

export function SubstitutionHistory({
  order,
  staff = false,
  refresh,
}: {
  order: Order;
  staff?: boolean;
  refresh: () => void;
}) {
  const { token } = useShop();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function decide(id: string, decision: 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN') {
    setBusy(true);
    setError(null);
    try {
      const path = staff
        ? `/stores/${order.storeId}/orders/${order.id}/substitutions/${id}/withdraw`
        : `/orders/${order.id}/substitutions/${id}`;
      await api(path, { token, method: 'PUT', body: staff ? undefined : { decision } });
      refresh();
    } catch (e) {
      setError(e);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  if (!order.substitutions?.length) return null;
  return (
    <section className="panel form-stack">
      <h2>Đề xuất thay món</h2>
      <ErrorBox error={error} />
      {order.substitutions.map((p) => (
        <div className="form-stack" key={p.id}>
          <p>
            {p.oldQuantity} × {p.oldName} ({money(p.oldAmount)}) →{' '}
            <strong>
              {p.quantity} × {p.name}
            </strong>{' '}
            ({money(p.quantity * p.unitPrice)})
          </p>
          <span>
            Tổng đơn {money(p.previousTotal)} → <strong>{money(p.proposedTotal)}</strong>
            {p.proposedTotal !== p.previousTotal && (
              <>
                {' '}
                · {p.proposedTotal > p.previousTotal ? 'Tăng' : 'Giảm'}{' '}
                {money(Math.abs(p.proposedTotal - p.previousTotal))}
              </>
            )}
          </span>
          {p.status === 'PENDING' && order.status === 'PICKING' ? (
            <>
              <small>Chênh lệch tăng sẽ thu tại quầy. Nếu đã trả dư, cửa hàng sẽ hoàn tiền.</small>
              <div className="row">
                {staff ? (
                  <button
                    className="button secondary small"
                    disabled={busy}
                    onClick={() => void decide(p.id, 'WITHDRAWN')}
                  >
                    Rút đề xuất
                  </button>
                ) : (
                  <>
                    <button
                      className="button small"
                      disabled={busy}
                      onClick={() => void decide(p.id, 'ACCEPTED')}
                    >
                      Đồng ý thay món
                    </button>
                    <button
                      className="button secondary small"
                      disabled={busy}
                      onClick={() => void decide(p.id, 'DECLINED')}
                    >
                      Giữ món cũ
                    </button>
                  </>
                )}
              </div>
            </>
          ) : (
            <small>
              {
                {
                  ACCEPTED: 'Khách đã đồng ý',
                  DECLINED: 'Khách giữ món cũ',
                  WITHDRAWN: 'Đã rút đề xuất',
                  PENDING: 'Đã kết thúc',
                }[p.status]
              }
            </small>
          )}
        </div>
      ))}
    </section>
  );
}

export function ProposeReplacement({
  item,
  order,
  refresh,
  initiallyOpen = false,
}: {
  item: OrderItem;
  order: Order;
  refresh: () => void;
  initiallyOpen?: boolean;
}) {
  const { token } = useShop();
  const [open, setOpen] = useState(initiallyOpen),
    [search, setSearch] = useState(''),
    [cursor, setCursor] = useState(''),
    [choice, setChoice] = useState<Product | null>(null),
    [quantity, setQuantity] = useState(1),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const products = useResource<Page<Product>>(
    open
      ? `/stores/${order.storeId}/products?${query({ limit: 10, q: search.trim(), cursor, inStock: true })}`
      : null,
  );
  async function send() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${order.storeId}/orders/${order.id}/substitutions`, {
        method: 'POST',
        token,
        idempotent: true,
        body: { itemId: item.id, skuId: choice.id, quantity, expectedVersion: order.version },
      });
      setOpen(false);
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <button className="text-button" type="button" onClick={() => setOpen(true)}>
        Đề xuất món thay thế
      </button>
    );
  return (
    <form
      className="form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label>
        Tìm món thay thế
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCursor('');
            setChoice(null);
          }}
        />
      </label>
      <ErrorBox error={error ?? products.error} retry={products.refresh} />
      {products.loading && !products.data && <Loading />}
      {products.data?.items
        .filter((p) => p.id !== item.skuId)
        .map((p) => (
          <label className="row" key={p.id}>
            <input
              type="radio"
              name={item.id}
              checked={choice?.id === p.id}
              onChange={() => {
                setChoice(p);
                setQuantity(1);
              }}
            />
            {p.name} · {money(p.price)}
          </label>
        ))}
      {products.data?.nextCursor && (
        <button
          type="button"
          className="text-button"
          onClick={() => setCursor(products.data!.nextCursor!)}
        >
          Xem thêm sản phẩm
        </button>
      )}
      {choice && (
        <label>
          Số lượng {choice.name}
          <input
            type="number"
            min={1}
            max={Math.min(choice.available, 1000)}
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value))}
            required
          />
        </label>
      )}
      <div className="row">
        <button className="button small" disabled={busy || !choice}>
          Gửi đề xuất cho khách
        </button>
        <button className="button secondary small" type="button" onClick={() => setOpen(false)}>
          Đóng
        </button>
      </div>
    </form>
  );
}
