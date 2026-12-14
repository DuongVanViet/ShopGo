import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fold,
  shoppingBudget,
  type ShoppingContext,
} from '../src/modules/ai-gateway/shopping-context';
import { localShopping } from '../src/modules/ai-gateway/shopping-reply';

// Synthetic catalog with explicit selling units. No user data or network calls.
const products = [
  ['Sữa mè đen', 'hộp', 'box', 23000],
  ['Mì gạo', 'gói', 'pack', 12000],
  ['Nước táo', 'chai', 'bottle', 18000],
  ['Nước khoáng', 'thùng', 'case', 66000],
  ['Sữa chua', 'lốc', 'multipack', 28000],
  ['Cà rốt', 'kg', 'kg', 16000],
  ['Bánh mì', 'cái', 'piece', 9000],
  ['Trứng gà', 'quả', 'piece', 4000],
] as const;
const ctx: ShoppingContext = {
  history: [],
  faq: false,
  passages: [],
  catalog: products.map(([name, , unit, unitPrice], i) => ({
    skuId: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    name,
    unit,
    unitPrice,
    available: 3,
  })),
};
function ask(message: string) {
  return localShopping({ message, budget: shoppingBudget(message, []) }, ctx);
}
describe('Mầm · danh sách và ngân sách', () => {
  for (const [index, [name, unit, , price]] of products.entries()) {
    const sku = ctx.catalog[index].skuId;
    const cases = [
      [`Mua 2 ${unit} ${name} dưới ${2 * price} đồng`, 2],
      [`Mua 2 ${unit} ${name} dưới ${2 * price - 1} ₫`, 0],
      [`Mua 4 ${unit} ${name} với ngân sách 1,5 triệu`, 0],
      [`Lập giỏ: 1 ${unit} ${name} và món chưa bán`, 0],
      [`Mua 3 ${unit} ${name} tối đa ${(3 * price) / 1000}k`, 3],
    ] as const;
    for (const [message, quantity] of cases)
      it(message, () => {
        assert.deepEqual(ask(message).items ?? [], quantity ? [{ skuId: sku, quantity }] : []);
      });
  }
});
describe('Mầm · tìm món tiếng Việt', () => {
  for (const [index, [name, , , price]] of products.slice(0, 5).entries()) {
    const sku = ctx.catalog[index].skuId;
    for (const [message, expected] of [
      [`Tìm ${name}`, sku],
      [`Tim kiem ${fold(name)}`, sku],
      [`Tìm ${name.toUpperCase()} ở cửa hàng này`, sku],
      [`Tìm ${name} dưới ${price} ₫`, sku],
      [`Tìm ${name} dưới ${price - 1} đồng`, null],
    ] as const)
      it(message, () => {
        const reply = ask(message);
        assert.deepEqual(
          reply.products?.map((p) => p.skuId),
          expected ? [expected] : [],
        );
        assert.equal(reply.items, undefined);
      });
  }
});
it('Mầm giữ điều kiện dị ứng từ lượt trước khi gợi ý bữa ăn', () => {
  const reply = localShopping(
    { message: 'Gợi ý bữa sáng dưới 100k' },
    {
      ...ctx,
      history: [{ role: 'USER', content: 'Mình dị ứng sữa' }],
    },
  );
  assert.equal(reply.items, undefined);
  assert.match(reply.answer, /kiểm tra nhãn/);
});
