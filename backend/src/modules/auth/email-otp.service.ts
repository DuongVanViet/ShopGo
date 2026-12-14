import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { constantEqual, hash, hmac } from '../../common/crypto';
import { fail } from '../../common/errors';
import { accountNotRegistered, limitAuthRequest } from './auth-request';
import { ENV, Env } from '../../config/env';
import { Db, one, rows, Tx } from '../../database/db';
import { canSendEmail, sendAuthEmail } from './email-delivery';
import { cleanLocalOtp, writeLocalOtp } from './local-otp-mailbox';

export type EmailOtpPurpose = 'REGISTER' | 'LOGIN';
export interface EmailVerification {
  challengeId: string;
  code: string;
}

interface PendingEmail {
  id: string;
  email: string;
  channel: 'email' | 'local';
  purpose: EmailOtpPurpose;
}

@Injectable()
export class EmailOtpService {
  private nextMailboxCleanup = 0;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private get channel() {
    if (canSendEmail(this.env)) return 'email';
    if (this.env.NODE_ENV !== 'production' && this.env.EMAIL_OTP_LOCAL === 'true') return 'local';
    return null;
  }

  get requiresRegistration() {
    return this.env.NODE_ENV === 'production' || this.channel !== null;
  }

  get canRegisterWithEmail() {
    return !this.requiresRegistration || this.channel !== null;
  }

  private code(id: string, purpose: EmailOtpPurpose) {
    const digest = hmac(this.env.AUTH_SECRET, `email-otp:v1:${purpose}:${id}`);
    return String(parseInt(digest.slice(0, 12), 16) % 1000000).padStart(6, '0');
  }

  async request(email: string, purpose: EmailOtpPurpose, ip: string) {
    const channel = this.channel;
    const challengeId = randomUUID();
    await limitAuthRequest(
      this.db,
      ['email-otp-ip:' + hash(ip), 20],
      [`email-otp:${purpose}:${hash(email)}`, 3],
      'Bạn đã yêu cầu mã nhiều lần. Vui lòng thử lại sau 10 phút.',
    );
    await this.db.tx(async (tx) => {
      const user = await one<{ id: string; status: string }>(
        tx,
        'SELECT id,status FROM users WHERE email_normalized=$1 FOR SHARE',
        [email],
      );
      if (purpose === 'LOGIN' && !user) accountNotRegistered(email);
      if (!channel) fail('EMAIL_OTP_UNAVAILABLE', 'ShopGo chưa bật kênh gửi mã qua email.', 503);
      if (purpose === 'REGISTER' && user) return;
      if (purpose === 'LOGIN' && user?.status !== 'ACTIVE')
        fail('ACCOUNT_UNAVAILABLE', 'Tài khoản hiện không thể đăng nhập.', 403);
      await tx.query(
        `INSERT INTO auth_email_challenges(id,email,purpose,user_id,channel,expires_at)
         VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '10 minutes')
         ON CONFLICT(email,purpose) DO UPDATE SET id=EXCLUDED.id,user_id=EXCLUDED.user_id,
         channel=EXCLUDED.channel,expires_at=EXCLUDED.expires_at,attempts=0,next_delivery_at=now(),delivered_at=NULL`,
        [challengeId, email, purpose, user?.id ?? null, channel],
      );
    });
    return { challengeId, localMailbox: channel === 'local' };
  }

  async consume(tx: Tx, purpose: EmailOtpPurpose, verification: EmailVerification, email?: string) {
    const { challengeId, code } = verification;
    const challenge = await one<{ id: string; email: string; user_id: string | null }>(
      tx,
      `SELECT id,email,user_id FROM auth_email_challenges WHERE id=$1 AND purpose=$2
       AND ($3::text IS NULL OR email=$3) AND expires_at>clock_timestamp() AND attempts<5 FOR UPDATE`,
      [challengeId, purpose, email ?? null],
    );
    if (!challenge) return null;
    if (!constantEqual(this.code(challengeId, purpose), code)) {
      await tx.query('UPDATE auth_email_challenges SET attempts=attempts+1 WHERE id=$1', [
        challengeId,
      ]);
      return null;
    }
    await tx.query('DELETE FROM auth_email_challenges WHERE id=$1', [challengeId]);
    return challenge;
  }

  async deliverPending() {
    const mailbox = join(this.env.UPLOAD_DIR, 'email-otp-local');
    if (this.env.EMAIL_OTP_LOCAL === 'true' && Date.now() >= this.nextMailboxCleanup) {
      this.nextMailboxCleanup = Date.now() + 600000;
      await cleanLocalOtp(mailbox).catch(() => {
        console.warn(JSON.stringify({ job: 'email-otp', status: 'local-mailbox-cleanup-failed' }));
      });
    }
    await this.db.pool.query('DELETE FROM auth_email_challenges WHERE expires_at<=now()');
    const pending = await rows<PendingEmail>(
      this.db.pool,
      `WITH due AS (
         SELECT id FROM auth_email_challenges WHERE delivered_at IS NULL AND attempts<5
         AND next_delivery_at<=now() AND expires_at>now()
         ORDER BY next_delivery_at LIMIT 8 FOR UPDATE SKIP LOCKED
       ) UPDATE auth_email_challenges c SET next_delivery_at=now()+interval '45 seconds'
         FROM due WHERE c.id=due.id RETURNING c.id,c.email,c.channel,c.purpose`,
    );
    await Promise.all(
      pending.map(async ({ id, email, purpose, channel }) => {
        try {
          const code = this.code(id, purpose);
          if (channel === 'email') {
            const action = purpose === 'REGISTER' ? 'xác minh đăng ký' : 'đăng nhập';
            await sendAuthEmail(this.env, {
              id,
              destination: email,
              subject: `Mã ${action} ShopGo`,
              text: `Mã ${action} ShopGo của bạn là ${code}. Mã có hiệu lực 10 phút.`,
            });
          } else {
            if (this.env.NODE_ENV === 'production' || this.env.EMAIL_OTP_LOCAL !== 'true')
              throw Error('Local email OTP is disabled');
            await writeLocalOtp(mailbox, id, code);
          }
          await this.db.pool.query(
            'UPDATE auth_email_challenges SET delivered_at=now() WHERE id=$1',
            [id],
          );
        } catch {
          console.warn(
            JSON.stringify({ job: 'email-otp', status: 'delivery-retry', challengeId: id }),
          );
        }
      }),
    );
  }
}
