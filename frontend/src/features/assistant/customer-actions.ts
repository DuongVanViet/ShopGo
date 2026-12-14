import { api, query } from '@/lib/api';
import { dateTime, money, productUnitLabel, shortCode, statuses } from '@/lib/format';
import type { Store, Slot, OrderStatus } from '@/types';
import type { MascotReply } from './mascot-replies';

export interface ToolOrder {
  id: string;
  code: string;
  status: OrderStatus;
  storeName: string;
  startsAt: string;
  endsAt: string;
}
export interface Reminder {
  id: string;
  label: string;
  days: number;
  nextAt: string;
}
export type CustomerForm =
  | { kind: 'nearby'; term: string }
  | { kind: 'voucher'; codes: string[] }
  | { kind: 'support'; orders: ToolOrder[]; category: 'ORDER' | 'RETURN'; message: string }
  | { kind: 'reminder'; label: string; days: number }
  | { kind: 'schedules'; items: Reminder[] };
interface Offer {
  skuId: string;
  name: string;
  unit: string;
  price: number;
  available: number;
  storeId: string;
  storeName: string;
  address: string;
  distanceMeters: number | null;
}
export const normalize = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').trim();
const groceries: Record<string, string> = {
  'unsweetened fresh milk': 'sữa tươi không đường',
  'fish sauce': 'nước mắm',
  'fresh milk': 'sữa tươi',
  'unsweetened milk': 'sữa không đường',
  milk: 'sữa',
  eggs: 'trứng',
  rice: 'gạo',
  peanuts: 'đậu phộng',
  carrots: 'cà rốt',
  chicken: 'gà',
  pork: 'thịt heo',
  apples: 'táo',
};
export function productTerm(value: string) {
  let text = value
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+(?:khong dau|không dấu)$/iu, '')
    .trim();
  for (const [en, vi] of Object.entries(groceries))
    text = text.replace(new RegExp('\\b' + en + '\\b', 'gi'), vi);
  return text.trim();
}
function prices(text: string) {
  const amount =
    /\s+(?:dưới|duoi|tối đa|toi da|under|below|up to)\s*(\d+(?:[.,]\d+)*)\s*(k|nghìn|nghin|ngàn|ngan|tr|triệu|trieu|đồng|dong|vnd|đ|₫)?\s*[.!?]?$/iu.exec(
      text,
    );
  if (!amount) return { term: productTerm(text), maxPrice: undefined };
  const scale = /^(k|ng)/i.test(amount[2] ?? '')
    ? 1000
    : /^tr/i.test(amount[2] ?? '')
      ? 1000000
      : 1;
  const value =
    Number(scale === 1 ? amount[1].replace(/[.,]/g, '') : amount[1].replace(',', '.')) * scale;
  return { term: productTerm(text.slice(0, amount.index)), maxPrice: Math.round(value) };
}
function href(p: Offer) {
  return '/cua-hang/' + p.storeId + '/san-pham/' + p.skuId;
}
function offerLink(p: Offer) {
  return {
    href: href(p),
    title: p.name,
    detail:
      p.storeName +
      ' · ' +
      money(p.price) +
      ' · Còn ' +
      p.available +
      ' ' +
      productUnitLabel(p.unit),
  };
}
type OfferQuery = {
  kind: string;
  term: string;
  subject?: string;
  storeId?: string;
  area?: string;
  lat?: number;
  lng?: number;
  maxPrice?: number;
};
async function offers(q: OfferQuery, token: string | null, signal: AbortSignal) {
  return (await api<{ items: Offer[] }>('/assistant/offers?' + query(q), { token, signal })).items;
}
export async function nearbyOffers(
  term: string,
  where: { lat: number; lng: number } | { area: string },
  token: string | null,
  signal: AbortSignal,
) {
  const found = await offers({ kind: 'nearby', term, ...where }, token, signal);
  return found.map((p) => ({
    href: href(p),
    title: p.storeName,
    detail: [
      p.distanceMeters != null
        ? (p.distanceMeters / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' km'
        : null,
      p.address,
      p.name,
      money(p.price),
      'Còn ' + p.available,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
}
export function perHundred(p: Pick<Offer, 'unit' | 'name' | 'price'>) {
  if (['l', 'ml', 'case', 'multipack'].includes(p.unit)) return null;
  let grams = p.unit === 'kg' ? 1000 : p.unit === 'g' ? 1 : 0;
  if (!grams) {
    const text = normalize(p.name);
    const weights = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(kg|g|gram)\b/g)];
    if (
      weights.length !== 1 ||
      /[×x*]\s*\d|\d\s*[×x*]|\d+\s*(goi|hop|tui|chai|lon)|\b(thung|loc|combo)\b/.test(text) ||
      ['case', 'multipack'].includes(p.unit)
    )
      return null;
    const mass = weights[0][1],
      unit = weights[0][2];
    const quantity =
      unit !== 'kg' && /^\d{1,3}[.,]\d{3}$/.test(mass)
        ? Number(mass.replace(/[.,]/g, ''))
        : Number(mass.replace(',', '.'));
    grams = quantity * (unit === 'kg' ? 1000 : 1);
  }
  return grams > 0 ? money(Math.round((p.price * 100) / grams)) + ' / 100 g' : null;
}
const choose = {
  text: 'Bạn chọn cửa hàng để Mầm kiểm tra đúng hàng đang bán ở đó nhé.',
  chooseStore: true,
};
export async function customerAction(
  message: string,
  store: Store | null,
  token: string | null,
  signal: AbortSignal,
): Promise<MascotReply | null> {
  const w = normalize(message);
  const lookup = (q: OfferQuery) => offers(q, token, signal);
  const asksForLocation =
    /\b(gan toi|gan minh|quanh day|near me|nearby)\b/.test(w) ||
    (/\bgan day\b/.test(w) &&
      /\b(cua hang|sieu thi|dia chi|cho nao|o dau|co ban|con hang)\b/.test(w));
  const asksAboutPastOrders =
    /\b(lich su (?:mua|dat|don|giao dich)|don (?:hang )?(?:gan day|gan nhat|da nhan|cu)|(?:purchase|shopping|order) history|(?:recent|past|previous) (?:purchases|orders))\b/.test(
      w,
    );
  if (asksForLocation && !asksAboutPastOrders) {
    const match =
      w.match(/(?:con(?: ban)?|co ban|stock(?:s)?|selling|sell(?:s)?|has|have)\s+(.+?)[?.!]*$/) ??
      w.match(/^(?:find |tim )?(.+?)\s+(?:near me|gan toi|gan minh)/);
    const term = match
      ? productTerm(
          match[1].replace(/^(?:tim |cua hang ban )/, '').replace(/\s+(?:gan toi|near me).*$/, ''),
        )
      : '';
    return {
      text: 'Nhập món cần tìm rồi chọn dùng vị trí hiện tại hoặc tìm theo địa chỉ. Khoảng cách hiển thị là đường chim bay.',
      form: { kind: 'nearby', term },
    };
  }
  if (/\b(nhac mua|nhac toi mua|nhac minh mua|lich nhac|remind me|my reminders)\b/.test(w)) {
    if (/\b(lich nhac|my reminders)\b/.test(w)) {
      const result = await api<{ items: Reminder[] }>('/assistant/reminders', { token, signal });
      return {
        text: result.items.length ? 'Các lịch nhắc mua của bạn.' : 'Bạn chưa có lịch nhắc mua.',
        form: { kind: 'schedules', items: result.items },
      };
    }
    const label = message
      .replace(/^.*?(?:nhắc (?:tôi |mình )?mua|nhac (?:toi |minh )?mua|remind me to buy)\s*/iu, '')
      .replace(/\s+(?:mỗi|moi|hằng|hàng|hang|every)\s+.*$/iu, '')
      .trim();
    const interval = w.match(/(?:moi|every)\s+(\d+)\s*(ngay|tuan|thang|days?|weeks?|months?)/);
    const days = interval
      ? Number(interval[1]) *
        (/^(tuan|week)/.test(interval[2]) ? 7 : /^(thang|month)/.test(interval[2]) ? 30 : 1)
      : /thang|monthly/.test(w)
        ? 30
        : /hang ngay|daily/.test(w)
          ? 1
          : 7;
    const inferred =
      label &&
      label.length <= 100 &&
      !/(?:moi|every|hang ngay|hang tuan|hang thang|daily|weekly|monthly)/.test(w)
        ? await api<{ days: number | null }>(
            '/assistant/purchase-cycle?' + query({ term: label }),
            { token, signal },
          )
        : null;
    return {
      text:
        (inferred?.days
          ? 'Theo các đơn bạn đã nhận, bạn thường mua lại sau ' + inferred.days + ' ngày. '
          : '') +
        'Bạn kiểm tra món và chu kỳ trước khi lưu. Lời nhắc sẽ hiện trong Thông báo → Cập nhật.',
      form: { kind: 'reminder', label, days: inferred?.days ?? days },
    };
  }
  const reorder = /\b(mua lai|dat lai|reorder|buy again)\b/.test(w);
  const support =
    /\b(khieu nai|yeu cau doi tra|muon doi tra|muon tra hang|gui yeu cau|complaint|request a return|return my order)\b/.test(
      w,
    );
  const status =
    /\b(khi nao (co the )?(nhan|lay)( (don|hang))?|may gio nhan|don (hang )?cua (toi|minh)|don.*den dau|order status|my orders?|pick up my order|when.*pick.?up)\b/.test(
      w,
    ) || /sg-[a-f0-9]+/.test(w);
  if (
    reorder ||
    support ||
    (status &&
      !asksAboutPastOrders &&
      !/\b(lich su|xem lai|liet ke|tung dat|da mua|da nhan|truoc day|history|previous|past)\b/.test(
        w,
      ))
  ) {
    const code = w.match(/\bsg-[a-f0-9-]{4,}/)?.[0];
    const result = await api<{ items: ToolOrder[] }>(
      '/assistant/my-orders?' +
        query({
          purpose: reorder ? 'reorder' : support ? 'support' : 'status',
          lastWeek: /tuan truoc|last week/.test(w) || undefined,
          code,
        }),
      { token, signal },
    );
    if (!result.items.length)
      return {
        text: reorder
          ? 'Bạn chưa có đơn đã nhận phù hợp để mua lại.'
          : 'Mầm chưa tìm thấy đơn phù hợp trong tài khoản của bạn.',
        links: [{ href: '/don-hang', title: 'Xem đơn của tôi' }],
      };
    if (support)
      return {
        text: 'Chọn đúng đơn và kiểm tra nội dung trước khi gửi đến cửa hàng.',
        form: {
          kind: 'support',
          orders: result.items,
          category: /doi tra|tra hang|return/.test(w) ? 'RETURN' : 'ORDER',
          message,
        },
      };
    return {
      text: reorder
        ? 'Chọn đơn đã nhận. ShopGo sẽ kiểm tra giá và số lượng hiện tại để bạn xem lại.'
        : 'Đây là trạng thái và giờ hẹn nhận của các đơn phù hợp.',
      links: result.items.map((o) => ({
        href: '/don-hang/' + o.id + (reorder ? '#mua-lai' : ''),
        title: shortCode(o.code) + ' · ' + o.storeName,
        detail: statuses[o.status] + ' · ' + dateTime(o.startsAt) + ' – ' + dateTime(o.endsAt),
      })),
    };
  }
  if (/\b(voucher|ma giam gia|ap ma|coupon|promo code)\b/.test(w)) {
    if (!store) return choose;
    const codes = message.match(/\b(?=[A-Z0-9_-]*[A-Z])(?=[A-Z0-9_-]*\d)[A-Z0-9_-]{3,40}\b/g) ?? [];
    return {
      text: 'Nhập các mã riêng bạn đang có. Mầm so số tiền giảm trên giỏ hiện tại để bạn chọn áp dụng.',
      form: { kind: 'voucher', codes: [...new Set(codes)].slice(0, 5) },
    };
  }
  if (
    /\b(khung gio|gio it (khach|nguoi)|gio nao vang|soan nhanh|pickup slots?|quietest|least busy|fastest pickup)\b/.test(
      w,
    ) &&
    !/\b(chinh sach|quy dinh|policy)\b/.test(w)
  ) {
    if (!store) return choose;
    const speed = /nhanh|fast/.test(w),
      sort = speed ? 'prep' : 'occupancy';
    const ranked = await api<Slot[]>('/stores/' + store.id + '/slots?sort=' + sort, {
      token,
      signal,
    });
    return {
      text: !ranked.length
        ? 'Cửa hàng chưa có khung nhận còn chỗ trong 7 ngày tới.'
        : speed && ranked[0].typicalPrepMinutes != null
          ? 'Các khung có thời gian soạn ngắn trong lịch sử cửa hàng. Đây là số phút ước tính.'
          : (speed ? 'Chưa đủ dữ liệu thời gian soạn. ' : '') +
            'Trong 7 ngày tới, đây là các khung có tỷ lệ đã đặt thấp nhất.',
      links: ranked.slice(0, 3).map((s) => ({
        href: '/thanh-toan?slot=' + s.id + '&sort=' + sort,
        title: dateTime(s.startsAt) + ' – ' + dateTime(s.endsAt),
        detail:
          'Còn ' +
          s.available +
          '/' +
          s.capacity +
          ' chỗ' +
          (s.typicalPrepMinutes != null ? ' · Thường soạn ' + s.typicalPrepMinutes + ' phút' : ''),
      })),
    };
  }
  const dietary =
    /\b(khong (?:chua )?dau phong|di ung (?:voi )?dau phong|khong gluten|thuan chay|an chay|vegan|vegetarian|gluten[- ]free|peanut[- ]free)\b/g;
  const required = [...w.matchAll(dietary)];
  if (required.length) {
    if (!store) return choose;
    const tags = required.map((m) =>
      m[0]
        .replace('khong chua', 'khong')
        .replace(/^(?:di ung (?:voi )?dau phong|peanut[- ]free)$/, 'khong dau phong'),
    );
    const prefix = w.slice(0, required[0].index).trim();
    const subject = prefix
      .match(/^(?:tim(?: kiem)?|find|search for)\s+(.+)$/)?.[1]
      ?.replace(/\b(mon|san pham|loai|food|products?)\b/g, '')
      .trim();
    if (/\b(di ung|allerg|khong (?:an|dung)|tranh)\b/.test(w.replace(dietary, '')))
      return {
        text: 'Mầm chưa xác minh được tất cả yêu cầu về thành phần. Bạn kiểm tra nhãn và hỏi cửa hàng trước khi mua nhé.',
      };
    const found = await lookup({
      kind: 'diet',
      term: [...new Set(tags)].join('|'),
      subject,
      storeId: store.id,
      maxPrice: prices(message).maxPrice,
    });
    return {
      text:
        (found.length
          ? 'Các món có nhãn phù hợp do cửa hàng cung cấp. '
          : 'Chưa tìm thấy sản phẩm có nhãn xác nhận điều kiện này. ') +
        'Hãy kiểm tra nhãn thành phần và cảnh báo nhiễm chéo trên bao bì trước khi mua.',
      links: found.map(offerLink),
    };
  }
  if (/\b(di ung|allergic|allergy)\b/.test(w))
    return {
      text: 'Mầm chưa xác minh được chất gây dị ứng trong sản phẩm. Bạn kiểm tra danh sách thành phần, cảnh báo nhiễm chéo và hỏi cửa hàng trước khi mua nhé.',
    };
  const compare = message.match(
    /^(?:so sánh|so sanh|compare)\s+(.+?)\s+(?:với|voi|và|va|vs\.?|and|with)\s+(.+)$/iu,
  );
  if (compare) {
    if (!store) return choose;
    const both = await Promise.all(
      compare
        .slice(1, 3)
        .map((term) => lookup({ kind: 'search', term: productTerm(term), storeId: store.id })),
    );
    if (!both[0].length || !both[1].length)
      return {
        text: 'Mầm cần tìm được cả hai món tại cùng cửa hàng. Bạn thử tên ghi trên bao bì nhé.',
      };
    const products = [both[0][0], both[1].find((p) => p.skuId !== both[0][0].skuId)];
    if (!products[1])
      return {
        text: 'Hai tên đang khớp cùng một sản phẩm. Bạn nhập hai quy cách cụ thể để so sánh nhé.',
      };
    return {
      text: 'Giá hiện tại của hai sản phẩm khớp với tên bạn nhập.',
      links: products.map((p) => ({
        ...offerLink(p!),
        detail: [
          money(p!.price) + ' / ' + productUnitLabel(p!.unit),
          perHundred(p!) ?? 'Chưa đủ dữ liệu tính giá trên 100 g',
        ].join(' · '),
      })),
    };
  }
  const substitute = /\b(thay the|tuong tu|alternative|substitute|thay mon)\b/.test(w);
  if (substitute) {
    if (!store) return choose;
    const term =
      w.match(/^(?:het|neu het)\s+(.+?)(?:[,?]| thi | co loai | co mon |$)/)?.[1] ??
      w.match(/(?:thay the|tuong tu|alternative|substitute)(?: cho| for| to)?\s+(.+)/)?.[1];
    if (!term)
      return {
        text: 'Bạn muốn tìm món thay cho sản phẩm nào? Thử “Hết sữa A, có loại nào tương tự?”',
      };
    const found = await lookup({
      kind: 'alternatives',
      term: productTerm(term),
      storeId: store.id,
    });
    return {
      text: found.length
        ? 'Các món khác cùng danh mục còn tại cửa hàng. Bạn có thể mở từng món và kiểm tra thành phần.'
        : 'Mầm chưa tìm được món cùng danh mục còn hàng để thay thế.',
      links: found.map(offerLink),
    };
  }
  if (/\b(mua kem|goi y kem|goes with|buy together)\b/.test(w)) {
    if (!store) return choose;
    const found = await lookup({ kind: 'pair', term: '', storeId: store.id });
    return {
      text: found.length
        ? 'Những món từng được mua cùng sản phẩm trong giỏ tại cửa hàng này.'
        : 'Mầm chưa có đủ lịch sử mua cùng cho giỏ hiện tại.',
      links: found.slice(0, 3).map(offerLink),
    };
  }
  const find = message.match(
    /^(?:tìm(?: kiếm)?|tim(?: kiem)?|find|search(?: for)?|look for|kiểm tra tồn(?: kho)?|kiem tra ton(?: kho)?)\s+(.+)/iu,
  );
  if (
    !find &&
    (Object.hasOwn(groceries, w) ||
      Object.values(groceries).some((label) => normalize(label) === w))
  ) {
    const found = await lookup({ kind: 'search', term: productTerm(message), storeId: store?.id });
    return {
      text: found.length
        ? 'Mầm tìm được những món đang còn hàng.'
        : 'Chưa tìm được món còn hàng phù hợp.',
      links: found.map(offerLink),
    };
  }
  if (
    find &&
    /under|below|(?:duoi|toi da)\s*\d|khong dau|cua hang nay|toan shopgo|tat ca cua hang|kiem tra ton|^find|^search|^look for/.test(
      w,
    )
  ) {
    const { term, maxPrice } = prices(
      find[1].replace(
        /\s+(?:(?:ở|tại|trong|trên|o|tai|trong|tren)\s+)?(?:cửa hàng này|cua hang nay|toàn shopgo|toan shopgo|tất cả cửa hàng|tat ca cua hang|all stores)/iu,
        '',
      ),
    );
    if (!term || term.length > 100) return { text: 'Nhập tên sản phẩm tối đa 100 ký tự.' };
    if (/cua hang nay|kiem tra ton/.test(w) && !store) return choose;
    const found = await lookup({
      kind: 'search',
      term,
      maxPrice,
      storeId: /\b(toan shopgo|tat ca cua hang|all stores)\b/.test(w) ? undefined : store?.id,
    });
    return {
      text: found.length
        ? 'Đây là các món còn hàng phù hợp với yêu cầu.'
        : 'Chưa tìm được món còn hàng phù hợp.',
      links: found.map(offerLink),
    };
  }
  return null;
}
