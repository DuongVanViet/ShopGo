import { Db, rows } from '../../database/db';
import { fold, type Turn } from './shopping-context';

const periods = {
  today: { label: 'hôm nay', unit: 'day', from: '0', to: '1 day' },
  yesterday: { label: 'hôm qua', unit: 'day', from: '1 day', to: '0' },
  thisWeek: { label: 'tuần này', unit: 'week', from: '0', to: '1 week' },
  lastWeek: { label: 'tuần trước', unit: 'week', from: '1 week', to: '0' },
  thisMonth: { label: 'tháng này', unit: 'month', from: '0', to: '1 month' },
  lastMonth: { label: 'tháng trước', unit: 'month', from: '1 month', to: '0' },
} as const;
type Period = keyof typeof periods;

function historyPeriod(message: string): Period | undefined {
  const words = fold(message);
  if (/\b(hom qua|yesterday)\b/.test(words)) return 'yesterday';
  if (/\b(hom nay|today)\b/.test(words)) return 'today';
  if (/\b(tuan (?:truoc|roi)|last week)\b/.test(words)) return 'lastWeek';
  if (/\b(tuan nay|this week)\b/.test(words)) return 'thisWeek';
  if (/\b(thang (?:truoc|roi)|last month)\b/.test(words)) return 'lastMonth';
  if (/\b(thang nay|this month)\b/.test(words)) return 'thisMonth';
}

function asksForHistory(message: string) {
  const words = fold(message);
  if (/\b(mua lai|dat lai|reorder|buy again|doi tra|huy don|cancel|return my order)\b/.test(words))
    return false;
  return (
    /\b(lich su (?:mua|dat|don|giao dich)|(?:purchase|shopping|order) history|don (?:hang )?(?:(?:(?:toi|minh) )?tung dat|da mua|truoc day|gan day|gan nhat|da nhan|cu)|(?:tung|da) mua (?:nhung |cac )?(?:mon gi|gi)|what (?:have i bought|did i buy)|(?:past|previous|recent|last \d+) (?:orders|purchases))\b/.test(
      words,
    ) || /\b(liet ke|xem lai)\b.*\bdon (?:hang )?cua (?:toi|minh)\b/.test(words)
  );
}

export function purchaseHistoryIntent(message: string, history: Turn[]) {
  if (asksForHistory(message)) return true;
  const previous = history.at(-2);
  const answer = history.at(-1);
  return (
    !!previous &&
    !!historyPeriod(message) &&
    /^(?:con\s+|the\s+con\s+|what about\s+)?(?:hom|tuan|thang|today|yesterday|this |last )/.test(
      fold(message).trim(),
    ) &&
    (asksForHistory(previous.content) ||
      (answer?.role === 'ASSISTANT' &&
        /^(?:Mình tìm thấy \d+ đơn |Mình chưa thấy đơn đã nhận )/.test(answer.content)))
  );
}

const spokenCounts: Record<string, number> = { mot: 1, hai: 2, ba: 3, bon: 4, nam: 5 };
const maxChatOrders = 5;
function requestedOrderCount(message: string) {
  const words = fold(message);
  const count =
    words.match(
      /\b(\d+|mot|hai|ba|bon|nam)\s+(?:lich su (?:mua|dat|don)|don(?: hang)?|lan mua)\b/,
    )?.[1] ?? words.match(/\b(?:last|latest|most recent)\s+(\d+)\s+(?:orders|purchases)\b/)?.[1];
  return count
    ? Math.min(maxChatOrders, Math.max(1, spokenCounts[count] ?? Number(count)))
    : undefined;
}

interface Purchase {
  id: string;
  code: string;
  storeName: string;
  createdAt: Date;
  total: number;
  items: { name: string; quantity: number }[];
}

export async function purchaseHistory(db: Db, userId: string, message: string) {
  const key = historyPeriod(message);
  const period = key && periods[key];
  const requested = requestedOrderCount(message);
  const limit = requested ?? maxChatOrders;
  const found = await rows<{
    id: string;
    code: string;
    store_name: string;
    created_at: Date;
    total: number;
    items: Purchase['items'];
  }>(
    db.pool,
    `WITH bounds AS (
    SELECT date_trunc($2, now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AS start_at
  ), latest AS (
    SELECT o.id,o.code,o.created_at,o.total,s.name AS store_name
    FROM orders o JOIN stores s ON s.id=o.store_id CROSS JOIN bounds b
    WHERE o.user_id=$1 AND o.status='COMPLETED'
    AND (NOT $3 OR (o.created_at >= (b.start_at-$4::interval) AT TIME ZONE 'Asia/Ho_Chi_Minh'
      AND o.created_at < (b.start_at+$5::interval) AT TIME ZONE 'Asia/Ho_Chi_Minh'))
    ORDER BY o.created_at DESC,o.id DESC LIMIT $6
  )
  SELECT latest.*,ARRAY(SELECT row_to_json(i) FROM (
    SELECT name,quantity FROM order_items WHERE order_id=latest.id ORDER BY name,id LIMIT 3
  ) i) AS items
  FROM latest ORDER BY created_at DESC,id DESC`,
    [
      userId,
      period ? period.unit : 'day',
      !!period,
      period ? period.from : '0',
      period ? period.to : '0',
      limit + 1,
    ],
  );
  const purchases: Purchase[] = found.slice(0, limit).map((o) => ({
    id: o.id,
    code: o.code,
    storeName: o.store_name,
    createdAt: o.created_at,
    total: o.total,
    items: o.items,
  }));
  const time = period ? ' ' + period.label : '';
  const answer = purchases.length
    ? 'Mình tìm thấy ' +
      (found.length > limit || requested === purchases.length
        ? purchases.length + ' đơn đã nhận gần nhất'
        : purchases.length + ' đơn bạn đã nhận') +
      time +
      '. Bạn mở từng đơn để xem đầy đủ các món đã mua nhé.'
    : 'Mình chưa thấy đơn đã nhận nào' +
      time +
      ' trong tài khoản của bạn. Bạn có thể mở Đơn hàng của tôi để xem cả những đơn đang xử lý.';
  return { answer, purchases };
}
