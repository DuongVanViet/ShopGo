'use client';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  Megaphone,
  Newspaper,
  Package,
  PackageCheck,
  RefreshCw,
  ShoppingBasket,
  Sparkles,
  Tag,
} from 'lucide-react';
import { AccessGate, Empty, ErrorBox, Loading, Modal } from '@/components/ui';
import { useResource } from '@/hooks/use-resource';
import { isCustomerUser } from '@/lib/access';
import { api, messageOf, query } from '@/lib/api';
import { calendarDate, dateTime, shortCode, statuses, time } from '@/lib/format';
import { useShop } from '@/store/shop';
import type { OrderStatus, Page } from '@/types';
import './notifications.css';

const sections = {
  updates: {
    label: 'Cập nhật',
    slug: 'cap-nhat',
    icon: Megaphone,
    description: 'Ưu đãi, hàng có lại và tính năng mới của ShopGo.',
    empty: 'Chưa có cập nhật',
    hint: 'Các chương trình ưu đãi và thông tin mới từ ShopGo sẽ xuất hiện ở đây.',
  },
  news: {
    label: 'Tin tức',
    slug: 'tin-tuc',
    icon: Newspaper,
    description: 'Bản tin và bài viết từ ShopGo.',
    empty: 'Chưa có bản tin',
    hint: 'Bạn có thể đọc bài viết tại đây khi ShopGo đăng tin mới.',
  },
  tracking: {
    label: 'Theo dõi',
    slug: 'theo-doi',
    icon: Package,
    description: 'Trạng thái đơn hàng và đề xuất từ cửa hàng.',
    empty: 'Chưa có thông báo đơn hàng',
    hint: 'Sau khi đặt hàng, bạn có thể theo dõi tiến trình và mở từng đơn tại đây.',
  },
};
type Category = keyof typeof sections;
type Notice = {
  id: string;
  createdAt: string;
  readAt: string | null;
  payload: {
    type?: string;
    title?: string;
    body?: string;
    orderId?: string;
    status?: OrderStatus;
    storeId?: string;
    skuId?: string;
    name?: string;
    storeName?: string;
  };
};

function describe({ payload: p }: Notice) {
  if (p.orderId) {
    const substitution = p.type === 'order.substitution_proposed';
    return {
      label: 'Đơn ' + shortCode('SG-' + p.orderId.toUpperCase()),
      title: substitution
        ? 'Cửa hàng đề xuất thay món'
        : (p.status && statuses[p.status]) || 'Đơn hàng có cập nhật',
      detail: substitution
        ? 'Mở đơn để xem món thay thế và phản hồi cửa hàng.'
        : p.status === 'READY'
          ? 'Bạn có thể đến cửa hàng để nhận đơn.'
          : 'Xem chi tiết đơn hàng',
      icon: p.status === 'READY' ? PackageCheck : Package,
      href: '/don-hang/' + p.orderId,
    };
  }
  if (p.type === 'stock.available' && p.storeId && p.skuId)
    return {
      label: 'Có hàng trở lại',
      title: (p.name || 'Sản phẩm bạn theo dõi') + ' đã có hàng',
      detail: p.storeName || 'Xem sản phẩm tại cửa hàng',
      icon: ShoppingBasket,
      href: '/cua-hang/' + p.storeId + '/san-pham/' + p.skuId,
    };
  const kind =
    p.type === 'shopping.reminder'
      ? { label: 'Nhắc mua định kỳ', icon: ShoppingBasket }
      : p.type === 'promotion'
        ? { label: 'Ưu đãi', icon: Tag }
        : p.type === 'release'
          ? { label: 'Phiên bản mới', icon: Sparkles }
          : { label: 'Bản tin ShopGo', icon: Newspaper };
  return { ...kind, title: p.title || 'Thông báo từ ShopGo', detail: p.body || '', href: null };
}

export function NotificationCenter({ category }: { category: Category }) {
  const { user } = useShop();
  if (user && !isCustomerUser(user))
    return (
      <div className="container narrow">
        <Empty title="Thông báo dành cho khách hàng" />
      </div>
    );
  return (
    <AccessGate>
      <div className="container notice-center">
        <header className="notice-title">
          <span aria-hidden="true">
            <Bell size={24} />
          </span>
          <h1>Thông báo</h1>
        </header>
        <nav className="notice-nav" aria-label="Mục thông báo">
          {Object.entries(sections).map(([key, section]) => (
            <Link
              key={key}
              scroll={false}
              href={'/thong-bao?muc=' + section.slug}
              aria-current={category === key ? 'page' : undefined}
            >
              <section.icon size={19} aria-hidden="true" />
              {section.label}
            </Link>
          ))}
        </nav>
        <NotificationSection key={user?.id + category} category={category} />
      </div>
    </AccessGate>
  );
}

