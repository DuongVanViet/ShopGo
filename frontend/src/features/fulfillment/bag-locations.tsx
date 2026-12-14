'use client';
import type { BagLocation } from '@/types';
const kinds = { AMBIENT: 'Túi thường', CHILLED: 'Túi lạnh', FROZEN: 'Túi đông lạnh' };
export const firstBag = (): BagLocation => ({
  kind: 'AMBIENT',
  quantity: 1,
  location: 'Quầy nhận',
});
export function BagSummary({ bags }: { bags?: BagLocation[] }) {
  if (!bags?.length) return null;
  return (
    <div className="stack">
      <strong>{bags.reduce((n, b) => n + b.quantity, 0)} túi cần bàn giao</strong>
      {bags.map((b, i) => (
        <span key={i}>
          {b.quantity} {kinds[b.kind].toLowerCase()} · {b.location}
        </span>
      ))}
    </div>
  );
}
export function BagEditor({
  bags,
  change,
}: {
  bags: BagLocation[];
  change: (b: BagLocation[]) => void;
}) {
  function edit(i: number, patch: Partial<BagLocation>) {
    change(bags.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  }
  return (
    <fieldset className="form-stack">
      <legend>Túi và vị trí chờ nhận</legend>
      {bags.map((b, i) => (
        <div className="row wrap" key={i}>
          <label>
            Loại túi
            <select
              value={b.kind}
              onChange={(e) => edit(i, { kind: e.target.value as BagLocation['kind'] })}
            >
              {Object.entries(kinds).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Số túi
            <input
              type="number"
              min={1}
              max={999}
              value={b.quantity || ''}
              onChange={(e) => edit(i, { quantity: Number(e.target.value) })}
            />
          </label>
          <label>
            Vị trí chờ nhận
            <input
              maxLength={100}
              value={b.location}
              onChange={(e) => edit(i, { location: e.target.value })}
            />
          </label>
          {bags.length > 1 && (
            <button
              type="button"
              className="text-button"
              onClick={() => change(bags.filter((_, n) => n !== i))}
            >
              Bỏ nhóm túi
            </button>
          )}
        </div>
      ))}
      {bags.length < 20 && (
        <button
          type="button"
          className="text-button"
          onClick={() => change([...bags, { kind: 'CHILLED', quantity: 1, location: '' }])}
        >
          Thêm nhóm túi
        </button>
      )}
    </fieldset>
  );
}
