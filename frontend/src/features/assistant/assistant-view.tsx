'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, ClipboardList, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { useShop } from '@/store/shop';
import { useResource } from '@/hooks/use-resource';
import { api, query } from '@/lib/api';
import { money } from '@/lib/format';
import type { Page, Product, Proposal } from '@/types';
import { AccessGate, Empty, ErrorBox, PageTitle } from '@/components/ui';
import { StorePicker } from '@/components/store-picker';
import { isCustomerUser } from '@/lib/access';
import { confirmAssistantCart } from './assistant-client';
import { getMascotReply, type MascotReply } from './mascot-replies';
import { CustomerToolForm } from './customer-form';
import { ShoppingInput } from './shopping-input';

export function AssistantView() {
  const { store, user } = useShop();
  if (user && !isCustomerUser(user))
    return (
      <div className="container narrow">
        <Empty title="Mầm dành cho khách mua hàng">
          <Link href="/">Về trang chủ</Link>
        </Empty>
      </div>
    );
  if (!store || !user)
    return (
      <AccessGate>
        <div className="container narrow">
          <Empty title="Chọn cửa hàng để lập giỏ cùng Mầm">
            <StorePicker />
          </Empty>
        </div>
      </AccessGate>
    );
  return <AssistantForm key={JSON.stringify([user?.id, store?.id])} />;
}

