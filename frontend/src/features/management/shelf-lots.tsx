'use client';
import { useState } from 'react';
import { useShop } from '@/store/shop';
import { api } from '@/lib/api';
import { useResource } from '@/hooks/use-resource';
import { ErrorBox, Loading, Modal } from '@/components/ui';
import { money } from '@/lib/format';
type StockRow = {
  skuId: string;
  lotCode: string | null;
  price: number;
  salePrice: number | null;
  version: number;
  name: string;
  shelfZone: string | null;
  shelfAisle: string | null;
  shelfBin: string | null;
  expiresOn: string | null;
  available: number;
  onHand: number;
};
export function ShelfLots({
  storeId,
  skuId,
  refresh,
}: {
  storeId: string;
  skuId: string;
  refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="text-button" onClick={() => setOpen(true)}>
        Vị trí kệ và lô
      </button>
      <Modal title="Vị trí kệ và lô hàng" open={open} onClose={() => setOpen(false)}>
        {open && <StockEditor storeId={storeId} skuId={skuId} refresh={refresh} />}
      </Modal>
    </>
  );
}
function StockEditor({
  storeId,
  skuId,
  refresh,
}: {
  storeId: string;
  skuId: string;
  refresh: () => void;
}) {
  const path = '/stores/' + storeId + '/work/stock/',
    stock = useResource<{ rootId: string; items: StockRow[] }>(path + skuId),
    shop = useShop();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const target = stock.data?.items.find((i) => i.skuId === skuId),
    root = stock.data?.items.find((i) => i.skuId === stock.data?.rootId);
  async function save(url: string, body: object, post = false) {
    setError(null);
    setBusy(true);
    try {
      await api(url, { token: shop.token, body, method: post ? 'POST' : 'PUT', idempotent: post });
      shop.notice('Đã cập nhật kho.');
      stock.refresh();
      refresh();
      return true;
    } catch (e) {
      setError(e);
      stock.refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="form-stack">
      <ErrorBox error={error ?? stock.error} retry={stock.refresh} />
      {stock.loading && !stock.data && <Loading />}
      {target && root && (
        <>
          <h3>{target.name}</h3>
          <form
            className="form-stack"
            key={target.skuId + ':' + target.version}
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void save(path + skuId + '/shelf', {
                zone: data.get('zone'),
                aisle: data.get('aisle'),
                bin: data.get('bin'),
                expectedVersion: target.version,
              });
            }}
          >
            <label>
              Khu vực
              <input
                name="zone"
                maxLength={100}
                required
                defaultValue={target.shelfZone ?? root.shelfZone ?? ''}
              />
            </label>
            <label>
              Dãy
              <input
                name="aisle"
                maxLength={100}
                required
                defaultValue={target.shelfAisle ?? root.shelfAisle ?? ''}
              />
            </label>
            <label>
              Kệ hoặc ô
              <input
                name="bin"
                maxLength={100}
                required
                defaultValue={target.shelfBin ?? root.shelfBin ?? ''}
              />
            </label>
            <button className="button secondary" disabled={busy}>
              Lưu vị trí kệ
            </button>
          </form>
          <h3>Lô hàng của {root.name}</h3>
          {stock
            .data!.items.filter((i) => i.lotCode)
            .map((l) => (
              <div className="panel form-stack" key={l.skuId + ':' + l.version}>
                <b>
                  Lô {l.lotCode} · Hạn {l.expiresOn?.split('-').reverse().join('/')}
                </b>
                <span>
                  Có thể bán {l.available} / tồn {l.onHand} · Giá gốc {money(l.price)}
                </span>
                <form
                  className="row wrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const p = new FormData(e.currentTarget).get('price');
                    void save(path + l.skuId + '/lot-price', {
                      salePrice: p ? Number(p) : null,
                      expectedVersion: l.version,
                    });
                  }}
                >
                  <label>
                    Giá giảm của lô (₫)
                    <input
                      name="price"
                      type="number"
                      min={1}
                      max={Math.max(1, l.price - 1)}
                      defaultValue={l.salePrice ?? ''}
                      placeholder="Để trống để bỏ giảm"
                    />
                  </label>
                  <button className="text-button" disabled={busy}>
                    Lưu giá lô
                  </button>
                </form>
              </div>
            ))}
          <details>
            <summary>Thêm lô hàng</summary>
            <form
              className="form-stack"
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  data = new FormData(form);
                if (
                  await save(
                    path + root.skuId + '/lots',
                    {
                      code: data.get('code'),
                      quantity: Number(data.get('quantity')),
                      expiresOn: data.get('expires'),
                      salePrice: data.get('sale') ? Number(data.get('sale')) : null,
                      source: data.get('source'),
                    },
                    true,
                  )
                )
                  form.reset();
              }}
            >
              <label>
                Nguồn hàng
                <select name="source">
                  <option value="RECEIPT">Nhập mới vào kho</option>
                  <option value="ON_HAND">Tách từ tồn hiện có của sản phẩm</option>
                </select>
              </label>
              <label>
                Mã lô
                <input name="code" maxLength={40} required />
              </label>
              <label>
                Hạn sử dụng của lô
                <input name="expires" type="date" required />
              </label>
              <label>
                Số lượng của lô
                <input name="quantity" type="number" min={1} max={1000000} required />
              </label>
              <label>
                Giá giảm riêng (₫, tùy chọn)
                <input type="number" name="sale" min={1} max={Math.max(1, root.price - 1)} />
              </label>
              <button className="button" disabled={busy}>
                Lưu lô hàng
              </button>
            </form>
          </details>
        </>
      )}
    </div>
  );
}
