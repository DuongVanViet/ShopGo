import { useState } from 'react';
import { Mail } from 'lucide-react';
import { ErrorBox } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

export interface EmailChallenge {
  challengeId: string;
  localMailbox: boolean;
}

export function requestEmailCode(email: string, purpose: 'REGISTER' | 'LOGIN') {
  return api<EmailChallenge>('/auth/email-otp/request', {
    method: 'POST',
    body: { email, purpose },
  });
}

export function EmailCodeForm({
  email,
  challenge,
  busy,
  error,
  submitLabel,
  onVerify,
  onResend,
  onEdit,
}: {
  email: string;
  challenge: EmailChallenge;
  busy: boolean;
  error: unknown;
  submitLabel: string;
  onVerify: (code: string) => void;
  onResend: () => void;
  onEdit: () => void;
}) {
  const [code, setCode] = useState('');
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onVerify(code);
      }}
    >
      <p role="status" className="muted">
        {challenge.localMailbox ? (
          'Mã thử có 6 chữ số và có hiệu lực trong 10 phút.'
        ) : (
          <>
            Nếu email <strong>{email}</strong> hợp lệ cho thao tác này, ShopGo sẽ gửi mã 6 số có
            hiệu lực trong 10 phút.
          </>
        )}
      </p>
      {challenge.localMailbox && (
        <div className="info-note" style={{ overflowWrap: 'anywhere' }}>
          Chế độ thử trên máy dùng tệp <code>email-otp-local/{challenge.challengeId}.txt</code>{' '}
          trong thư mục upload của backend.
        </div>
      )}
      <label>
        Mã xác minh email
        <input
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
          required
        />
      </label>
      <ErrorBox error={error} />
      <button className="button wide" disabled={busy}>
        {busy ? 'Đang xử lý…' : submitLabel}
      </button>
      <div className="row">
        <button type="button" className="text-button" disabled={busy} onClick={onEdit}>
          Đổi email
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={onResend}>
          Gửi mã mới
        </button>
      </div>
    </form>
  );
}

export function EmailCodeLogin({
  initialEmail,
  onLogin,
}: {
  initialEmail: string;
  onLogin: (accessToken: string) => Promise<void>;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [challenge, setChallenge] = useState<EmailChallenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function requestCode() {
    const destination = email.trim();
    setBusy(true);
    setError(null);
    try {
      const result = await requestEmailCode(destination, 'LOGIN');
      setEmail(destination);
      setChallenge(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'ACCOUNT_NOT_REGISTERED')
        setChallenge(null);
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function verify(code: string) {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const session = await api<{ accessToken: string }>('/auth/email-otp/login', {
        method: 'POST',
        body: { challengeId: challenge.challengeId, code },
      });
      await onLogin(session.accessToken);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  if (challenge)
    return (
      <EmailCodeForm
        key={challenge.challengeId}
        email={email}
        challenge={challenge}
        busy={busy}
        error={error}
        submitLabel="Đăng nhập bằng mã"
        onVerify={(code) => void verify(code)}
        onResend={() => void requestCode()}
        onEdit={() => {
          setChallenge(null);
          setError(null);
        }}
      />
    );
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void requestCode();
      }}
    >
      <label>
        Email đã đăng ký
        <input
          type="email"
          value={email}
          autoComplete="email"
          required
          maxLength={254}
          disabled={busy}
          onChange={(event) => {
            setEmail(event.target.value);
            setError(null);
          }}
        />
      </label>
      <ErrorBox error={error} />
      <button className="button wide" disabled={busy}>
        <Mail size={17} aria-hidden="true" /> {busy ? 'Đang gửi yêu cầu…' : 'Gửi mã qua email'}
      </button>
    </form>
  );
}
