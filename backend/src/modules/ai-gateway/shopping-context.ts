import { Db, rows } from '../../database/db';
import { accentSource, accentTarget } from '../catalog/catalog.service';
import { storePrice } from '../catalog/store-price';

export interface Offer {
  skuId: string;
  name: string;
  unit: string;
  unitPrice: number;
  available: number;
}
export interface Turn {
  role: 'USER' | 'ASSISTANT';
  content: string;
}
export interface Passage {
  id: string;
  title: string;
  content: string;
}
export function fold(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
}
export function shoppingLanguage(text: string) {
  const phrases: Record<string, string> = {
    dinner: 'bữa tối',
    breakfast: 'bữa sáng',
    'hot pot': 'lẩu',
    'sour soup': 'canh chua',
    'fried rice': 'cơm chiên',
    under: 'dưới',
    budget: 'ngân sách',
    'up to': 'tối đa',
    buy: 'mua',
    add: 'thêm',
    and: 'và',
    'unsweetened milk': 'sữa không đường',
    'fresh milk': 'sữa tươi',
    milk: 'sữa',
    eggs: 'trứng',
    carrots: 'cà rốt',
    'fish sauce': 'nước mắm',
    rice: 'gạo',
    'bottles of': 'chai',
    'bottle of': 'chai',
    'boxes of': 'hộp',
    'box of': 'hộp',
    'packs of': 'gói',
    'pack of': 'gói',
    bottles: 'chai',
    boxes: 'hộp',
    packs: 'gói',
    'return policy': 'chính sách đổi trả',
    refund: 'hoàn tiền',
    'opening hours': 'giờ mở cửa',
    'pickup hours': 'giờ nhận hàng',
    'payment policy': 'chính sách thanh toán',
    allergic: 'dị ứng',
    allergy: 'dị ứng',
    vegan: 'ăn chay',
    vegetarian: 'ăn chay',
  };
  return text.replace(
    new RegExp('\\b(' + Object.keys(phrases).join('|') + ')\\b', 'gi'),
    (word) => phrases[word.toLowerCase()],
  );
}
const stop = new Set(
  'mam oi hay cho giup minh toi muon can mua them vao gio lap len goi y co cua hang san pham nguoi nha ngan sach duoi khoang tam toi da voi nhe nhung nhu va la de bao nhieu nao roi mot an bua nay hom doi voi'.split(
    ' ',
  ),
);
const mealTerms: Record<string, string[]> = {
  'canh chua': ['ca loc', 'ca chua', 'dau bap', 'me', 'gia do'],
  'com chien': ['gao', 'trung', 'ca rot', 'dau an', 'hanh'],
  'mi xao': ['mi', 'cai', 'ca rot', 'nam', 'nuoc tuong'],
  lau: ['nuoc lau', 'nam', 'rau', 'dau hu', 'bun', 'thit'],
  chao: ['gao', 'thit', 'ca rot', 'hanh'],
  'bua toi': ['gao', 'rau', 'trung', 'thit', 'dau hu'],
  'bua sang': ['banh mi', 'trung', 'sua', 'yen mach'],
};
export function mealGroups(message: string) {
  const normal = ' ' + fold(message).replace(/[^a-z0-9]+/g, ' ') + ' ';
  const entry = Object.entries(mealTerms).find(([meal]) => normal.includes(' ' + meal + ' '));
  return entry?.[1] ?? [];
}
export function isFollowUp(message: string) {
  return /\b(re hon|loai khac|mon khac|thay|bot|giu nguyen|giam (?:con|xuong)|tang len|con loai|vay thi)\b/.test(
    fold(message),
  );
}
export function shoppingLines(message: string) {
  const command = fold(message)
    .trim()
    .match(
      /^(?:(?:mam oi|mam|toi muon|minh muon|cho minh|cho toi|giup minh|hay)\s+)*(?:mua|them|lap gio(?: hang)?(?: gom)?|len gio(?: hang)?(?: gom)?)\s*[: ]\s*(.+)$/,
    );
  if (!command) return [];
  const list = command[1]
    .replace(
      /\s+(?:(?:voi\s+)?ngan sach|duoi|toi da|khong qua|khong vuot|tam|khoang)\s*[:=]?\s*\d.*$/,
      '',
    )
    .replace(/\s+vao gio[.! ]*$/, '');
  return list.split(/\s*(?:[,;+]|\bva\b)\s*/).map((part) => {
    const match = part
      .trim()
      .match(
        /^(?:(\d+)\s+)?(?:(hop|goi|chai|tui|qua|cai|lon|loc|thung|kg|bo|vi)\s+)?(.+?)\s*[.!?]*$/,
      );
    return { name: match?.[3]?.trim() ?? '', quantity: Number(match?.[1] ?? 1), unit: match?.[2] };
  });
}
function keywords(message: string) {
  const words = fold(message).match(/[a-z0-9]+/g) ?? [];
  const terms = words.filter((w) => w.length >= 2 && !stop.has(w) && !/^\d+(k|tr)?$/.test(w));
  const pairs = words
    .slice(1)
    .flatMap((word, i) =>
      terms.includes(word) && terms.includes(words[i]) ? [words[i] + ' ' + word] : [],
    );
  return [
    ...new Set([
      ...shoppingLines(message)
        .map((line) => line.name)
        .filter(Boolean),
      ...mealGroups(message),
      ...terms,
      ...pairs,
    ]),
  ].slice(0, 36);
}
const moneyPattern = /(\d+(?:[.,]\d+)*)\s*(trieu|nghin|ngan|tr|k|vnd|dong|d|₫)(?![a-z])/;
export function statedBudget(message: string): number | undefined {
  const normal = fold(shoppingLanguage(message));
  const cue = /(?:ngan sach|toi da|khong qua|khong vuot|duoi|trong tam|tam|chi co)\s*[:=]?\s*/g;
  const last = [...normal.matchAll(cue)].at(-1);
  const tail = last ? normal.slice(last.index! + last[0].length) : normal;
  const amount =
    tail.match(moneyPattern) ?? (last ? tail.match(/^(\d+(?:[.,]\d{3})*)(?=\s|$|[!?])/) : null);
  if (!amount) return undefined;
  const scaled = /^(trieu|tr|nghin|ngan|k)$/.test(amount[2] ?? '');
  const n = Number(scaled ? amount[1].replace(',', '.') : amount[1].replace(/[.,]/g, ''));
  const value = Math.round(n * (/^tr/.test(amount[2]) ? 1000000 : scaled ? 1000 : 1));
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
export function shoppingBudget(message: string, history: Turn[], limit?: number) {
  const current =
    statedBudget(message) ??
    (isFollowUp(message)
      ? history
          .filter((t) => t.role === 'USER')
          .map((t) => statedBudget(t.content))
          .filter((n) => n !== undefined)
          .at(-1)
      : undefined);
  if (limit !== undefined) return current === undefined ? limit : Math.min(limit, current);
  return current;
}
export async function shoppingContext(
  db: Db,
  storeId: string | null,
  conversationId: string,
  message: string,
) {
  message = shoppingLanguage(message);
  const history = (
    await rows<Turn>(
      db.pool,
      `SELECT role,left(content,1500) AS content FROM messages
    WHERE conversation_id=$1 ORDER BY created_at DESC,role ASC,id DESC LIMIT 8`,
      [conversationId],
    )
  ).reverse();
  const previous =
    history.filter((t) => t.role === 'USER' && !isFollowUp(t.content)).at(-1)?.content ?? '';
  const followUp = isFollowUp(message);
  const terms = keywords(message + (followUp ? ' ' + previous : ''));
  const catalog = storeId
    ? await rows<Offer>(
        db.pool,
        `WITH offers AS (
    SELECT s.id AS "skuId",s.name,s.unit,${storePrice} AS "unitPrice",b.on_hand-b.reserved AS available,p.category_id,
      ' '||regexp_replace(translate(lower(s.name||' '||s.code),$3,$4),'[^a-z0-9]+',' ','g')||' ' AS label,
      ' '||translate(lower(coalesce(c.name,'')),$3,$4)||' ' AS category
    FROM store_skus ss JOIN stores st ON st.id=ss.store_id AND st.status='ACTIVE'
    JOIN skus s ON s.id=ss.sku_id JOIN products p ON p.id=s.product_id LEFT JOIN categories c ON c.id=p.category_id
    JOIN inventory_balances b ON b.store_id=ss.store_id AND b.sku_id=s.id
    WHERE ss.store_id=$1 AND ss.active AND s.active AND b.on_hand>b.reserved
      AND (ss.expires_on IS NULL OR ss.expires_on >= (clock_timestamp() AT TIME ZONE st.timezone)::date)
  ), scored AS (
    SELECT o.*,score,coalesce(topic,category_id::text,'') AS bucket FROM offers o CROSS JOIN LATERAL (
      SELECT coalesce(sum(weight),0) AS score,(array_agg(term ORDER BY weight DESC,ord))[1] AS topic FROM (
        SELECT term,ord,CASE WHEN strpos(o.label,' '||term||' ')>0 THEN 4+length(term) ELSE 1 END AS weight
        FROM unnest($2::text[]) WITH ORDINALITY AS t(term,ord)
        WHERE strpos(o.label,' '||term||' ')>0 OR strpos(o.category,' '||term||' ')>0
      ) hits
    ) ranked
  ), choices AS (
    SELECT *,row_number() OVER (PARTITION BY bucket ORDER BY score DESC,"unitPrice","skuId") AS pos FROM scored
  ) SELECT "skuId",name,unit,"unitPrice",available FROM choices
  ORDER BY (score>0) DESC,pos,score DESC,"unitPrice","skuId" LIMIT 40`,
        [storeId, terms, accentSource, accentTarget],
      )
    : [];
  const topics = [
    ['doi tra', 'tra hang', 'doi hang'],
    ['hoan tien', 'hoan coc'],
    ['huy don'],
    ['nhan hang', 'lay hang'],
    ['gio mo cua', 'gio phuc vu', 'gio dong cua'],
    ['tien coc', 'tien dat coc', 'dat coc'],
    ['thanh toan'],
    ['phi chuan bi', 'phi dich vu', 'phi giao hang', 'phi nhan hang'],
    ['gio nhan hang', 'khung gio nhan', 'gio lay hang'],
  ]
    .filter((group) => group.some((term) => fold(message).includes(term)))
    .flat();
  const faq = topics.length > 0 || /\bchinh sach\b/.test(fold(message));
  const passages = faq
    ? await rows<Passage>(
        db.pool,
        `SELECT d.id,d.title,left(k.content,900) AS content
    FROM knowledge_documents d JOIN knowledge_chunks k ON k.document_id=d.id
    CROSS JOIN LATERAL (SELECT count(*) AS hits FROM unnest($2::text[]) term WHERE
      strpos(translate(lower(d.title||' '||k.content),$3,$4),term)>0) relevance
    WHERE d.status='APPROVED' AND d.effective_at<=now() AND (d.store_id=$1 OR d.store_id IS NULL) AND hits>0
    ORDER BY hits DESC,d.store_id NULLS LAST,d.effective_at DESC,k.position LIMIT 4`,
        [storeId, topics, accentSource, accentTarget],
      )
    : [];
  return { history, catalog, faq, passages };
}
export type ShoppingContext = Awaited<ReturnType<typeof shoppingContext>>;