function AssistantForm() {
  const shop = useShop();
  const [term, setTerm] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const products = useResource<Page<Product>>(
    shop.store
      ? `/stores/${shop.store.id}/products?${query({ q: term.trim(), inStock: true, limit: 20, cursor: cursors.at(-1) })}`
      : null,
  );
  const [items, setItems] = useState<{ skuId: string; name: string; quantity: number }[]>([]),
    [sku, setSku] = useState(''),
    [quantity, setQuantity] = useState(1),
    [budget, setBudget] = useState(300000),
    [proposal, setProposal] = useState<Proposal | null>(null),
    [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false),
    [question, setQuestion] = useState(''),
    [reply, setReply] = useState<MascotReply | null>(null);
  const conversation = useRef<string | null>(null),
    pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function propose() {
    if (!shop.store) return;
    setBusy(true);
    setError(null);
    setProposal(null);
    try {
      setProposal(
        await api<Proposal>('/assistant/proposals', {
          method: 'POST',
          token: shop.token,
          body: {
            storeId: shop.store.id,
            items: items.map(({ skuId, quantity }) => ({ skuId, quantity })),
            budget,
          },
        }),
      );
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!proposal || !shop.store) return;
    setBusy(true);
    setError(null);
    try {
      await confirmAssistantCart(proposal, shop.store.id, shop.token);
      setProposal(null);
      setItems([]);
      await shop.refreshCart();
      shop.notice('Đã thêm các món bạn xác nhận vào giỏ.');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function chat() {
    if (!shop.store) return;
    setBusy(true);
    setError(null);
    setProposal(null);
    setReply(null);
    try {
      const ctl = new AbortController();
      pending.current = ctl;
      const result = await getMascotReply(
        question,
        'chat',
        shop.store,
        shop.token,
        conversation,
        ctl.signal,
        budget,
      );
      ctl.signal.throwIfAborted();
      setReply(result);
      setProposal(result.proposal ?? null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccessGate>
      <div className="container">
        <PageTitle
          eyebrow="CHỌN CÓ CHỦ ĐÍCH, MUA VỪA ĐỦ"
          title="Lên một giỏ hàng vừa ý."
          subtitle="Tạo danh sách để xem giá và ngân sách trước. Chỉ thêm vào giỏ khi bạn xác nhận."
        />
        <div className="checkout-grid">
          <div className="stack">
            <section className="panel form-stack">
              <h2 className="form-section-title">
                <ClipboardList size={21} />
                Danh sách dự kiến
              </h2>
              <ErrorBox error={products.error} retry={products.refresh} />
              <label>
                Ngân sách cho món thêm (VND)
                <input
                  type="number"
                  min={1}
                  max={1000000000000}
                  disabled={busy}
                  value={budget}
                  onChange={(e) => {
                    setBudget(Number(e.target.value));
                    setProposal(null);
                  }}
                />
              </label>
              <label>
                Tìm món trong cửa hàng
                <input
                  type="search"
                  maxLength={100}
                  value={term}
                  onChange={(e) => {
                    setTerm(e.target.value);
                    setCursors([]);
                    setSku('');
                  }}
                />
              </label>
              <form
                className="form-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const selected = products.data?.items.find((p) => p.id === sku);
                  if (!selected || busy) return;
                  setItems((old) => {
                    const exists = old.find((item) => item.skuId === sku);
                    return exists
                      ? old.map((item) =>
                          item.skuId === sku
                            ? { ...item, quantity: Math.min(1000, item.quantity + quantity) }
                            : item,
                        )
                      : [...old, { skuId: sku, name: selected.name, quantity }];
                  });
                  setProposal(null);
                }}
              >
                <label>
                  Sản phẩm
                  <select value={sku} onChange={(e) => setSku(e.target.value)} required>
                    <option value="">Chọn món còn hàng</option>
                    {products.data?.items.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name} · {money(product.price)}
                      </option>
                    ))}
                  </select>
                </label>
                {products.data && !products.data.items.length && (
                  <small>Chưa tìm thấy món còn hàng phù hợp.</small>
                )}
                {(cursors.length > 0 || products.data?.nextCursor) && (
                  <div className="row">
                    <button
                      className="text-button"
                      type="button"
                      disabled={!cursors.length}
                      onClick={() => {
                        setCursors((c) => c.slice(0, -1));
                        setSku('');
                      }}
                    >
                      Trang trước
                    </button>
                    <button
                      className="text-button"
                      type="button"
                      disabled={!products.data?.nextCursor}
                      onClick={() => {
                        const cursor = products.data?.nextCursor;
                        if (cursor) {
                          setCursors((c) => [...c, cursor]);
                          setSku('');
                        }
                      }}
                    >
                      Trang sau
                    </button>
                  </div>
                )}
                <div className="row">
                  <label style={{ width: 120 }}>
                    Số lượng
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={quantity}
                      onChange={(e) => setQuantity(Number(e.target.value))}
                      required
                    />
                  </label>
                  <button
                    className="button secondary"
                    style={{ alignSelf: 'end' }}
                    disabled={
                      busy || !sku || (items.length >= 20 && !items.some((i) => i.skuId === sku))
                    }
                  >
                    <Plus size={16} />
                    Thêm vào danh sách
                  </button>
                </div>
              </form>
              {items.map((item) => (
                <div className="row between" key={item.skuId}>
                  <span>
                    {item.quantity} × {item.name}
                  </span>
                  <button
                    className="icon-button"
                    aria-label="Bỏ món khỏi danh sách"
                    disabled={busy}
                    onClick={() => {
                      setItems((old) => old.filter((i) => i.skuId !== item.skuId));
                      setProposal(null);
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              <button
                className="button"
                disabled={busy || !items.length}
                onClick={() => void propose()}
              >
                Kiểm tra danh sách & ngân sách
              </button>
            </section>
            <section className="panel form-stack">
              <h2 className="form-section-title">
                <Sparkles size={21} />
                Hỏi trợ lý mua sắm
              </h2>
              <p className="muted">
                Nhắn tên món, số lượng hoặc ngân sách. Câu hỏi có thể được gửi tới dịch vụ AI. Bạn
                nên bỏ qua thông tin cá nhân.
              </p>
              <ShoppingInput token={shop.token} disabled={busy} onDraft={setQuestion} />
              <form
                className="form-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void chat();
                }}
              >
                <label>
                  Bạn đang cần gì?
                  <textarea
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    required
                    maxLength={3000}
                    placeholder="Ví dụ: Bữa tối 4 người với ngân sách 300k"
                  />
                </label>
                <button className="button secondary" disabled={busy}>
                  <Send size={16} />
                  Gửi câu hỏi
                </button>
              </form>
              {reply && (
                <div className="chat-message" role="status">
                  <p>{reply.text}</p>
                  {reply.form && <CustomerToolForm tool={reply.form} close={() => {}} />}
                  {reply.links?.map((link) => (
                    <p key={link.href}>
                      <Link href={link.href}>
                        {link.title} · {link.detail}
                      </Link>
                    </p>
                  ))}
                  {!!reply.sources?.length && (
                    <small>Nguồn: {reply.sources.map((s) => s.title).join(' · ')}</small>
                  )}
                </div>
              )}
            </section>
          </div>
          <aside className="panel summary">
            <h2>Xem lại trước khi thêm</h2>
            <ErrorBox error={error} />
            {proposal ? (
              <div className="stack">
                {proposal.items.map((item) => (
                  <div className="summary-line" key={item.skuId}>
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <strong>{money(item.quantity * item.unitPrice)}</strong>
                  </div>
                ))}
                <div className="summary-line">
                  <span>Giá trị món thêm</span>
                  <strong>{money(proposal.addedTotal)}</strong>
                </div>
                <div className="summary-line total">
                  <span>Tổng giỏ dự kiến</span>
                  <strong>{money(proposal.cartTotal)}</strong>
                </div>
                <small>
                  Giá trước voucher/phí. Đề xuất có hạn 2 phút; giá và tồn được kiểm tra lại khi xác
                  nhận.
                </small>
                <button className="button" disabled={busy} onClick={() => void apply()}>
                  <Check size={17} />
                  Xác nhận thêm vào giỏ
                </button>
              </div>
            ) : (
              <div className="info-note">
                Danh sách dự kiến chưa thay đổi giỏ. Chọn món rồi kiểm tra để nhận bản xem trước từ
                cửa hàng.
              </div>
            )}
          </aside>
        </div>
      </div>
    </AccessGate>
  );
}
