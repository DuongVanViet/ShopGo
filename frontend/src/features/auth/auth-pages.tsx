'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  LockKeyhole,
  Mail,
  ShoppingBag,
  Store,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useResource } from '@/hooks/use-resource';
import { landingForUser } from '@/lib/access';
import { useShop } from '@/store/shop';
import { ErrorBox, Loading } from '@/components/ui';
import { AddressFields } from '@/components/maps/address-fields';
import type { LocationPin, StoreAddress } from '@/types/location';
import {
  EmailCodeForm,
  EmailCodeLogin,
  requestEmailCode,
  type EmailChallenge,
} from './email-code-form';

const LocationPicker = dynamic(() => import('@/components/maps/location-picker'), {
  ssr: false,
  loading: () => <Loading label="Đang mở bản đồ…" />,
});
const emptyAddress: StoreAddress = { street: '', ward: '', district: '', city: '' };
function PasswordField({
  value,
  onChange,
  creating = false,
  label = 'Mật khẩu',
  invalidDescription,
}: {
  value: string;
  onChange: (value: string) => void;
  creating?: boolean;
  label?: string;
  invalidDescription?: string;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="password-form-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-field">
        <input
          id={id}
          aria-describedby={invalidDescription ?? (creating ? `${id}-hint` : undefined)}
          aria-invalid={invalidDescription ? true : undefined}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={creating ? 'new-password' : 'current-password'}
          minLength={creating ? 12 : 1}
          maxLength={128}
          required
          placeholder={creating ? 'Tạo mật khẩu ít nhất 12 ký tự' : 'Nhập mật khẩu của bạn'}
        />
        <button
          type="button"
          aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
          onClick={() => setVisible((old) => !old)}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {creating && <small id={`${id}-hint`}>Dùng mật khẩu từ 12 đến 128 ký tự.</small>}
    </div>
  );
}
function AuthLayout({ register, children }: { register?: boolean; children: ReactNode }) {
  return (
    <div className="container auth-container">
      <div className="auth-layout">
        <aside className="auth-story">
          <span className="auth-story-icon">
            <ShoppingBag size={32} />
          </span>
          <p className="auth-welcome">
            {register ? (
              <>
                Bắt đầu cùng <br />
                <em>ShopGo.</em>
              </>
            ) : (
              <>
                Rất vui được <br />
                <em>gặp lại bạn.</em>
              </>
            )}
          </p>
          <p>
            {register
              ? 'Mua những món mình cần, hoặc đưa cửa hàng của bạn đến gần khách hàng hơn.'
              : 'Giỏ hàng, cửa hàng và những đơn mua đều đang chờ bạn.'}
          </p>
        </aside>
        <section className="auth-form-panel">{children}</section>
      </div>
    </div>
  );
}
export function LoginPage() {
  const shop = useShop(),
    router = useRouter(),
    initialUser = useRef(shop.user?.id ?? null);
  const [identifier, setIdentifier] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const [emailMode, setEmailMode] = useState(false);
  const errorId = useId();
  const invalidCredentials = error instanceof ApiError && error.code === 'INVALID_CREDENTIALS';
  const missingAccount = error instanceof ApiError && error.code === 'ACCOUNT_NOT_REGISTERED';
  useEffect(() => {
    if (shop.user && shop.user.id !== initialUser.current)
      router.replace(landingForUser(shop.user));
  }, [shop.user, router]);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const session = await api<{ accessToken: string }>('/auth/login', {
        method: 'POST',
        body: { identifier, password },
      });
      const user = await shop.login(session.accessToken);
      setPassword('');
      router.replace(landingForUser(user));
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <h1>Đăng nhập</h1>
      <div className="auth-methods" role="group" aria-label="Phương thức đăng nhập">
        {[
          { email: false, label: 'Dùng mật khẩu', icon: LockKeyhole },
          { email: true, label: 'Đăng nhập bằng mã email', icon: Mail },
        ].map(({ email, label, icon: Icon }) => (
          <button
            type="button"
            key={label}
            disabled={busy}
            aria-pressed={emailMode === email}
            onClick={() => {
              if (emailMode !== email) {
                setPassword('');
                setError(null);
                setEmailMode(email);
              }
            }}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      {emailMode ? (
        <EmailCodeLogin
          initialEmail={identifier.includes('@') ? identifier : ''}
          onLogin={async (token) => {
            const user = await shop.login(token);
            router.replace(landingForUser(user));
          }}
        />
      ) : (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submit();
          }}
        >
          <label>
            Số điện thoại hoặc email
            <input
              name="identifier"
              value={identifier}
              onChange={(event) => {
                setIdentifier(event.target.value);
                if (invalidCredentials || missingAccount) setError(null);
              }}
              autoComplete="username"
              aria-describedby={invalidCredentials || missingAccount ? errorId : undefined}
              aria-invalid={invalidCredentials || missingAccount || undefined}
              placeholder="0901234567 hoặc ban@email.com"
              required
              maxLength={254}
            />
          </label>
          <PasswordField
            value={password}
            invalidDescription={invalidCredentials ? errorId : undefined}
            onChange={(value) => {
              setPassword(value);
              if (invalidCredentials) setError(null);
            }}
          />
          {invalidCredentials || missingAccount ? (
            <div className="error-box auth-credentials-error" id={errorId} role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>
                {missingAccount ? error.message : 'Số điện thoại, email hoặc mật khẩu chưa đúng.'}
              </span>
            </div>
          ) : (
            <ErrorBox error={error} />
          )}
          <Link className="text-button" href="/quen-mat-khau">
            Quên mật khẩu?
          </Link>
          <button className="button wide" disabled={busy}>
            <LockKeyhole size={17} />
            {busy ? 'Đang đăng nhập…' : 'Đăng nhập tài khoản'}
            <ArrowRight size={17} />
          </button>
        </form>
      )}
      <p className="auth-switch">
        Chưa có tài khoản? <Link href="/register">Đăng ký ngay</Link>
      </p>
    </AuthLayout>
  );
}
export function ForgotPasswordPage() {
  const [identifier, setIdentifier] = useState('');
  const [challenge, setChallenge] = useState<{ challengeId: string; localMailbox: boolean } | null>(
    null,
  );
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const byEmail = identifier.includes('@');
  async function requestCode() {
    const destination = identifier.trim();
    setError(null);
    setBusy(true);
    try {
      const result = await api<{ challengeId: string; localMailbox: boolean }>(
        '/auth/password-reset/request',
        { method: 'POST', body: { identifier: destination } },
      );
      setIdentifier(destination);
      setChallenge(result);
      setCode('');
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'ACCOUNT_NOT_REGISTERED') {
        setChallenge(null);
        setCode('');
        setPassword('');
        setRepeat('');
      }
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!challenge) return;
    if (password !== repeat) {
      setError(new Error('Hai mật khẩu chưa khớp.'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api('/auth/password-reset/confirm', {
        method: 'POST',
        body: { challengeId: challenge.challengeId, code, password },
      });
      setPassword('');
      setRepeat('');
      setCode('');
      setDone(true);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <h1>{done ? 'Đã đặt lại mật khẩu' : 'Quên mật khẩu'}</h1>
      {done ? (
        <div className="form-stack">
          <p role="status">Các phiên cũ đã kết thúc. Bạn có thể đăng nhập bằng mật khẩu mới.</p>
          <Link className="button" href="/login">
            Đăng nhập với mật khẩu mới
          </Link>
        </div>
      ) : (
        <>
          <p className="auth-intro muted" aria-live="polite">
            {challenge
              ? challenge.localMailbox
                ? 'Mã xác minh có 6 chữ số và có hiệu lực trong 10 phút.'
                : `Kiểm tra ${byEmail ? 'email' : 'tin nhắn SMS'} để lấy mã 6 chữ số. Mã có hiệu lực trong 10 phút.`
              : 'Nhập email hoặc số điện thoại bạn đã dùng cho tài khoản ShopGo.'}
          </p>
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void (challenge ? confirm() : requestCode());
            }}
          >
            {challenge ? (
              <>
                <p>
                  <strong>{identifier}</strong>{' '}
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => {
                      setChallenge(null);
                      setError(null);
                      setCode('');
                      setPassword('');
                      setRepeat('');
                    }}
                  >
                    Đổi thông tin nhận mã
                  </button>
                </p>
                {challenge.localMailbox && (
                  <div className="info-note" style={{ overflowWrap: 'anywhere' }}>
                    Chế độ thử trên máy. Worker ghi mã vào thư mục <code>password-reset-local</code>{' '}
                    trong thư mục upload của backend, tệp <code>{challenge.challengeId}.txt</code>.
                  </div>
                )}
                <label>
                  Mã xác minh
                  <input
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    required
                  />
                </label>
                <PasswordField
                  label="Mật khẩu mới"
                  value={password}
                  onChange={setPassword}
                  creating
                />
                <label>
                  Nhập lại mật khẩu mới
                  <input
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={128}
                    value={repeat}
                    onChange={(e) => setRepeat(e.target.value)}
                    required
                  />
                </label>
              </>
            ) : (
              <label>
                Số điện thoại hoặc email
                <input
                  value={identifier}
                  autoComplete="username"
                  disabled={busy}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    setError(null);
                  }}
                  maxLength={254}
                  required
                />
              </label>
            )}
            <ErrorBox error={error} />
            <button className="button wide" disabled={busy}>
              {busy
                ? 'Đang xử lý…'
                : challenge
                  ? 'Đặt lại mật khẩu'
                  : byEmail
                    ? 'Gửi mã qua email'
                    : 'Gửi mã xác minh'}
            </button>
            {challenge && (
              <button
                className="text-button"
                type="button"
                disabled={busy}
                onClick={() => void requestCode()}
              >
                Gửi mã mới
              </button>
            )}
          </form>
          <p className="auth-switch">
            <Link href="/login">Quay lại đăng nhập</Link>
          </p>
        </>
      )}
    </AuthLayout>
  );
}