function NotificationSection({ category }: { category: Category }) {
  const shop = useShop();
  const [unread, setUnread] = useState(false),
    [pages, setPages] = useState<string[]>(['']),
    [article, setArticle] = useState<Notice | null>(null);
  const section = sections[category];
  const feed = useResource<Page<Notice>>(
    '/notifications?' +
      query({ category, limit: 20, cursor: pages.at(-1), unread: unread ? 'true' : undefined }),
    10000,
  );
  async function markRead(n: Notice) {
    if (n.readAt) return;
    try {
      const result = await api<{ readAt: string }>('/notifications/' + n.id + '/read', {
        method: 'PUT',
        token: shop.token,
      });
      feed.updateData((page) => ({
        ...page,
        items: unread
          ? page.items.filter((row) => row.id !== n.id)
          : page.items.map((row) => (row.id === n.id ? { ...row, readAt: result.readAt } : row)),
      }));
      if (unread) feed.refresh();
    } catch (e) {
      shop.notice(messageOf(e), true);
    }
  }
  function filter(onlyUnread: boolean) {
    setUnread(onlyUnread);
    setPages(['']);
  }
  return (
    <section className="notice-panel" aria-labelledby="notice-heading">
      <header className="notice-tools">
        <div>
          <h2 id="notice-heading">{section.label}</h2>
          <p>{section.description}</p>
        </div>
        <div className="notice-actions">
          <div role="group" aria-label="Trạng thái đọc">
            <button type="button" aria-pressed={!unread} onClick={() => filter(false)}>
              Tất cả
            </button>
            <button type="button" aria-pressed={unread} onClick={() => filter(true)}>
              Chưa đọc
            </button>
          </div>
          <button
            type="button"
            className="notice-refresh"
            aria-label="Làm mới thông báo"
            title="Làm mới thông báo"
            onClick={feed.refresh}
          >
            <RefreshCw size={17} />
          </button>
        </div>
      </header>
      <ErrorBox error={feed.error} retry={feed.refresh} />
      {feed.loading && !feed.data && <Loading />}
      {feed.data?.items.length === 0 && !feed.error && (
        <div className="notice-empty">
          <span>
            <section.icon size={27} />
          </span>
          <h3>{unread ? 'Bạn đã đọc hết thông báo ở trang này' : section.empty}</h3>
          <p>{unread ? 'Chọn Tất cả để xem lại các thông báo đã đọc.' : section.hint}</p>
          {unread ? (
            <button className="text-button" onClick={() => filter(false)}>
              Xem tất cả
            </button>
          ) : (
            category === 'tracking' && (
              <Link className="text-button" href="/don-hang">
                Đơn của tôi <ChevronRight size={15} />
              </Link>
            )
          )}
        </div>
      )}
      {feed.data?.items.map((n, index, items) => {
        const entry = describe(n),
          day = calendarDate(n.createdAt);
        const contents = (
          <>
            <span className={'notice-symbol ' + category}>
              <entry.icon size={21} aria-hidden="true" />
            </span>
            <span className="notice-copy">
              <span className="notice-meta">
                {entry.label}
                {!n.readAt && <span className="notice-unread">Chưa đọc</span>}
              </span>
              <strong>{entry.title}</strong>
              <span className="notice-snippet">{entry.detail}</span>
            </span>
            <time dateTime={n.createdAt}>{time(n.createdAt)}</time>
            <ChevronRight className="notice-chevron" size={16} aria-hidden="true" />
          </>
        );
        return (
          <Fragment key={n.id}>
            {(!index || day !== calendarDate(items[index - 1].createdAt)) && (
              <h3 className="notice-day">
                {day === calendarDate(new Date().toISOString()) ? 'Hôm nay' : day}
              </h3>
            )}
            {entry.href ? (
              <Link className="notice-row" href={entry.href} onClick={() => void markRead(n)}>
                {contents}
              </Link>
            ) : (
              <button
                type="button"
                className="notice-row"
                onClick={() => {
                  setArticle(n);
                  void markRead(n);
                }}
              >
                {contents}
              </button>
            )}
          </Fragment>
        );
      })}
      {(pages.length > 1 || feed.data?.nextCursor) && (
        <nav className="notice-pages" aria-label="Phân trang thông báo">
          <button
            className="text-button"
            disabled={pages.length === 1}
            onClick={() => setPages((p) => p.slice(0, -1))}
          >
            <ChevronLeft size={16} />
            Trang trước
          </button>
          <span>Trang {pages.length}</span>
          <button
            className="text-button"
            disabled={!feed.data?.nextCursor || feed.loading}
            onClick={() => {
              if (feed.data?.nextCursor) setPages([...pages, feed.data.nextCursor]);
            }}
          >
            Trang sau
            <ChevronRight size={16} />
          </button>
        </nav>
      )}
      <Modal open={!!article} title={article?.payload.title ?? ''} onClose={() => setArticle(null)}>
        {article && (
          <article className="notice-article">
            <small>
              {describe(article).label} · {dateTime(article.createdAt)}
            </small>
            <p>{article.payload.body}</p>
          </article>
        )}
      </Modal>
    </section>
  );
}
