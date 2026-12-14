'use client';
import { useState } from 'react';
import { useResource } from '@/hooks/use-resource';
import { query } from '@/lib/api';
import { dateTime, shortCode } from '@/lib/format';
import { ErrorBox } from '@/components/ui';
import type { Page } from '@/types';
interface Case {
  id: string;
  category: string;
  message: string;
  code: string;
  createdAt: string;
}
export function StoreSupport({ storeId }: { storeId: string }) {
  const [open, setOpen] = useState(false),
    [pages, setPages] = useState<string[]>([]);
  const cases = useResource<Page<Case>>(
    open
      ? '/stores/' + storeId + '/support/cases?' + query({ limit: 15, cursor: pages.at(-1) })
      : null,
    15000,
  );
  return (
    <details className="panel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Yêu cầu hỗ trợ theo đơn</summary>
      <ErrorBox error={cases.error} retry={cases.refresh} />
      {cases.data && !cases.data.items.length && <p>Chưa có yêu cầu hỗ trợ.</p>}
      {cases.data?.items.map((c) => (
        <article key={c.id}>
          <strong>
            {shortCode(c.code)} · {c.category === 'RETURN' ? 'Đổi trả' : 'Hỗ trợ'}
          </strong>
          <small> · {dateTime(c.createdAt)}</small>
          <p>{c.message}</p>
        </article>
      ))}
      {(pages.length > 0 || cases.data?.nextCursor) && (
        <div className="row">
          <button
            type="button"
            disabled={!pages.length}
            onClick={() => setPages((p) => p.slice(0, -1))}
          >
            Trang trước
          </button>
          <button
            type="button"
            disabled={!cases.data?.nextCursor}
            onClick={() => {
              const next = cases.data?.nextCursor;
              if (next) setPages((p) => [...p, next]);
            }}
          >
            Trang sau
          </button>
        </div>
      )}
    </details>
  );
}