export function RegisterPage() {
  const shop = useShop(),
    router = useRouter();
  const [accountType, setAccountType] = useState<'USER' | 'SELLER'>('USER'),
    [step, setStep] = useState(1),
    [contactMethod, setContactMethod] = useState<'phone' | 'email'>('phone');
  const [name, setName] = useState(''),
    [phone, setPhone] = useState(''),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState('');
  const [address, setAddress] = useState<StoreAddress>(emptyAddress),
    [location, setLocation] = useState<LocationPin | null>(null),
    [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const [emailChallenge, setEmailChallenge] = useState<EmailChallenge | null>(null);
  const needsEmail = accountType === 'SELLER' || contactMethod === 'email';
  const registrationOptions = useResource<{ emailRegistrationAvailable: boolean }>(
    needsEmail ? '/auth/registration-options' : null,
  );
  const emailUnavailable = registrationOptions.data?.emailRegistrationAvailable === false;
  function choose(type: 'USER' | 'SELLER') {
    setAccountType(type);
    setStep(1);
    setError(null);
  }
  async function sendRegistrationCode() {
    const destination = email.trim();
    setBusy(true);
    setError(null);
    try {
      const challenge = await requestEmailCode(destination, 'REGISTER');
      setEmail(destination);
      setEmailChallenge(challenge);
    } catch (failure) {
      setError(failure);
      if (failure instanceof ApiError && failure.code === 'EMAIL_OTP_UNAVAILABLE')
        registrationOptions.refresh();
    } finally {
      setBusy(false);
    }
  }
  async function submit(code?: string) {
    if (emailUnavailable && !code) return;
    if (accountType === 'SELLER' && step === 1) {
      setStep(2);
      setError(null);
      return;
    }
    if (accountType === 'SELLER' && (!location || !confirmed)) {
      setError(new Error('Hãy ghim và xác nhận đúng vị trí cửa hàng trước khi đăng ký.'));
      return;
    }
    const body =
      accountType === 'USER'
        ? {
            accountType,
            name,
            [contactMethod]: contactMethod === 'phone' ? phone : email,
            password,
          }
        : {
            accountType,
            storeName: name,
            phone,
            email,
            password,
            address,
            location: { ...location, confirmed: true },
          };
    setBusy(true);
    setError(null);
    try {
      const emailVerification =
        emailChallenge && code ? { challengeId: emailChallenge.challengeId, code } : undefined;
      const result = await api<{ accessToken: string }>('/auth/register', {
        method: 'POST',
        body: { ...body, emailVerification },
      });
      const user = await shop.login(result.accessToken);
      setPassword('');
      shop.notice(
        accountType === 'SELLER'
          ? 'Đã tạo tài khoản và lưu vị trí cửa hàng.'
          : 'Tài khoản của bạn đã sẵn sàng.',
      );
      router.replace(landingForUser(user));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'EMAIL_OTP_REQUIRED') {
        await sendRegistrationCode();
      } else {
        setError(error);
      }
    } finally {
      setBusy(false);
    }
  }
  if (emailChallenge)
    return (
      <AuthLayout register>
        <h1>Xác minh email</h1>
        <EmailCodeForm
          key={emailChallenge.challengeId}
          email={email}
          challenge={emailChallenge}
          busy={busy}
          error={error}
          submitLabel="Xác minh và tạo tài khoản"
          onVerify={(code) => void submit(code)}
          onResend={() => void sendRegistrationCode()}
          onEdit={() => {
            setEmailChallenge(null);
            setStep(1);
            setError(null);
          }}
        />
      </AuthLayout>
    );
  return (
    <AuthLayout register>
      <p className="eyebrow">CHÀO BẠN ĐẾN VỚI SHOPGO</p>
      <h1>{step === 2 ? 'Cửa hàng của bạn ở đâu?' : 'Tạo tài khoản'}</h1>
      <p className="muted auth-intro">
        {step === 2
          ? 'Điền địa chỉ cụ thể, sau đó kiểm tra ghim trên bản đồ.'
          : 'Chọn cách bạn muốn đồng hành cùng ShopGo.'}
      </p>
      {step === 1 && (
        <div className="info-note">
          Biểu mẫu này chỉ dành cho khách hàng hoặc chủ cửa hàng. Tài khoản nhân viên phải do
          Manager/Admin của cửa hàng cấp.
        </div>
      )}
      <div className="account-types" aria-label="Loại tài khoản">
        <button
          type="button"
          className={accountType === 'USER' ? 'selected' : ''}
          aria-pressed={accountType === 'USER'}
          disabled={busy}
          onClick={() => choose('USER')}
        >
          <ShoppingBag size={21} />
          <strong>Khách hàng</strong>
          <small>Mua sắm cho mình</small>
        </button>
        <button
          type="button"
          className={accountType === 'SELLER' ? 'selected' : ''}
          aria-pressed={accountType === 'SELLER'}
          disabled={busy}
          onClick={() => choose('SELLER')}
        >
          <Store size={21} />
          <strong>Người bán / cửa hàng</strong>
          <small>Mở cửa hàng trên ShopGo</small>
        </button>
      </div>
      {emailUnavailable && (
        <div className="warning-note" role="status">
          <p>
            {accountType === 'SELLER'
              ? 'Đăng ký cửa hàng tạm thời gián đoạn vì ShopGo chưa thể gửi mã xác minh qua email.'
              : 'ShopGo chưa thể gửi mã xác minh qua email. Bạn có thể đăng ký bằng số điện thoại.'}
          </p>
          <button
            className="text-button"
            type="button"
            disabled={registrationOptions.loading}
            onClick={() => {
              setError(null);
              registrationOptions.refresh();
            }}
          >
            {registrationOptions.loading ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
          </button>
        </div>
      )}
      {accountType === 'SELLER' && (
        <div className="registration-steps">
          <span className={step === 1 ? 'active' : ''}>
            <b>{step === 2 ? <Check size={12} /> : '1'}</b>Thông tin cơ bản
          </span>
          <i />
          <span className={step === 2 ? 'active' : ''}>
            <b>2</b>Địa chỉ & vị trí
          </span>
        </div>
      )}
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void submit();
        }}
      >
        {step === 1 && (
          <>
            <label>
              {accountType === 'SELLER' ? 'Tên cửa hàng' : 'Họ và tên'}
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete={accountType === 'SELLER' ? 'organization' : 'name'}
                required
                minLength={2}
                maxLength={200}
                placeholder={
                  accountType === 'SELLER' ? 'Tên quán / cửa hàng của bạn' : 'Tên của bạn'
                }
              />
            </label>
            {accountType === 'USER' && (
              <div className="contact-method">
                <button
                  type="button"
                  className={contactMethod === 'phone' ? 'active' : ''}
                  onClick={() => setContactMethod('phone')}
                >
                  Dùng số điện thoại
                </button>
                <button
                  type="button"
                  className={contactMethod === 'email' ? 'active' : ''}
                  onClick={() => setContactMethod('email')}
                >
                  Dùng email
                </button>
              </div>
            )}
            {(accountType === 'SELLER' || contactMethod === 'phone') && (
              <label>
                Số điện thoại
                <input
                  type="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  autoComplete="tel"
                  required
                  maxLength={40}
                  placeholder="0901234567"
                />
              </label>
            )}
            {(accountType === 'SELLER' || contactMethod === 'email') && (
              <label>
                Email
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  required
                  maxLength={254}
                  placeholder="ban@email.com"
                />
              </label>
            )}
            <PasswordField value={password} onChange={setPassword} creating />
          </>
        )}
        {step === 2 && (
          <>
            <div className="info-note">
              <strong>{name}</strong>
              <p>
                {phone} · {email}
              </p>
            </div>
            <AddressFields
              value={address}
              onChange={(value) => {
                setAddress(value);
                setConfirmed(false);
              }}
            />
            <LocationPicker
              value={location}
              onChange={(value) => {
                setLocation(value);
                setConfirmed(false);
              }}
            />
            <label className="location-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                required
                disabled={!location}
              />
              Tôi đã kiểm tra ghim nằm đúng vị trí cửa hàng thực tế.
            </label>
          </>
        )}
        <ErrorBox error={error} />
        <button
          className="button wide"
          disabled={
            busy ||
            emailUnavailable ||
            registrationOptions.loading ||
            (step === 2 && (!location || !confirmed))
          }
        >
          {busy
            ? 'Đang tạo tài khoản…'
            : accountType === 'SELLER' && step === 1
              ? 'Tiếp tục: địa chỉ & bản đồ'
              : accountType === 'SELLER'
                ? 'Tạo tài khoản cửa hàng'
                : 'Đăng ký tài khoản'}
          <ArrowRight size={17} />
        </button>
        {step === 2 && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              setStep(1);
              setError(null);
            }}
          >
            <ArrowLeft size={15} />
            Sửa thông tin cơ bản
          </button>
        )}
      </form>
      <p className="auth-switch">
        Đã có tài khoản? <Link href="/login">Đăng nhập</Link>
      </p>
    </AuthLayout>
  );
}
