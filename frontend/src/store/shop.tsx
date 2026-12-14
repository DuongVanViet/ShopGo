'use client';
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, ApiError, messageOf } from '@/lib/api';
import { isCustomerUser } from '@/lib/access';
import type { Cart, Store, User } from '@/types';
import { ensureTab, sessionKey } from './tab-session';

const STORE_SELECTION_KEY = 'shopgo-customer-store-v2';
const RECENT_STORE_KEY = 'shopgo-recent-store';

interface ShopContext {
  stores: Store[];
  store: Store | null;
  recentStore: Store | null;
  setStore: (store: Store | null) => void;
  openStore: (id: string) => Promise<boolean>;
  token: string | null;
  user: User | null;
  login: (token: string) => Promise<User>;
  updateUser: (user: User) => void;
  logout: () => Promise<void>;
  cart: Cart | null;
  voucherCode: string;
  setVoucherCode: (code: string) => void;
  cartError: unknown;
  refreshCart: () => Promise<Cart | null>;
  addOneToCart: (storeId: string, skuId: string) => Promise<boolean>;
  authOpen: boolean;
  openAuth: () => void;
  openDemoAuth: () => void;
  closeAuth: () => void;
  notice: (text: string, error?: boolean) => void;
  toast: { text: string; error: boolean } | null;
}
const Context = createContext<ShopContext | null>(null);
export function ShopProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const publicPage =
    ['/', '/login', '/register', '/quen-mat-khau', '/huong-dan'].includes(path) ||
    path.startsWith('/cua-hang/');
  const [stores, setStores] = useState<Store[]>([]),
    [store, setSelectedStore] = useState<Store | null>(null),
    [recentStore, setRecentStore] = useState<Store | null>(null);
  const [token, setToken] = useState<string | null>(null),
    [user, setUser] = useState<User | null>(null),
    [cart, setCart] = useState<Cart | null>(null);
  const [authOpen, setAuthOpen] = useState(false),
    [toast, setToast] = useState<ShopContext['toast']>(null);
  const [cartError, setCartError] = useState<unknown>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    generation = useRef(0);
  const currentToken = useRef<string | null>(null);
  const storeSelection = useRef(0);
  const currentStoreId = useRef<string | undefined>(undefined);
  const authVersion = useRef(0);
  const [phase, setPhase] = useState<'starting' | 'restoring' | 'ready' | 'failed'>('starting');
  const [restoreAttempt, retryRestore] = useState(0);
  const identity = user?.id ?? 'guest';
  const storeId = store?.id;
  const voucherIdentity = `${user?.id}:${storeId}`;
  const [voucher, setVoucher] = useState({ identity: '', code: '' });
  const notice = useCallback((text: string, error = false) => {
    clearTimeout(toastTimer.current);
    setToast({ text, error });
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  }, []);
  const commitStore = useCallback((nextStore: Store | null) => {
    if (currentStoreId.current !== nextStore?.id) {
      setVoucher({ identity: '', code: '' });
      currentStoreId.current = nextStore?.id;
      generation.current++;
      setCart(null);
      setCartError(null);
    }
    setSelectedStore(nextStore);
  }, []);
  useEffect(() => {
    if (phase !== 'ready') return;
    const activeKey = STORE_SELECTION_KEY + ':' + identity;
    const recentKey = RECENT_STORE_KEY + ':' + identity;
    const activeId = sessionStorage.getItem(activeKey);
    const recentId =
      localStorage.getItem(recentKey) ??
      activeId ??
      (!user
        ? (localStorage.getItem(RECENT_STORE_KEY) ?? localStorage.getItem(STORE_SELECTION_KEY))
        : null);
    const selection = storeSelection.current;
    const controller = new AbortController();
    if (user && !isCustomerUser(user)) {
      const owned = user.ownedStores ?? [];
      const ids = new Set(user.memberships.map((m) => m.storeId));
      if (user.isAdmin && activeId) ids.add(activeId);
      setStores(owned);
      commitStore((activeId ? owned.find((s) => s.id === activeId) : owned[0]) ?? null);
      void Promise.all(
        Array.from(ids, (id) =>
          api<Store>(`/stores/${id}`, { signal: controller.signal }).catch(() =>
            owned.find((s) => s.id === id),
          ),
        ),
      ).then((results) => {
        if (controller.signal.aborted || selection !== storeSelection.current) return;
        const assigned = results.filter((s): s is Store => !!s);
        const all = [...owned.filter((s) => !assigned.some((a) => a.id === s.id)), ...assigned];
        setStores(all);
        commitStore(all.find((s) => s.id === activeId) ?? owned[0] ?? assigned[0] ?? null);
      });
      return () => controller.abort();
    }
    for (const id of new Set([activeId, recentId])) {
      if (!id) continue;
      void api<Store>(`/stores/${encodeURIComponent(id)}`, { signal: controller.signal })
        .then((restored) => {
          if (controller.signal.aborted) return;
          if (id === activeId && storeSelection.current === selection) commitStore(restored);
          if (id === recentId && storeSelection.current === selection) {
            setRecentStore(restored);
            localStorage.setItem(recentKey, id);
          }
        })
        .catch((error) => {
          if (controller.signal.aborted || !(error instanceof ApiError) || error.status !== 404)
            return;
          if (sessionStorage.getItem(activeKey) === id) sessionStorage.removeItem(activeKey);
          if (localStorage.getItem(recentKey) === id) localStorage.removeItem(recentKey);
        });
    }
    return () => {
      controller.abort();
    };
  }, [commitStore, identity, phase, user]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const refreshCart = useCallback(async () => {
    if (currentStoreId.current !== storeId || currentToken.current !== token) return null;
    const sequence = ++generation.current;
    if (!token || !storeId) {
      setCart(null);
      setCartError(null);
      return null;
    }
    try {
      const result = await api<Cart>(`/cart?storeId=${storeId}`, { token });
      if (generation.current === sequence) {
        setCart(result);
        setCartError(null);
      }
      return currentStoreId.current === storeId && currentToken.current === token ? result : null;
    } catch (error) {
      if (generation.current === sequence) setCartError(error);
      throw error;
    }
  }, [token, storeId]);
  useEffect(() => {
    setCart(null);
    void refreshCart().catch(() => {});
    return () => {
      generation.current++;
    };
  }, [refreshCart]);
  useEffect(() => {
    if (!isCustomerUser(user) || !storeId) return;
    const refreshVisibleCart = () => {
      if (document.visibilityState === 'visible') void refreshCart().catch(() => {});
    };
    const timer = setInterval(refreshVisibleCart, 30000);
    document.addEventListener('visibilitychange', refreshVisibleCart);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisibleCart);
    };
  }, [user, storeId, refreshCart]);
  const clearSession = useCallback(() => {
    authVersion.current++;
    sessionStorage.removeItem(sessionKey);
    storeSelection.current++;
    currentToken.current = null;
    setVoucher({ identity: '', code: '' });
    setToken(null);
    setUser(null);
    setStores([]);
    setRecentStore(null);
    commitStore(null);
    setPhase('ready');
    generation.current++;
  }, [commitStore]);
  useEffect(() => {
    const expire = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== currentToken.current) return;
      clearSession();
      notice('Phiên đã hết hạn. Vui lòng đăng nhập lại.', true);
      setAuthOpen(false);
      router.push('/login');
    };
    window.addEventListener('shopgo:session-expired', expire);
    return () => window.removeEventListener('shopgo:session-expired', expire);
  }, [clearSession, notice, router]);
  const activate = useCallback(
    (accessToken: string, me: User) => {
      currentToken.current = accessToken;
      storeSelection.current++;
      generation.current++;
      setVoucher({ identity: '', code: '' });
      setCart(null);
      setStores([]);
      setRecentStore(null);
      commitStore(null);
      setUser(me);
      setToken(accessToken);
      setPhase('ready');
      setAuthOpen(false);
    },
    [commitStore],
  );
  useEffect(() => {
    const controller = new AbortController();
    const version = authVersion.current;
    const active = () => !controller.signal.aborted && authVersion.current === version;
    async function restore() {
      if (!active()) return;
      const stored = sessionStorage.getItem(sessionKey);
      if (!stored) {
        setPhase('ready');
        return;
      }
      setPhase('restoring');
      try {
        const me = await api<User>('/me', { token: stored, signal: controller.signal });
        if (active()) activate(stored, me);
      } catch (error) {
        if (!active()) return;
        if (error instanceof ApiError && error.status === 401) {
          clearSession();
          notice('Phiên đã hết hạn. Vui lòng đăng nhập lại.', true);
        } else setPhase('failed');
      }
    }
    void ensureTab()
      .then(restore)
      .catch(() => {
        if (active()) setPhase('failed');
      });
    return () => controller.abort();
  }, [restoreAttempt, activate, clearSession, notice]);
  async function login(accessToken: string) {
    const version = ++authVersion.current;
    await ensureTab();
    const me = await api<User>('/me', { token: accessToken });
    if (version !== authVersion.current) throw new Error('Phiên đăng nhập đã thay đổi.');
    sessionStorage.setItem(sessionKey, accessToken);
    if (
      !user &&
      store &&
      isCustomerUser(me) &&
      !sessionStorage.getItem(STORE_SELECTION_KEY + ':' + me.id)
    )
      sessionStorage.setItem(STORE_SELECTION_KEY + ':' + me.id, store.id);
    activate(accessToken, me);
    notice(`Xin chào, ${me.displayName}!`);
    return me;
  }
  async function logout() {
    const previous = currentToken.current;
    clearSession();
    if (previous) await api('/auth/logout', { method: 'POST', token: previous, keepalive: true });
  }
  function updateUser(next: User) {
    setUser((current) =>
      current
        ? {
            ...current,
            ...next,
            ownedStores: next.ownedStores ?? current.ownedStores,
            memberships: next.memberships ?? current.memberships,
          }
        : next,
    );
  }
  function setStore(nextStore: Store | null) {
    storeSelection.current++;
    commitStore(nextStore);
    const key = STORE_SELECTION_KEY + ':' + identity;
    if (nextStore) sessionStorage.setItem(key, nextStore.id);
    else sessionStorage.removeItem(key);
    if (user && !isCustomerUser(user)) return;
    if (nextStore) {
      localStorage.setItem(RECENT_STORE_KEY + ':' + identity, nextStore.id);
      setRecentStore(nextStore);
    }
  }
  async function openStore(id: string) {
    const selection = ++storeSelection.current;
    try {
      const found = await api<Store>(`/stores/${encodeURIComponent(id)}`);
      if (storeSelection.current !== selection) return false;
      setStore(found);
      return true;
    } catch (error) {
      if (storeSelection.current === selection) notice(messageOf(error), true);
      return false;
    }
  }
  async function addOneToCart(targetId: string, skuId: string) {
    if (!token || !isCustomerUser(user)) return false;
    const selection = storeSelection.current;
    const stillCurrent = () =>
      currentToken.current === token && storeSelection.current === selection;
    const [target, basket] = await Promise.all([
      store?.id === targetId ? store : api<Store>(`/stores/${encodeURIComponent(targetId)}`),
      api<Cart>(`/cart?storeId=${encodeURIComponent(targetId)}`, { token }),
    ]);
    if (!stillCurrent() || basket.storeId !== targetId) return false;
    const quantity = (basket.items.find((item) => item.skuId === skuId)?.quantity ?? 0) + 1;
    await api(`/cart/items/${encodeURIComponent(skuId)}`, {
      method: 'PUT',
      token,
      body: { storeId: targetId, quantity, expectedVersion: basket.version },
    });
    if (!stillCurrent()) return false;
    if (currentStoreId.current !== targetId) setStore(target);
    else await refreshCart().catch(() => {});
    return true;
  }
  return (
    <Context.Provider
      value={{
        stores,
        store,
        recentStore,
        setStore,
        openStore,
        token,
        user,
        login,
        updateUser,
        logout,
        cart,
        voucherCode: voucher.identity === voucherIdentity ? voucher.code : '',
        setVoucherCode: (code) =>
          setVoucher({ identity: voucherIdentity, code: code.trim().toUpperCase() }),
        cartError,
        refreshCart,
        addOneToCart,
        authOpen,
        openAuth: () => {
          setAuthOpen(false);
          router.push('/login');
        },
        openDemoAuth: () => {
          if (process.env.NEXT_PUBLIC_DEMO_MODE !== 'false') setAuthOpen(true);
        },
        closeAuth: () => setAuthOpen(false),
        notice,
        toast,
      }}
    >
      {phase === 'failed' ? (
        <main className="container gate" role="alert">
          <h1>Chưa thể khôi phục phiên đăng nhập</h1>
          <p>Kiểm tra kết nối rồi thử lại.</p>
          <button className="button" onClick={() => retryRestore((n) => n + 1)}>
            Thử lại
          </button>
          <button
            className="text-button"
            onClick={() => {
              clearSession();
              router.replace('/login');
            }}
          >
            Đăng nhập lại
          </button>
        </main>
      ) : phase === 'restoring' || (phase === 'starting' && !publicPage) ? (
        <main className="container gate" role="status">
          Đang khôi phục phiên đăng nhập…
        </main>
      ) : (
        <Fragment key={identity}>{children}</Fragment>
      )}
    </Context.Provider>
  );
}
export function useShop() {
  const value = useContext(Context);
  if (!value) throw new Error('Missing ShopProvider');
  return value;
}
