'use client';
import { useState } from 'react';
import { useShop } from '@/store/shop';
import { api, ApiError } from '@/lib/api';
import { useResource } from '@/hooks/use-resource';
import { dateTime, money, shortCode, statuses } from '@/lib/format';
import { ErrorBox, Loading } from '@/components/ui';
import { BagSummary } from './bag-locations';
import type { BagLocation, OrderStatus } from '@/types';
type Summary = {
  orders: {
    id: string;
    code: string;
    status: OrderStatus;
    startsAt: string;
    pickerName: string | null;
    waitingReply: boolean;
    bags: BagLocation[];
    arrivedAt?: string;
  }[];
  cash: { shiftReference: string; collections: number; amount: number }[];
};
type Shift = Summary & {
  openedAt: string;
  latest: null | { id: string; closedAt: string; closedBy: string; note: string; summary: Summary };
};
function SummaryRows({ orders, cash }: Summary) {
  return (
    <div className="stack">
      <strong>
        {orders.length} đơn đang mở · {orders.filter((o) => o.waitingReply).length} đề xuất chờ
        khách
      </strong>
      {orders.map((o) => (
        <div className="summary-line" key={o.id}>
          <div>
            <strong>{shortCode(o.code)}</strong>
            <p>
              {statuses[o.status]} · Hẹn {dateTime(o.startsAt)} · {o.pickerName ?? 'Chưa phân công'}
            </p>
            {o.waitingReply && <small>Chờ khách duyệt thay món</small>}
            {o.arrivedAt && <small> · Khách đã đến</small>}
          </div>
          <BagSummary bags={o.bags} />
        </div>
      ))}
      <strong>Tiền mặt đã thu · {money(cash.reduce((sum, c) => sum + c.amount, 0))}</strong>
      {cash.map((c) => (
        <div className="summary-line" key={c.shiftReference}>
          <span>
            {c.shiftReference} · {c.collections} lượt thu
          </span>
          <b>{money(c.amount)}</b>
        </div>
      ))}
    </div>
  );
}
export function ShiftHandover({
  storeId,
  initiallyOpen = false,
}: {
  storeId: string;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [retryBody, setRetryBody] = useState<{ previousId: string | null; note: string } | null>(null),
    [error, setError] = useState<unknown>(null);
  const shop = useShop(),
    path = '/stores/' + storeId + '/work/shift',
    shift = useResource<Shift>(open ? path : null, 15000);
  async function close() {
    if (!shift.data) return;
    setBusy(true);
    setError(null);
    const body = retryBody ?? { previousId: shift.data.latest?.id ?? null, note };
    try {
      await api(path, {
        method: 'POST',
        token: shop.token,
        idempotent: true,
        body,
      });
      setNote('');
      setRetryBody(null);
      shift.refresh();
      shop.notice('Đã lưu bàn giao ca.');
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.status > 0 && e.status < 500) {
        setRetryBody(null);
        shift.refresh();
      } else setRetryBody(body);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel form-stack">
      {initiallyOpen ? (
        <h2>Bàn giao ca</h2>
      ) : (
        <button className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          Bàn giao ca
        </button>
      )}
      {open && (
        <>
          <ErrorBox error={error ?? shift.error} retry={shift.refresh} />
          {shift.loading && !shift.data && <Loading />}
          {shift.data && (
            <>
              {shift.data.latest && (
                <details>
                  <summary>
                    Ca trước · {dateTime(shift.data.latest.closedAt)} · {shift.data.latest.closedBy}
                  </summary>
                  <p>{shift.data.latest.note || 'Ca trước chưa ghi chú.'}</p>
                  <SummaryRows {...shift.data.latest.summary} />
                </details>
              )}
              <h2>Ca hiện tại</h2>
              <small>Từ {dateTime(shift.data.openedAt)}</small>
              <SummaryRows {...shift.data} />
              <label>
                Lưu ý cho ca sau
                <textarea
                  disabled={!!retryBody || busy}
                  maxLength={1000}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <button
                className="button"
                disabled={busy || shift.loading}
                onClick={() => void close()}
              >
                {retryBody ? 'Kiểm tra lại lần chốt ca' : 'Chốt và bàn giao ca'}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
