'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  ListPlus,
  MapPin,
  Package,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { StorePickerDialog } from '@/components/store-picker';
import { ApiError, messageOf } from '@/lib/api';
import { money } from '@/lib/format';
import { useShop } from '@/store/shop';
import type { Proposal } from '@/types';
import { confirmAssistantCart } from './assistant-client';
import { getMascotReply, type MascotAction, type MascotReply } from './mascot-replies';
import './mascot.css';
import { ShoppingInput } from './shopping-input';
import { CustomerToolForm } from './customer-form';

function Portrait() {
  return <img className="mam-portrait" src="/mam-assistant.webp" width={80} height={80} alt="" />;
}

function ProposalCard({
  proposal,
  enabled,
  onConfirm,
}: {
  proposal: Proposal;
  enabled: boolean;
  onConfirm: () => void;
}) {
  const expiry = Date.parse(proposal.expiresAt);
  const [expired, setExpired] = useState(() => Date.now() >= expiry);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry]);
  return (
    <div className="mam-proposal">
      <strong>Giỏ dự kiến sau khi thêm</strong>
      <ul>
        {proposal.items.map((item) => (
          <li key={item.skuId}>
            {item.quantity} × {item.name} · {money(item.quantity * item.unitPrice)}
          </li>
        ))}
      </ul>
      <span>
        Giá trị thêm <b>{money(proposal.addedTotal)}</b>
      </span>
      <span>
        Tổng giỏ trước phí và voucher <b>{money(proposal.cartTotal)}</b>
      </span>
      {expired ? (
        <small>Đề xuất đã hết hạn. Bạn có thể nhờ Mầm kiểm tra lại.</small>
      ) : (
        <button type="button" className="button small" disabled={!enabled} onClick={onConfirm}>
          Xác nhận thêm vào giỏ
        </button>
      )}
    </div>
  );
}

interface Turn {
  question: string;
  action: MascotAction;
  reply?: MascotReply;
  error?: string;
}

type StoreIntent = { kind: 'chat'; draft?: string } | { kind: 'plan' };

