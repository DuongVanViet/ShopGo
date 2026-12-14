import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Db, one, rows } from '../../database/db';
import { ENV, Env } from '../../config/env';
import { constantEqual, hash, hmac } from '../../common/crypto';
import { fail } from '../../common/errors';
import { audit } from '../../common/events';
import { AuthService } from './auth.service';
import { hashPassword } from './password';
import { canSendEmail, sendAuthEmail } from './email-delivery';
import { cleanLocalOtp, writeLocalOtp } from './local-otp-mailbox';
import { accountNotRegistered, limitAuthRequest } from './auth-request';

interface Delivery {
  id: string;
  destination: string;
}

@Injectable()
export class PasswordRecoveryService {
  private nextMailboxCleanup = 0;
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  private isLocal() {
    return this.env.NODE_ENV !== 'production' && this.env.OTP_MODE === 'local';
  }

  private deliveryChannel(email: boolean) {
    if (email && (this.env.RESET_EMAIL_FROM || this.env.RESEND_API_KEY)) {
      return canSendEmail(this.env) ? 'email' : null;
    }
    if (this.isLocal()) return 'local';
    if (
      !email &&
      this.env.TWILIO_ACCOUNT_SID &&
      this.env.TWILIO_AUTH_TOKEN &&
      this.env.RESET_SMS_FROM
    )
      return 'sms';
    return null;
  }

  private code(id: string) {
    // The random challenge ID can be public. Only the server can derive its six-digit code.
    const digest = hmac(this.env.AUTH_SECRET, 'password-recovery:v1:' + id);
    return String(parseInt(digest.slice(0, 12), 16) % 1000000).padStart(6, '0');
  }

  async request(destination: string, ip: string) {
    const email = destination.includes('@');
    const channel = this.deliveryChannel(email);
    const id = randomUUID();
    await limitAuthRequest(
      this.db,
      ['reset-ip:' + hash(ip), 20],
      ['reset-contact:' + hash(destination), 3],
      'Bạn đã yêu cầu mã nhiều lần. Vui lòng thử lại sau 10 phút.',
    );
    await this.db.tx(async (tx) => {
      const user = await one(
        tx,
        'SELECT id,status,password_hash IS NOT NULL AS has_password FROM users WHERE email_normalized=$1 OR phone_normalized=$1 FOR SHARE',
        [destination],
      );
      if (!user) accountNotRegistered(destination);
      if (user.status !== 'ACTIVE' || !user.has_password)
        fail('RECOVERY_NOT_ALLOWED', 'Tài khoản này hiện không thể đặt lại mật khẩu.', 403);
      if (!channel)
        fail(
          'RECOVERY_UNAVAILABLE',
          email ? 'Kênh gửi email chưa được cấu hình.' : 'Kênh gửi SMS chưa được cấu hình.',
          503,
        );
      await tx.query(
        `INSERT INTO password_recovery(user_id,id,destination,expires_at)
        VALUES($1,$2,$3,clock_timestamp()+interval '10 minutes')
        ON CONFLICT(user_id) DO UPDATE SET id=EXCLUDED.id,destination=EXCLUDED.destination,
          expires_at=EXCLUDED.expires_at,attempts=0,delivered_at=NULL,next_delivery_at=now()`,
        [user.id, id, destination],
      );
    });
    return { challengeId: id, localMailbox: channel === 'local' };
  }

  async confirm(id: string, code: string, password: string, ip: string, requestId: string) {
    const allowed = await this.db.tx((tx) =>
      this.auth.rate(tx, 'reset-verify-ip:' + hash(ip), 40, 600),
    );
    if (!allowed) fail('RATE_LIMITED', 'Bạn đã thử nhiều lần. Vui lòng thử lại sau 10 phút.', 429);
    const valid = await this.db.tx(async (tx) => {
      const current = await one<{ user_id: string }>(
        tx,
        `SELECT r.user_id FROM password_recovery r JOIN users u ON u.id=r.user_id
        WHERE r.id=$1 AND r.expires_at>clock_timestamp() AND r.attempts<5 AND u.status='ACTIVE'
        AND (u.email_normalized=r.destination OR u.phone_normalized=r.destination) FOR UPDATE OF u,r`,
        [id],
      );
      if (!current) return false;
      if (!constantEqual(this.code(id), code)) {
        await tx.query('UPDATE password_recovery SET attempts=attempts+1 WHERE id=$1', [id]);
        return false;
      }
      await tx.query('UPDATE users SET password_hash=$2,updated_at=clock_timestamp() WHERE id=$1', [
        current.user_id,
        await hashPassword(password),
      ]);
      await tx.query(
        'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL',
        [current.user_id],
      );
      await audit(
        tx,
        current.user_id,
        'auth.password.recovered',
        'user',
        current.user_id,
        requestId,
      );
      return true;
    });
    if (!valid)
      fail(
        'INVALID_RESET_CODE',
        'Mã không đúng, đã hết hạn hoặc đã được sử dụng. Bạn có thể yêu cầu mã mới.',
        400,
      );
    return { passwordReset: true };
  }

  async deliverPending() {
    await this.db.pool.query('DELETE FROM password_recovery WHERE expires_at<=now()');
    if (this.isLocal() && Date.now() >= this.nextMailboxCleanup) {
      this.nextMailboxCleanup = Date.now() + 600000;
      await this.cleanLocalMailbox();
    }
    const batch = await rows<Delivery>(
      this.db.pool,
      `WITH due AS (
      SELECT id FROM password_recovery WHERE delivered_at IS NULL AND attempts<5 AND next_delivery_at<=now() AND expires_at>now()
      ORDER BY next_delivery_at LIMIT 8 FOR UPDATE SKIP LOCKED
    ) UPDATE password_recovery r SET next_delivery_at=now()+interval '45 seconds' FROM due
      WHERE r.id=due.id RETURNING r.id,r.destination`,
    );
    await Promise.all(
      batch.map(async (item) => {
        try {
          await this.deliver(item);
          await this.db.pool.query('UPDATE password_recovery SET delivered_at=now() WHERE id=$1', [
            item.id,
          ]);
        } catch {
          console.warn(
            JSON.stringify({
              job: 'password-recovery',
              status: 'delivery-retry',
              challengeId: item.id,
            }),
          );
        }
      }),
    );
  }

  private async cleanLocalMailbox() {
    const directory = join(this.env.UPLOAD_DIR, 'password-reset-local');
    try {
      await cleanLocalOtp(directory);
    } catch {
      console.warn(
        JSON.stringify({ job: 'password-recovery', status: 'local-mailbox-cleanup-failed' }),
      );
    }
  }

  private async deliver({ id, destination }: Delivery) {
    const channel = this.deliveryChannel(destination.includes('@'));
    if (!channel) throw Error('Recovery delivery channel not configured');
    const code = this.code(id);
    if (channel === 'local') {
      await writeLocalOtp(join(this.env.UPLOAD_DIR, 'password-reset-local'), id, code);
      return;
    }
    const text = `Mã đặt lại mật khẩu ShopGo của bạn là ${code}. Mã có hiệu lực 10 phút.`;
    if (channel === 'email') {
      return sendAuthEmail(this.env, {
        id,
        destination,
        subject: 'Mã đặt lại mật khẩu ShopGo',
        text,
      });
    }
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: secret, RESET_SMS_FROM: from } = this.env;
    if (!sid || !secret || !from) throw Error('SMS not configured');
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + secret).toString('base64') },
        body: new URLSearchParams({ From: from, To: destination, Body: text }),
      },
    );
    await response.body?.cancel();
    if (!response.ok) throw Error('Delivery rejected');
  }
}
