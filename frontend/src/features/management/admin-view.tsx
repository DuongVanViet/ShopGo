'use client';
import { useState } from 'react';
import Link from 'next/link';
import {
  Bell,
  CheckCircle2,
  Grid2X2,
  Package,
  Plus,
  Store as StoreIcon,
  TicketPercent,
  UsersRound,
} from 'lucide-react';
import { useShop } from '@/store/shop';
import { useResource } from '@/hooks/use-resource';
import { api, query } from '@/lib/api';
import type { Category, Page, Store } from '@/types';
import { AccessGate, ErrorBox, PageTitle } from '@/components/ui';
import { WorkspaceSections } from './workspace-sections';

const sections = [
  { value: 'product', label: 'Sản phẩm', icon: Package },
  { value: 'category', label: 'Danh mục', icon: Grid2X2 },
  { value: 'store', label: 'Cửa hàng', icon: StoreIcon },
  { value: 'voucher', label: 'Voucher', icon: TicketPercent },
  { value: 'membership', label: 'Phân quyền', icon: UsersRound },
  { value: 'announcement', label: 'Thông báo', icon: Bell },
];

export function AdminView() {
  const shop = useShop(),
    [tab, setTab] = useState('product'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [result, setResult] = useState(''),
    [search, setSearch] = useState(''),
    [pages, setPages] = useState<string[]>(['']);
  const directory = useResource<Page<Store>>(
    shop.user?.isAdmin
      ? `/stores?${query({ limit: 20, q: search.trim(), cursor: pages.at(-1) })}`
      : null,
  );
  const options = directory.data?.items ?? [];
  const categories = useResource<Category[]>(
    shop.user?.isAdmin && shop.store ? `/stores/${shop.store.id}/catalog/categories` : null,
  );
  async function submit(form: HTMLFormElement) {
    const values = new FormData(form),
      get = (name: string) => String(values.get(name) ?? '');
    let path = '',
      body: unknown;
    if (tab === 'product') {
      path = '/admin/products';
      body = {
        name: get('name'),
        description: get('description'),
        sku: {
          code: get('code'),
          name: get('name'),
          unit: get('unit') || 'piece',
          ...(get('barcode') ? { barcode: get('barcode') } : {}),
        },
        storeId: shop.store?.id,
        price: Number(get('price')),
        initialStock: Number(get('initialStock')),
        ...(get('categoryId') ? { categoryId: get('categoryId') } : {}),
      };
    } else if (tab === 'store') {
      path = '/admin/stores';
      body = { code: get('code'), name: get('name'), address: get('address') };
    } else if (tab === 'category') {
      path = '/admin/categories';
      body = { name: get('name'), slug: get('slug') };
    } else if (tab === 'membership') {
      path = '/admin/memberships';
      body = { userId: get('userId'), storeId: shop.store?.id, role: get('role') };
    } else if (tab === 'announcement') {
      path = '/admin/announcements';
      body = { kind: get('kind'), title: get('title'), body: get('body') };
    } else {
      path = '/admin/vouchers';
      body = {
        code: get('code'),
        storeId: shop.store?.id,
        discountType: get('discountType'),
        value: Number(get('value')),
        minTotal: Number(get('minTotal')),
        quota: Number(get('quota')),
        validFrom: `${get('validFrom')}:00+07:00`,
        validUntil: `${get('validUntil')}:00+07:00`,
        ...(get('maxDiscount') ? { maxDiscount: Number(get('maxDiscount')) } : {}),
      };
    }
    setBusy(true);
    setError(null);
    setResult('');
    try {
      await api(path, { method: 'POST', token: shop.token, idempotent: true, body });
      setResult(
        tab === 'announcement'
          ? 'Đã đăng thông báo cho khách hàng trên ShopGo.'
          : 'Đã lưu dữ liệu thành công. Bạn có thể kiểm tra tại cửa hàng tương ứng.',
      );
      shop.notice('Dữ liệu đã được lưu.');
      if (tab === 'category') categories.refresh();
      if (tab === 'store') {
        setSearch('');
        setPages(['']);
        directory.refresh();
      }
      form.reset();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccessGate admin>
      <div className="container">
        <PageTitle
          eyebrow="QUẢN TRỊ HỆ THỐNG"
          title="Quản trị ShopGo"
          subtitle="Quản lý chi nhánh, phân quyền nhân viên và đăng thông báo cho khách hàng."
          action={
            <Link className="button secondary small" href="/quan-ly">
              <UsersRound size={16} />
              Cấp tài khoản nhân viên
            </Link>
          }
        />
        <div className="panel management-store-bar">
          <div>
            <small>CỬA HÀNG ĐANG QUẢN TRỊ</small>
            <strong>{shop.store?.name ?? 'Chưa chọn cửa hàng'}</strong>
            {shop.store && <span>{shop.store.address}</span>}
          </div>
          <label>
            Tìm cửa hàng theo tên hoặc địa chỉ
            <input
              type="search"
              maxLength={100}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPages(['']);
              }}
            />
          </label>
          <label>
            Chọn cửa hàng quản trị
            <select
              aria-label="Chọn cửa hàng quản trị"
              value={shop.store?.id ?? ''}
              onChange={(event) =>
                shop.setStore(
                  options.find((store) => store.id === event.target.value) ?? shop.store,
                )
              }
            >
              <option value="" disabled>
                Chọn cửa hàng
              </option>
              {shop.store && !options.some((s) => s.id === shop.store!.id) && (
                <option value={shop.store.id}>{shop.store.name}</option>
              )}
              {options.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          </label>
          {pages.length > 1 && (
            <button className="text-button" onClick={() => setPages(pages.slice(0, -1))}>
              Trang cửa hàng trước
            </button>
          )}
          {directory.data?.nextCursor && (
            <button
              className="text-button"
              disabled={directory.loading}
              onClick={() => setPages([...pages, directory.data!.nextCursor!])}
            >
              Trang cửa hàng sau
            </button>
          )}
          {directory.loading && <small role="status">Đang tải cửa hàng…</small>}
          {!directory.loading && directory.data && !options.length && (
            <small>Không tìm thấy cửa hàng phù hợp.</small>
          )}
        </div>
        <ErrorBox error={directory.error} retry={directory.refresh} />
        <div className="workspace-layout">
          <WorkspaceSections
            label="Công cụ quản trị"
            sections={sections}
            current={tab}
            onSelect={(value) => {
              setTab(value);
              setError(null);
              setResult('');
            }}
          />
          <div className="checkout-grid">
            <form
              key={tab}
              className="panel form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void submit(e.currentTarget);
              }}
            >
              <h2 style={{ fontSize: 22 }}>
                {tab === 'product'
                  ? 'Thêm sản phẩm mới'
                  : tab === 'announcement'
                    ? 'Đăng thông báo cho khách hàng'
                    : tab === 'store'
                      ? 'Tạo cửa hàng'
                      : tab === 'category'
                        ? 'Tạo danh mục'
                        : tab === 'voucher'
                          ? 'Tạo mã ưu đãi'
                          : 'Cấp vai trò theo cửa hàng'}
              </h2>
              {['product', 'voucher', 'membership'].includes(tab) && (
                <div className="info-note">
                  Áp dụng tại:{' '}
                  <strong>{shop.store?.name ?? 'Chọn cửa hàng quản trị phía trên'}</strong>
                </div>
              )}
              {tab === 'announcement' && (
                <>
                  <label>
                    Loại thông báo
                    <select name="kind" required>
                      <option value="promotion">Cập nhật · Chương trình ưu đãi</option>
                      <option value="release">Cập nhật · Phiên bản web hoặc ứng dụng</option>
                      <option value="news">Tin tức · Bản tin ShopGo</option>
                    </select>
                  </label>
                  <label>
                    Tiêu đề
                    <input name="title" required maxLength={140} />
                  </label>
                  <label>
                    Nội dung
                    <textarea name="body" required rows={6} maxLength={5000} />
                  </label>
                </>
              )}
              {tab === 'product' && (
                <>
                  <label>
                    Tên sản phẩm
                    <input
                      name="name"
                      required
                      maxLength={200}
                      placeholder="Ví dụ: Táo xanh 500g"
                    />
                  </label>
                  <div className="grid-2">
                    <label>
                      Mã SKU
                      <input name="code" required maxLength={100} placeholder="TAO-XANH-500" />
                    </label>
                    <label>
                      Mã vạch
                      <input
                        name="barcode"
                        maxLength={100}
                        placeholder="Mã để nhân viên kiểm tra"
                      />
                    </label>
                  </div>
                  <label>
                    Danh mục
                    <select name="categoryId">
                      <option value="">Chưa phân loại</option>
                      {categories.data?.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid-2">
                    <label>
                      Giá bán (VND)
                      <input name="price" type="number" min={0} max={1000000000000} required />
                    </label>
                    <label>
                      Tồn ban đầu
                      <input name="initialStock" type="number" min={0} max={1000000000} required />
                    </label>
                  </div>
                  <label>
                    Đơn vị
                    <input name="unit" defaultValue="piece" maxLength={30} required />
                  </label>
                  <label>
                    Mô tả
                    <textarea name="description" maxLength={5000} />
                  </label>
                </>
              )}
              {tab === 'store' && (
                <>
                  <label>
                    Mã cửa hàng
                    <input name="code" required minLength={2} maxLength={40} />
                  </label>
                  <label>
                    Tên cửa hàng
                    <input name="name" required maxLength={200} />
                  </label>
                  <label>
                    Địa chỉ
                    <input name="address" required maxLength={500} />
                  </label>
                </>
              )}
              {tab === 'category' && (
                <>
                  <label>
                    Tên danh mục
                    <input name="name" required maxLength={100} />
                  </label>
                  <label>
                    Slug không dấu
                    <input
                      name="slug"
                      required
                      pattern="[a-z0-9-]+"
                      maxLength={100}
                      placeholder="trai-cay"
                    />
                  </label>
                </>
              )}
              {tab === 'membership' && (
                <>
                  <label>
                    ID người dùng
                    <input name="userId" required placeholder="UUID từ hồ sơ tài khoản" />
                  </label>
                  <label>
                    Vai trò
                    <select name="role">
                      <option value="PICKER">Nhân viên soạn hàng</option>
                      <option value="COUNTER">Nhân viên quầy nhận</option>
                      <option value="MANAGER">Quản lý cửa hàng</option>
                    </select>
                  </label>
                  <small>Membership không tự cấp quyền admin hoặc hoàn tiền.</small>
                </>
              )}
              {tab === 'voucher' && (
                <>
                  <label>
                    Mã voucher
                    <input
                      name="code"
                      required
                      pattern="[A-Za-z0-9_-]{2,40}"
                      placeholder="CHAOBAN"
                    />
                  </label>
                  <div className="grid-2">
                    <label>
                      Hình thức
                      <select name="discountType">
                        <option value="FIXED">Giảm tiền cố định</option>
                        <option value="PERCENT">Giảm theo phần trăm</option>
                      </select>
                    </label>
                    <label>
                      Giá trị
                      <input name="value" type="number" min={1} max={1000000000000} required />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label>
                      Đơn tối thiểu
                      <input
                        name="minTotal"
                        type="number"
                        min={0}
                        max={1000000000000}
                        defaultValue={0}
                        required
                      />
                    </label>
                    <label>
                      Giảm tối đa
                      <input name="maxDiscount" type="number" min={0} max={1000000000000} />
                    </label>
                  </div>
                  <label>
                    Số lượt
                    <input
                      name="quota"
                      type="number"
                      min={1}
                      max={1000000}
                      defaultValue={100}
                      required
                    />
                  </label>
                  <div className="grid-2">
                    <label>
                      Hiệu lực từ
                      <input type="datetime-local" name="validFrom" required />
                    </label>
                    <label>
                      Đến
                      <input type="datetime-local" name="validUntil" required />
                    </label>
                  </div>
                </>
              )}
              <ErrorBox error={error} />
              {result && (
                <div className="info-note" role="status">
                  <CheckCircle2 size={18} style={{ marginBottom: 7 }} />
                  {result}
                </div>
              )}
              <button
                className="button"
                disabled={
                  busy || (['product', 'voucher', 'membership'].includes(tab) && !shop.store)
                }
              >
                <Plus size={18} />
                {busy ? 'Đang lưu…' : tab === 'announcement' ? 'Đăng thông báo' : 'Tạo dữ liệu'}
              </button>
            </form>
            {tab === 'announcement' ? (
              <aside className="panel stack">
                <h2>Người nhận</h2>
                <p>Tất cả khách hàng trên ShopGo có thể đọc bài ngay sau khi đăng.</p>
              </aside>
            ) : (
              <aside className="panel stack">
                <h2 style={{ fontSize: 21 }}>Một vài lưu ý nhỏ</h2>
                <p className="muted">
                  SKU, barcode, mã cửa hàng và voucher cần duy nhất. Sản phẩm mới được mở bán và tạo
                  số dư tồn tại cửa hàng đang chọn.
                </p>
                <div className="info-note">
                  Sau khi thêm sản phẩm, chuyển tài khoản Khách hàng và tìm theo tên để bắt đầu một
                  vòng đơn mới.
                </div>
                <p className="muted">
                  Cửa hàng mới cần có nhân sự được cấp vai trò và khung giờ nhận trước khi vận hành.
                </p>
                <details>
                  <summary className="details-summary">ID tài khoản đang đăng nhập</summary>
                  <p className="token-value">{shop.user?.id}</p>
                </details>
              </aside>
            )}
          </div>
        </div>
      </div>
    </AccessGate>
  );
}
