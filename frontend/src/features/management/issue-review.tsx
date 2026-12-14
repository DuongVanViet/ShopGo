'use client';
import { useState } from 'react';
import { useShop } from '@/store/shop';
import { api, query } from '@/lib/api';
import { useResource } from '@/hooks/use-resource';
import { ErrorBox, Loading } from '@/components/ui';
import { dateTime, shortCode } from '@/lib/format';
import type { Page } from '@/types';
type Issue = {
  id: string;
  createdAt: string;
  category: string;
  note: string;
  counted: number | null;
  observed: number | null;
  quantity: number;
  hasPhoto: boolean;
  reviewStatus: string;
  code: string;
  reporter: string;
  name: string;
  onHand: number;
  reserved: number;
  version: number;
};
export function IssueReview({ storeId }: { storeId: string }) {
  const [status, setStatus] = useState('PENDING'),
    [cursor, setCursor] = useState('');
  const path = '/stores/' + storeId + '/work/issues',
    data = useResource<Page<Issue>>(path + '?' + query({ status, cursor }), 12000);
  return (
    <section className="panel form-stack">
      <h2>Báo chênh lệch khi soạn</h2>
      <label>
        Trạng thái báo cáo
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setCursor('');
          }}
        >
          <option value="PENDING">Chờ duyệt</option>
          <option value="APPROVED">Đã điều chỉnh</option>
          <option value="DISMISSED">Đã bỏ qua</option>
        </select>
      </label>
      <ErrorBox error={data.error} retry={data.refresh} />
      {data.loading && !data.data && <Loading />}
      {data.data?.items.length === 0 && <p>Chưa có báo cáo trong mục này.</p>}
      {data.data?.items.map((i) => (
        <IssueRow key={i.id} issue={i} path={path + '/' + i.id} refresh={data.refresh} />
      ))}
      <div className="row">
        {cursor && (
          <button className="text-button" onClick={() => setCursor('')}>
            Trang đầu
          </button>
        )}
        {data.data?.nextCursor && (
          <button className="text-button" onClick={() => setCursor(data.data!.nextCursor!)}>
            Trang tiếp
          </button>
        )}
      </div>
    </section>
  );
}
function IssueRow({
  issue: i,
  path,
  refresh,
}: {
  issue: Issue;
  path: string;
  refresh: () => void;
}) {
  const shop = useShop(),
    [recount, setRecount] = useState(''),
    [photo, setPhoto] = useState<string | null>(null),
    [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false);
  async function review(decision: string) {
    setBusy(true);
    setError(null);
    try {
      await api(path, {
        token: shop.token,
        method: 'PUT',
        body: {
          decision,
          expectedVersion: i.version,
          ...(recount !== '' ? { recount: Number(recount) } : {}),
        },
      });
      refresh();
      shop.notice('Đã xử lý báo cáo.');
    } catch (e) {
      setError(e);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  async function showPhoto() {
    try {
      setPhoto((await api<{ photo: string }>(path + '/photo', { token: shop.token })).photo);
    } catch (e) {
      setError(e);
    }
  }
  return (
    <article className="panel form-stack">
      <h3>
        {i.name} · {i.category === 'MISSING' ? 'Thiếu hàng' : 'Hư hỏng'}
      </h3>
      <p>
        {shortCode(i.code)} · {i.reporter} · {dateTime(i.createdAt)}
      </p>
      <p>{i.note}</p>
      <span>
        Tồn lúc báo {i.observed ?? '—'} · Thực đếm {i.counted ?? '—'} · Ảnh hưởng {i.quantity} trong
        đơn
      </span>
      {i.hasPhoto &&
        (photo ? (
          <img
            src={photo}
            alt="Ảnh kiểm đếm tại cửa hàng"
            style={{ maxWidth: '100%', maxHeight: 320, objectFit: 'contain' }}
          />
        ) : (
          <button className="text-button" onClick={() => void showPhoto()}>
            Xem ảnh hiện trường
          </button>
        ))}
      {i.reviewStatus === 'PENDING' && (
        <>
          <span>
            Tồn hiện tại {i.onHand} · Đang giữ {i.reserved}
          </span>
          <label>
            Số còn tốt nếu vừa kiểm đếm lại
            <input
              type="number"
              min={0}
              value={recount}
              onChange={(e) => setRecount(e.target.value)}
            />
          </label>
          <div className="row wrap">
            <button className="button" disabled={busy} onClick={() => void review('APPROVED')}>
              Duyệt điều chỉnh tồn
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void review('DISMISSED')}
            >
              Bỏ qua báo cáo
            </button>
          </div>
        </>
      )}
      <ErrorBox error={error} />
    </article>
  );
}