function MascotChat({
  open,
  close,
  pickStore,
  initialDraft,
}: {
  open: boolean;
  close: () => void;
  pickStore: (intent: StoreIntent) => void;
  initialDraft: string;
}) {
  const { store, token, refreshCart } = useShop();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState(initialDraft);
  const [mode, setMode] = useState<'chat' | 'search'>('chat');
  const [busy, setBusy] = useState(false);
  const [activeProposal, setActiveProposal] = useState('');
  const [cartFeedback, setCartFeedback] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const conversation = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (open && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, turns, busy, cartFeedback]);

  async function send(question: string, action: MascotAction, retry = false) {
    const text = question.trim();
    if (!text || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setCartFeedback('');
    if (action === 'chat') setActiveProposal('');
    setTurns((old) => [...(retry ? old.slice(0, -1) : old), { question: text, action }]);
    if (!retry && (action === 'chat' || action === 'search')) setDraft('');
    const finish = (update: Pick<Turn, 'reply' | 'error'>) => {
      if (!controller.signal.aborted)
        setTurns((old) => [...old.slice(0, -1), { question: text, action, ...update }]);
    };
    try {
      const reply = await getMascotReply(
        text,
        action,
        store,
        token,
        conversation,
        controller.signal,
      );
      if (reply.proposal && !controller.signal.aborted) setActiveProposal(reply.proposal.id);
      finish({ reply });
    } catch (error) {
      const unavailable = error instanceof ApiError && error.code === 'AI_UNAVAILABLE';
      finish({
        error: unavailable
          ? 'Mầm tạm thời chưa thể tư vấn tự do. Bạn vẫn có thể tìm sản phẩm, lập giỏ theo ngân sách hoặc xem đơn hàng bên dưới.'
          : messageOf(error),
      });
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function confirm(proposal: Proposal) {
    if (!store || pending.current || proposal.id !== activeProposal) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setCartFeedback('');
    try {
      await confirmAssistantCart(proposal, store.id, token);
      if (!controller.signal.aborted) {
        setActiveProposal('');
        setCartFeedback('Đã thêm các món bạn xác nhận vào giỏ.');
      }
      await refreshCart().catch(() => {
        if (!controller.signal.aborted)
          setCartFeedback('Đã thêm món. Bạn mở giỏ hàng để xem số lượng mới.');
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof ApiError && [409, 410, 422].includes(error.status))
          setActiveProposal('');
        setCartFeedback(messageOf(error));
      }
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  if (!open) return null;
  return (
    <>
      <button
        className="mam-store"
        type="button"
        onClick={() => pickStore({ kind: 'chat', draft: store ? undefined : draft })}
      >
        <MapPin size={15} />
        <span>{store?.name ?? 'Chọn cửa hàng khi muốn mua'}</span>
        <ChevronRight size={15} />
      </button>
      <div className="mam-scroll" ref={log}>
        {!turns.length && (
          <div className="mam-welcome">
            <div className="mam-halo">
              <Portrait />
            </div>
            <h3>Chào bạn, mình là Mầm!</h3>
            <p>Bạn có thể hỏi “Mua hàng thế nào?”, tìm món hoặc xem đơn đã đặt.</p>
            <small>Câu hỏi có thể được gửi tới dịch vụ AI. Bạn nên bỏ qua thông tin cá nhân.</small>
          </div>
        )}
        <div
          className="mam-turns"
          role="log"
          aria-label="Trò chuyện với Mầm"
          aria-live="polite"
          aria-relevant="additions text"
        >
          {turns.map((turn, index) => {
            const proposal = turn.reply?.proposal;
            return (
              <div className="mam-turn" key={index}>
                <p className="mam-question">
                  <span className="sr-only">Bạn: </span>
                  {turn.question}
                </p>
                <div className="mam-answer">
                  <span className="sr-only">Mầm: </span>
                  <p>{turn.error || turn.reply?.text || 'Mầm đang trả lời…'}</p>
                  {turn.reply?.form && <CustomerToolForm tool={turn.reply.form} close={close} />}
                  {turn.reply?.catalogReply && <small>Theo danh mục của cửa hàng</small>}
                  {turn.reply?.links?.map((link) => (
                    <Link className="mam-result" key={link.href} href={link.href} onClick={close}>
                      <span>
                        <strong>{link.title}</strong>
                        {link.detail && <small>{link.detail}</small>}
                      </span>
                      <ChevronRight size={16} />
                    </Link>
                  ))}
                  {turn.reply?.chooseStore && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => pickStore({ kind: 'chat', draft: turn.question })}
                    >
                      Chọn cửa hàng
                    </button>
                  )}
                  {!!turn.reply?.sources?.length && (
                    <small>
                      Nguồn: {turn.reply.sources.map((source) => source.title).join(' · ')}
                    </small>
                  )}
                  {proposal && proposal.id === activeProposal && (
                    <ProposalCard
                      proposal={proposal}
                      enabled={!busy}
                      onConfirm={() => void confirm(proposal)}
                    />
                  )}
                  {turn.error && index === turns.length - 1 && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => void send(turn.question, turn.action, true)}
                    >
                      Thử lại
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {cartFeedback && (
          <p className="mam-feedback" role="status">
            {cartFeedback}
          </p>
        )}
      </div>
      <div className="mam-controls">
        <ShoppingInput
          token={token}
          disabled={busy}
          onDraft={(value) => {
            setMode('chat');
            setDraft(value);
            input.current?.focus();
          }}
        />
        <div className="mam-tools" aria-label="Tiện ích của Mầm">
          <button
            type="button"
            aria-pressed={mode === 'search'}
            onClick={() => {
              setMode(mode === 'search' ? 'chat' : 'search');
              input.current?.focus();
            }}
          >
            <Search size={15} />
            Tìm sản phẩm
          </button>
          <button type="button" disabled={busy} onClick={() => void send('Gợi ý món', 'recommend')}>
            <Sparkles size={15} />
            Gợi ý món
          </button>
          {store ? (
            <Link href="/tro-ly" onClick={close}>
              <ListPlus size={16} />
              Lập giỏ
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => pickStore({ kind: 'plan' })}
              title="Chọn cửa hàng để lập giỏ"
            >
              <ListPlus size={16} />
              Lập giỏ
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void send('Xem đơn của tôi', 'orders')}
          >
            <Package size={15} />
            Đơn của tôi
          </button>
        </div>
        {mode === 'search' && (
          <div className="mam-mode">
            Tìm trên toàn ShopGo
            <button
              type="button"
              aria-label="Quay lại trò chuyện"
              onClick={() => {
                setMode('chat');
                input.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
        <form
          className="mam-compose"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft, mode);
          }}
        >
          <input
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={mode === 'search' ? 'Tên sản phẩm cần tìm' : 'Tin nhắn cho Mầm'}
            placeholder={mode === 'search' ? 'Bạn muốn tìm món gì?' : 'Nhắn cho Mầm…'}
            maxLength={mode === 'search' ? 100 : 3000}
            autoComplete="off"
          />
          <button type="submit" aria-label="Gửi cho Mầm" disabled={busy || !draft.trim()}>
            <ArrowUp size={20} />
          </button>
        </form>
      </div>
    </>
  );
}

export function MascotAssistant() {
  const { store } = useShop();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState<StoreIntent | null>(null);
  const [starter, setStarter] = useState<{ storeId: string; draft: string } | null>(null);
  useEffect(() => {
    setStarter(null);
  }, [store?.id]);
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  function close() {
    dialog.current?.close();
  }
  return (
    <>
      <button
        ref={launcher}
        type="button"
        className="mam-launcher"
        aria-haspopup="dialog"
        aria-controls="mam-dialog"
        aria-expanded={open}
        aria-label="Trò chuyện với Mầm, trợ lý ShopGo"
        title="Trò chuyện với Mầm"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Portrait />
        <span>Mầm AI</span>
      </button>
      <dialog
        ref={dialog}
        id="mam-dialog"
        className="mam-dialog"
        aria-labelledby="mam-title"
        onClose={() => {
          setOpen(false);
          launcher.current?.focus({ preventScroll: true });
        }}
      >
        <header className="mam-header">
          <span className="mam-header-icon">
            <Sparkles size={20} />
          </span>
          <div>
            <h2 id="mam-title">Mầm</h2>
            <small>Trợ lý mua sắm ShopGo</small>
          </div>
          <button type="button" onClick={close} aria-label="Thu gọn Mầm">
            <X size={19} />
          </button>
        </header>
        <MascotChat
          key={store?.id ?? 'all'}
          open={open}
          close={close}
          pickStore={setIntent}
          initialDraft={starter?.storeId === store?.id ? (starter?.draft ?? '') : ''}
        />
      </dialog>
      {intent && (
        <StorePickerDialog
          open
          onClose={() => setIntent(null)}
          onSelect={(next) => {
            if (!next) return;
            if (intent.kind === 'plan') {
              close();
              router.push('/tro-ly');
            } else if (!store && intent.draft)
              setStarter({ storeId: next.id, draft: intent.draft });
          }}
        />
      )}
    </>
  );
}
