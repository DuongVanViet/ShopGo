'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, messageOf, query } from '@/lib/api';
import { dateTime, money, shortCode } from '@/lib/format';
import { useShop } from '@/store/shop';
import { nearbyOffers, type CustomerForm as Tool } from './customer-actions';

export function CustomerToolForm({ tool, close }: { tool: Tool; close: () => void }) {
  const { store, token, setVoucherCode, voucherCode, cart } = useShop();
  const [text, setText] = useState(
    tool.kind === 'reminder'
      ? tool.label
      : tool.kind === 'nearby'
        ? tool.term
        : tool.kind === 'support'
          ? tool.message
          : tool.kind === 'voucher'
            ? [...new Set([...tool.codes, voucherCode].filter(Boolean))].join(', ')
            : '',
  );
  const [days, setDays] = useState(tool.kind === 'reminder' ? tool.days : 7);
  const [area, setArea] = useState('');
  const [order, setOrder] = useState(tool.kind === 'support' ? tool.orders[0]?.id : '');
  const [list, setList] = useState(tool.kind === 'schedules' ? tool.items : []);
  const [links, setLinks] = useState<Awaited<ReturnType<typeof nearbyOffers>>>([]);
  const [winner, setWinner] = useState<{ code: string; amount: number; version: number } | null>(
    null,
  );
  const [feedback, setFeedback] = useState(''),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const ctl = new AbortController();
    active.current = ctl;
    setBusy(true);
    setFeedback('');
    try {
      await task(ctl.signal);
    } catch (e) {
      if (!ctl.signal.aborted) setFeedback(messageOf(e));
    } finally {
      if (!ctl.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  function find(useLocation: boolean) {
    void run(async (signal) => {
      setLinks([]);
      let location: { area: string } | { lat: number; lng: number } = { area: area.trim() };
      if (useLocation) {
        if (!navigator.geolocation)
          throw new Error('Trình duyệt chưa hỗ trợ vị trí. Bạn có thể nhập địa chỉ.');
        const position = await new Promise<GeolocationPosition>((yes, no) =>
          navigator.geolocation.getCurrentPosition(
            yes,
            () => no(new Error('Chưa lấy được vị trí. Bạn nhập đường hoặc quận để tìm nhé.')),
            { timeout: 8000, maximumAge: 60000 },
          ),
        );
        location = { lat: position.coords.latitude, lng: position.coords.longitude };
      }
      signal.throwIfAborted();
      const result = await nearbyOffers(text.trim(), location, token, signal);
      setLinks(result);
      setFeedback(
        result.length ? 'Các cửa hàng còn món bạn tìm.' : 'Chưa tìm được cửa hàng còn món phù hợp.',
      );
    });
  }
  async function best(signal: AbortSignal) {
    setWinner(null);
    if (!store || !cart?.items.length)
      throw new Error('Bạn cần có sản phẩm trong giỏ tại cửa hàng đang chọn.');
    const codes = [
      ...new Set(
        text
          .split(/[\s,;]+/)
          .filter(Boolean)
          .map((c) => c.toUpperCase()),
      ),
    ];
    if (!codes.length || codes.length > 5 || codes.some((c) => c.length > 40))
      throw new Error('Nhập từ 1 đến 5 mã, cách nhau bằng dấu phẩy.');
    const results = await Promise.all(
      codes.map(async (code) => {
        const res = await api<{ items: { eligible: boolean; discountAmount: number }[] }>(
          '/cart/vouchers?' + query({ storeId: store.id, code, cartVersion: cart.version }),
          { token, signal },
        );
        return {
          code,
          amount: res.items[0]?.eligible ? res.items[0].discountAmount : 0,
          version: cart.version,
        };
      }),
    );
    const candidate = results.sort((a, b) => b.amount - a.amount)[0];
    if (candidate.amount > 0) {
      setWinner(candidate);
      setFeedback(candidate.code + ' tiết kiệm ' + money(candidate.amount) + ' trên giỏ hiện tại.');
    } else setFeedback('Các mã đã nhập chưa áp dụng được cho giỏ này.');
  }
  function submit() {
    void run(async (signal) => {
      if (tool.kind === 'support') {
        const response = await api<{ id: string }>('/support/cases', {
          method: 'POST',
          token,
          signal,
          idempotent: true,
          body: { orderId: order, category: tool.category, message: text.trim() },
        });
        setFeedback('Đã gửi yêu cầu ' + response.id.slice(0, 8) + ' tới cửa hàng.');
        setDone(true);
      } else if (tool.kind === 'reminder') {
        const r = await api<{ nextAt: string }>('/assistant/reminders', {
          method: 'PUT',
          token,
          signal,
          body: { label: text.trim(), days },
        });
        setFeedback('Đã lưu lịch. Lần nhắc tiếp theo vào ' + dateTime(r.nextAt) + '.');
        setDone(true);
      } else if (tool.kind === 'voucher') await best(signal);
    });
  }
  return (
    <div className="mam-action">
      {tool.kind === 'schedules' &&
        list.map((r) => (
          <div key={r.id}>
            <strong>{r.label}</strong> · mỗi {r.days} ngày · {dateTime(r.nextAt)}{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async (signal) => {
                  await api('/assistant/reminders/' + r.id, { token, signal, method: 'DELETE' });
                  setList((old) => old.filter((i) => i.id !== r.id));
                  setFeedback('Đã hủy lịch nhắc ' + r.label + '.');
                })
              }
            >
              Hủy lịch
            </button>
          </div>
        ))}
      {tool.kind !== 'schedules' && !done && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (tool.kind === 'nearby') find(false);
            else submit();
          }}
        >
          <fieldset disabled={busy}>
            {tool.kind === 'support' && (
              <label>
                Đơn cần hỗ trợ
                <select required value={order} onChange={(e) => setOrder(e.target.value)}>
                  {tool.orders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {shortCode(o.code)} · {o.storeName}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              {tool.kind === 'support'
                ? 'Nội dung gửi cửa hàng'
                : tool.kind === 'voucher'
                  ? 'Các mã của bạn'
                  : 'Tên món'}
              {tool.kind === 'support' ? (
                <textarea
                  required
                  minLength={3}
                  maxLength={3000}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              ) : (
                <input
                  required
                  maxLength={tool.kind === 'voucher' ? 220 : 100}
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    setWinner(null);
                    setLinks([]);
                  }}
                />
              )}
            </label>
            {tool.kind === 'nearby' && (
              <>
                <button type="button" disabled={!text.trim()} onClick={() => find(true)}>
                  Dùng vị trí của tôi
                </button>
                <label>
                  Đường hoặc quận
                  <input
                    required
                    value={area}
                    maxLength={120}
                    onChange={(e) => {
                      setArea(e.target.value);
                      setLinks([]);
                    }}
                  />
                </label>
              </>
            )}
            {tool.kind === 'reminder' && (
              <label>
                Nhắc lại sau (ngày)
                <input
                  required
                  type="number"
                  min={1}
                  max={365}
                  value={days || ''}
                  onChange={(e) => setDays(Number(e.target.value))}
                />
              </label>
            )}
            <button type="submit">
              {tool.kind === 'support'
                ? 'Xác nhận gửi yêu cầu'
                : tool.kind === 'voucher'
                  ? 'So sánh mã'
                  : tool.kind === 'nearby'
                    ? 'Tìm theo địa chỉ'
                    : 'Lưu lịch nhắc'}
            </button>
          </fieldset>
        </form>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {winner && !done && (
        <button
          type="button"
          disabled={busy || cart?.version !== winner.version}
          onClick={() =>
            void run(async (signal) => {
              if (!store || cart?.version !== winner.version) return;
              const check = await api<{ items: { eligible: boolean; discountAmount: number }[] }>(
                '/cart/vouchers?' +
                  query({ storeId: store.id, code: winner.code, cartVersion: winner.version }),
                { token, signal },
              );
              if (!check.items[0]?.eligible || check.items[0].discountAmount !== winner.amount) {
                setWinner(null);
                throw new Error('Ưu đãi đã thay đổi. Bạn so sánh lại các mã nhé.');
              }
              setVoucherCode(winner.code);
              setDone(true);
              setFeedback('Đã áp mã ' + winner.code + ' vào giỏ của bạn.');
            })
          }
        >
          Áp dụng {winner.code}
        </button>
      )}
      {links.map((link) => (
        <Link className="mam-result" key={link.href} href={link.href} onClick={close}>
          <span>
            <strong>{link.title}</strong>
            <small>{link.detail}</small>
          </span>
        </Link>
      ))}
    </div>
  );
}
