'use client';
import { useState } from 'react';
import { useShop } from '@/store/shop';
import { api } from '@/lib/api';
import { ErrorBox } from '@/components/ui';
import type { Order, OrderItem } from '@/types';
async function receiptPhoto(file: File) {
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    file.size > 10 * 1024 * 1024
  )
    throw Error('Chọn ảnh JPEG, PNG hoặc WebP tối đa 10 MB.');
  const img = await createImageBitmap(file);
  try {
    for (const size of [800, 560, 360, 240]) {
      const scale = Math.min(1, size / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw Error('Trình duyệt chưa xử lý được ảnh.');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.72);
      if (data.length <= 52000) return data;
    }
    throw Error('Ảnh quá lớn. Hãy thử một ảnh khác.');
  } finally {
    img.close();
  }
}
export function StockIssue({
  order,
  item,
  refresh,
  onPropose,
}: {
  order: Order;
  item: OrderItem;
  refresh: () => void;
  onPropose?: () => void;
}) {
  const shop = useShop(),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  async function send(form: HTMLFormElement, propose: boolean) {
    setBusy(true);
    setError(null);
    try {
      const data = new FormData(form),
        file = data.get('file') as File;
      const photo = file?.size ? await receiptPhoto(file) : undefined;
      await api('/stores/' + order.storeId + '/orders/' + order.id + '/issues', {
        token: shop.token,
        method: 'POST',
        idempotent: true,
        body: {
          expectedVersion: order.version,
          itemId: item.id,
          quantity: Number(data.get('quantity')),
          counted: Number(data.get('counted')),
          category: data.get('category'),
          note: data.get('note'),
          photo,
        },
      });
      shop.notice('Đã gửi số đếm cho quản lý duyệt.');
      setOpen(false);
      if (propose) onPropose?.();
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return open ? (
    <form
      className="panel form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void send(
          e.currentTarget,
          ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ===
            'propose',
        );
      }}
    >
      <label>
        Tình trạng
        <select name="category">
          <option value="MISSING">Thiếu hàng</option>
          <option value="DAMAGED">Hư hỏng</option>
        </select>
      </label>
      <label>
        Số lượng ảnh hưởng trong đơn
        <input
          type="number"
          name="quantity"
          min={1}
          max={item.quantity}
          required
          defaultValue={1}
        />
      </label>
      <label>
        Số lượng còn tốt thực đếm tại cửa hàng
        <input type="number" name="counted" min={0} max={1000000000} required />
      </label>
      <label>
        Ghi chú kiểm đếm
        <input name="note" required minLength={3} maxLength={1000} />
      </label>
      <label>
        Ảnh hiện trường (tùy chọn)
        <input name="file" type="file" accept="image/jpeg,image/png,image/webp" />
      </label>
      <ErrorBox error={error} />
      <div className="row">
        <button className="button small" disabled={busy}>
          Gửi quản lý
        </button>
        {onPropose && (
          <button className="button secondary small" type="submit" value="propose" disabled={busy}>
            Gửi và đề xuất món thay thế
          </button>
        )}
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => setOpen(false)}
        >
          Đóng
        </button>
      </div>
    </form>
  ) : (
    <button type="button" className="text-button" onClick={() => setOpen(true)}>
      Báo chênh lệch
    </button>
  );
}
