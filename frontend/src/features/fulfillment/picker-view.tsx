'use client';
import { ProposeReplacement, SubstitutionHistory } from './substitutions';
import { BagEditor, BagSummary, firstBag } from './bag-locations';
import { StockIssue } from './stock-issue';
import { Fragment } from 'react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardList,
  MessageCircle,
  RefreshCw,
  ScanLine,
} from 'lucide-react';
import { useShop } from '@/store/shop';
import { useResource } from '@/hooks/use-resource';
import { api } from '@/lib/api';
import { canAccessStoreRole } from '@/lib/access';
import { dateTime, money, shortCode } from '@/lib/format';
import { AccessGate, Badge, Empty, ErrorBox, Loading, PageTitle } from '@/components/ui';
import type { Order, OrderItem, Page } from '@/types';

export function PickerView() {
  const shop = useShop(),
    [filter, setFilter] = useState('ALL'),
    [cursor, setCursor] = useState(''),
    [bags, setBags] = useState(() => [firstBag()]),
    [replacementAfterReport, setReplacementAfterReport] = useState<string | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setSelected(null);
    setCursor('');
    setError(null);
  }, [shop.user?.id, shop.store?.id]);
  const permitted = canAccessStoreRole(shop.user, shop.store?.id, ['PICKER']);
  useEffect(() => {
    setBags([firstBag()]);
    setReplacementAfterReport(null);
  }, [selected]);
  const list = useResource<
    Page<
      Order & {
        bucket: string;
        startsAt: string;
        pickerName: string | null;
        pickerId: string | null;
        itemCount: number;
      }
    >
  >(
    permitted && shop.store
      ? `/stores/${shop.store.id}/work/queue?group=${filter}&cursor=${cursor}`.replace(
          /&cursor=$/,
          '',
        )
      : null,
    8000,
  );
  const detail = useResource<Order>(permitted && selected ? `/orders/${selected}` : null, 5000);
  async function claim(order: Order) {
    if (!shop.store) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${shop.store.id}/orders/${order.id}/claim`, {
        method: 'POST',
        token: shop.token,
        idempotent: true,
        body: { expectedVersion: order.version },
      });
      setSelected(order.id);
      setCursor('');
      setFilter('PICKING');
      detail.refresh();
      list.refresh();
      shop.notice('Đã nhận đơn soạn hàng.');
    } catch (e) {
      setError(e);
      list.refresh();
    } finally {
      setBusy(false);
    }
  }
  async function ready() {
    if (!detail.data || !shop.store) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${shop.store.id}/orders/${detail.data.id}/ready`, {
        method: 'POST',
        token: shop.token,
        idempotent: true,
        body: { expectedVersion: detail.data.version, bags },
      });
      detail.refresh();
      list.refresh();
      shop.notice('Đơn đã sẵn sàng. Khách có thể lấy mã QR.');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccessGate roles={['PICKER']}>
      <div className="container">
        <PageTitle
          eyebrow="VẬN HÀNH CỬA HÀNG"
          title="Soạn từng túi, trọn từng món."
          subtitle="Nhận đơn, kiểm tra mã hàng và xác nhận khi đã soạn đủ."
          action={
            <div className="row chat-page-actions">
              <Link href="/tin-nhan" className="button secondary small">
                <MessageCircle size={16} /> Tin nhắn
              </Link>
              <button
                className="button secondary small"
                onClick={() => {
                  list.refresh();
                  detail.refresh();
                }}
              >
                <RefreshCw size={15} />
                Cập nhật
              </button>
            </div>
          }
        />
        <div className="filters" role="group" aria-label="Lọc việc soạn hàng">
          {[
            ['ALL', 'Tất cả việc đang mở'],
            ['SOON', 'Sắp đến giờ nhận'],
            ['PICKING', 'Đang soạn'],
            ['LATER', 'Còn thời gian'],
            ['READY', 'Đã sẵn sàng'],
          ].map(([value, label]) => (
            <button
              key={value}
              className={`filter-button ${filter === value ? 'active' : ''}`}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                setCursor('');
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <ErrorBox error={error} />
        <div className="ops-grid">
          <aside className="ops-list">
            <ErrorBox error={list.error} retry={list.refresh} />
            {list.loading && !list.data ? (
              <Loading />
            ) : !list.data?.items.length ? (
              <div className="panel">
                <Empty title="Chưa có đơn trong mục này" />
              </div>
            ) : (
              ['SOON', 'PICKING', 'LATER', 'READY'].map((bucket) => {
                const items = list.data!.items.filter((o) => o.bucket === bucket);
                if (!items.length) return null;
                return (
                  <section className="stack" key={bucket}>
                    <h2>
                      {
                        {
                          SOON: 'Sắp đến giờ nhận · trong 60 phút',
                          PICKING: 'Đang soạn',
                          LATER: 'Còn thời gian',
                          READY: 'Đã sẵn sàng',
                        }[bucket]
                      }
                    </h2>
                    {items.map((order) => (
                      <div
                        className={`ops-card ${selected === order.id ? 'selected' : ''}`}
                        key={order.id}
                      >
                        <div className="row between">
                          <h3>{shortCode(order.code)}</h3>
                          <Badge status={order.status} />
                        </div>
                        <p>
                          Hẹn {dateTime(order.startsAt)} · {order.itemCount} món ·{' '}
                          {money(order.total)}
                        </p>
                        <small>{order.pickerName ?? 'Chưa có người nhận soạn'}</small>
                        {order.status === 'CONFIRMED' ? (
                          <button
                            className="button small wide"
                            disabled={busy}
                            onClick={() => void claim(order)}
                          >
                            <ClipboardList size={15} />
                            Nhận soạn đơn này
                          </button>
                        ) : (
                          <button
                            className="button secondary small wide"
                            onClick={() => setSelected(order.id)}
                          >
                            Xem danh sách hàng
                          </button>
                        )}
                      </div>
                    ))}
                  </section>
                );
              })
            )}
            <div className="row">
              {cursor && (
                <button className="text-button" onClick={() => setCursor('')}>
                  Trang đầu
                </button>
              )}
              {list.data?.nextCursor && (
                <button className="text-button" onClick={() => setCursor(list.data!.nextCursor!)}>
                  Trang tiếp
                </button>
              )}
            </div>
          </aside>
          <section className="panel">
            <ErrorBox error={detail.error} retry={detail.refresh} />
            {!selected ? (
              <Empty title="Chọn một đơn để bắt đầu">
                <p>Mỗi đơn chỉ có một nhân viên đang nhận soạn.</p>
              </Empty>
            ) : !detail.data ? (
              <Loading />
            ) : (
              <>
                <div className="panel-heading">
                  <div>
                    <h2>Đơn {shortCode(detail.data.code)}</h2>
                    {detail.data.voucherCode && (
                      <p>
                        Mã {detail.data.voucherCode} · Giảm {money(detail.data.discount)}
                      </p>
                    )}
                    <small>{detail.data.slot ? dateTime(detail.data.slot.startsAt) : ''}</small>
                  </div>
                  <Badge status={detail.data.status} />
                </div>
                <SubstitutionHistory staff order={detail.data} refresh={detail.refresh} />
                {detail.data.items?.map((item, index, items) => (
                  <Fragment key={item.id}>
                    {(index === 0 || item.zone !== items[index - 1].zone) && (
                      <h3>{item.zone ?? 'Chưa gán khu vực'}</h3>
                    )}
                    <PickItem
                      key={`${item.id}:${detail.data!.version}`}
                      item={item}
                      order={detail.data!}
                      openReplacement={replacementAfterReport === item.id}
                      requestReplacement={() => setReplacementAfterReport(item.id)}
                      disabled={
                        busy ||
                        detail.data!.pickerId !== shop.user?.id ||
                        detail.data!.status !== 'PICKING' ||
                        detail.data!.substitutions?.some(
                          (p) => p.itemId === item.id && p.status === 'PENDING',
                        ) === true
                      }
                      refresh={() => {
                        detail.refresh();
                        list.refresh();
                      }}
                    />
                  </Fragment>
                ))}
                {detail.data.status === 'PICKING' && detail.data.pickerId === shop.user?.id && (
                  <BagEditor bags={bags} change={setBags} />
                )}
                {detail.data.status === 'READY' && <BagSummary bags={detail.data.bags} />}
                {detail.data.status === 'PICKING' && detail.data.pickerId === shop.user?.id && (
                  <button
                    className="button wide"
                    style={{ marginTop: 24 }}
                    disabled={
                      busy ||
                      bags.some(
                        (b) =>
                          !b.location.trim() ||
                          !Number.isInteger(b.quantity) ||
                          b.quantity < 1 ||
                          b.quantity > 999,
                      ) ||
                      detail.data.substitutions?.some((p) => p.status === 'PENDING') ||
                      detail.data.items?.some((i) => i.pickedQuantity !== i.quantity)
                    }
                    onClick={() => void ready()}
                  >
                    <CheckCircle2 size={18} />
                    Đã kiểm tra, sẵn sàng nhận
                  </button>
                )}
                {detail.data.status === 'READY' && (
                  <div className="info-note" style={{ marginTop: 20 }}>
                    Đơn đã sẵn sàng. Chuyển sang tài khoản khách để lấy QR, sau đó tài khoản Quầy
                    nhận để bàn giao.
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </AccessGate>
  );
}
function PickItem({
  item,
  order,
  disabled,
  openReplacement,
  requestReplacement,
  refresh,
}: {
  item: OrderItem;
  order: Order;
  disabled: boolean;
  openReplacement: boolean;
  requestReplacement: () => void;
  refresh: () => void;
}) {
  const shop = useShop(),
    [barcode, setBarcode] = useState(''),
    [lotCode, setLotCode] = useState(''),
    [quantity, setQuantity] = useState(item.quantity),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function submit() {
    if (!shop.store) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${shop.store.id}/orders/${order.id}/picking-items/${item.id}`, {
        method: 'PUT',
        token: shop.token,
        idempotent: true,
        body: {
          barcode,
          lotCode: lotCode || undefined,
          pickedQuantity: quantity,
          expectedVersion: order.version,
        },
      });
      refresh();
    } catch (e) {
      setError(e);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`pick-item ${item.pickedQuantity === item.quantity ? 'done' : ''}`}>
      <div>
        <h3>{item.name}</h3>
        {item.zone && (
          <strong>{[item.zone, item.aisle, item.bin].filter(Boolean).join(' → ')}</strong>
        )}
        {item.expiresOn && (
          <small>
            {item.lotCode && `Lô ${item.lotCode} · `}Hạn dùng{' '}
            {item.expiresOn.split('-').reverse().join('/')}
          </small>
        )}
        <small>
          {item.skuCode} · Cần {item.quantity} đơn vị
        </small>
        <small>Mã đối chiếu: {item.parentBarcode ?? item.barcode ?? item.skuCode}</small>
        {order.status === 'PICKING' && (
          <StockIssue
            order={order}
            item={item}
            refresh={refresh}
            onPropose={
              item.allowSubstitution &&
              !disabled &&
              !item.pickedQuantity &&
              !order.substitutions?.some((p) => p.status === 'PENDING')
                ? requestReplacement
                : undefined
            }
          />
        )}
        <small>
          {item.allowSubstitution ? 'Khách cho phép đề xuất món thay thế' : 'Giữ đúng sản phẩm'}
        </small>
        {item.allowSubstitution &&
          !disabled &&
          !item.pickedQuantity &&
          !order.substitutions?.some((p) => p.status === 'PENDING') && (
            <ProposeReplacement
              key={String(openReplacement)}
              initiallyOpen={openReplacement}
              order={order}
              item={item}
              refresh={refresh}
            />
          )}
        <div style={{ marginTop: 10 }}>
          {item.pickedQuantity === item.quantity ? (
            <span className="badge">
              <Check size={13} />
              Đã đủ {item.pickedQuantity}/{item.quantity}
            </span>
          ) : (
            <span className="muted">
              Đã soạn {item.pickedQuantity}/{item.quantity}
            </span>
          )}
        </div>
      </div>
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          Quét hoặc nhập mã hàng
          <input
            aria-label={`Mã hàng ${item.name}`}
            placeholder="Nhập mã trên sản phẩm"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            disabled={disabled || busy}
            required
          />
        </label>
        {item.lotCode && (
          <label>
            Mã lô trên bao bì
            <input
              value={lotCode}
              maxLength={40}
              onChange={(e) => setLotCode(e.target.value)}
              required={barcode !== item.skuCode}
              disabled={disabled || busy}
            />
          </label>
        )}
        <div className="row">
          <label style={{ width: 85 }}>
            Số lượng
            <input
              type="number"
              min={0}
              max={item.quantity}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              disabled={disabled || busy}
            />
          </label>
          <button
            className="button small"
            style={{ alignSelf: 'end', flex: 1 }}
            disabled={disabled || busy}
          >
            <ScanLine size={15} />
            Xác nhận món
          </button>
        </div>
        <ErrorBox error={error} />
      </form>
    </div>
  );
}
