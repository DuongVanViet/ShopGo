import { api, query } from '@/lib/api';
import { calendarDate, money, shortCode, statuses } from '@/lib/format';
import type { Order, Page, Product, Proposal, Store } from '@/types';
import { askAssistant, startAssistantChat } from './assistant-client';
import { customerAction, type CustomerForm, productTerm } from './customer-actions';

export interface MascotReply {
  text: string;
  links?: { href: string; title: string; detail?: string }[];
  sources?: { id: string; title: string }[];
  proposal?: Proposal | null;
  chooseStore?: boolean;
  catalogReply?: boolean;
  form?: CustomerForm;
}

export type MascotAction = 'chat' | 'search' | 'orders' | 'recommend';

function productLink(p: Product, store: Store) {
  return {
    href: `/cua-hang/${store.id}/san-pham/${p.id}`,
    title: p.name,
    detail: `${store.name} · ${money(p.price)}`,
  };
}

export async function getMascotReply(
  message: string,
  action: MascotAction,
  store: Store | null,
  token: string | null,
  conversation: { current: string | null },
  signal: AbortSignal,
  budget?: number,
): Promise<MascotReply> {
  const words = message
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd');
  const guideQuestion =
    /\b(quy trinh|huong dan|cac buoc|lam sao|the nao|cach|o dau|hoat dong|la gi|tai sao|vi sao|how (?:do|does|can|to)|what is|where)\b/.test(
      words,
    ) && !/\b(don (?:hang )?cua (?:toi|minh) (?:dang )?o dau|cach nau|how to cook)\b/.test(words);
  if (action === 'chat' && !guideQuestion) {
    const toolReply = await customerAction(message, store, token, signal);
    if (toolReply) return toolReply;
  }
  if (action === 'search' && /(?:duoi|dưới|under|tối đa|toi da|below)\s*\d/i.test(message)) {
    const toolReply = await customerAction('Tìm ' + message, null, token, signal);
    if (toolReply) return toolReply;
  }
  const search = /^(?:tìm(?: kiếm)?|tim(?: kiem)?)\s+(.+)$/iu.exec(message);
  const shoppingRequest =
    /\b(ngan sach|lap gio|bua toi|bua sang|cua hang nay)\b|\b(duoi|toi da)\s+\d/.test(words);
  if (action === 'search' || (search && !shoppingRequest && !guideQuestion)) {
    const term = productTerm(action === 'search' ? message : search![1].trim());
    if (term.length > 100) return { text: 'Bạn rút gọn tên món cần tìm xuống 100 ký tự nhé.' };
    const result = await api<Page<Product>>(
      `/products?${query({ q: term, inStock: true, limit: 4 })}`,
      { signal },
    );
    return {
      text: result.items.length
        ? `Đây là những món còn hàng trên ShopGo khớp với “${term}”.`
        : `Mầm chưa tìm thấy món còn hàng cho “${term}”. Bạn thử tên khác nhé.`,
      links: result.items.flatMap((p) => (p.store ? [productLink(p, p.store)] : [])),
    };
  }
  if (
    action === 'orders' ||
    /^(?:xem |kiem tra |theo doi )?don(?: hang)? cua (?:toi|minh)(?: (?:dang o dau|den dau)(?: roi)?)?[?!.]*$/.test(
      words,
    )
  ) {
    const result = await api<Page<Order>>('/orders?limit=3', { token, signal });
    return {
      text: result.items.length
        ? 'Bạn chọn một đơn để xem tiến độ và thông tin nhận hàng nhé.'
        : 'Bạn chưa có đơn hàng trên ShopGo.',
      links: result.items.length
        ? [
            ...result.items.map((o) => ({
              href: `/don-hang/${o.id}`,
              title: `Đơn ${shortCode(o.code)}`,
              detail: `${statuses[o.status]} · ${money(o.total)}`,
            })),
            { href: '/don-hang', title: 'Xem tất cả đơn của tôi' },
          ]
        : [],
    };
  }
  if (action === 'recommend' || /^(?:goi y mon|goi y hom nay)[?!.]*$/.test(words)) {
    if (!store) {
      return {
        text: 'Bạn chọn cửa hàng trước, mình sẽ tìm món đang có để gợi ý nhé.',
        chooseStore: true,
      };
    }
    const result = await api<Page<Product>>(`/recommendations?${query({ storeId: store.id })}`, {
      token,
      signal,
    });
    return {
      text: result.items.length
        ? `Mầm tìm được những món đang còn hàng tại ${store.name}.`
        : `${store.name} hiện chưa có món còn hàng để gợi ý.`,
      links: result.items.slice(0, 4).map((p) => productLink(p, store)),
    };
  }
  if (!conversation.current)
    conversation.current = (await startAssistantChat(store?.id ?? null, token, signal)).id;
  signal.throwIfAborted();
  const reply = await askAssistant(conversation.current, message, token, { signal, budget });
  if (reply.guide?.length) {
    const links = new Map<string, { href: string; title: string; detail?: string }>();
    for (const article of reply.guide) {
      const href = '/huong-dan#' + article.id;
      links.set(href, { href, title: article.title, detail: 'Hướng dẫn ShopGo' });
      if (article.link) links.set(article.link.href, article.link);
    }
    return { text: reply.answer, sources: reply.sources, links: [...links.values()] };
  }
  if (reply.purchases) {
    return {
      text: reply.answer,
      links: [
        ...reply.purchases.map((order) => ({
          href: '/don-hang/' + order.id,
          title: shortCode(order.code) + ' · ' + order.storeName,
          detail: [
            calendarDate(order.createdAt),
            money(order.total),
            ...order.items.map((item) => item.quantity + ' × ' + item.name),
          ].join(' · '),
        })),
        reply.purchases.length
          ? { href: '/don-hang?status=COMPLETED', title: 'Xem toàn bộ đơn đã nhận' }
          : { href: '/don-hang', title: 'Xem đơn hàng của tôi' },
      ],
    };
  }
  return {
    text: reply.answer,
    sources: reply.sources,
    proposal: reply.proposal,
    chooseStore: reply.chooseStore,
    links: store
      ? reply.products?.map((p) => ({
          href: `/cua-hang/${store.id}/san-pham/${p.skuId}`,
          title: p.name,
          detail: store.name + ' · ' + money(p.unitPrice),
        }))
      : undefined,
    catalogReply: !!store && reply.modelVersion === 'shopgo-catalog-v1' && !reply.sources?.length,
  };
}
