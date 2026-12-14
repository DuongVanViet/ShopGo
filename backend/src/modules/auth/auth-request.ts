import { fail } from '../../common/errors';
import { rateLimit } from '../../common/rate-limit';
import { Db } from '../../database/db';

export function accountNotRegistered(identifier: string): never {
  const contact = identifier.includes('@') ? 'Email này' : 'Số điện thoại này';
  fail('ACCOUNT_NOT_REGISTERED', contact + ' chưa được đăng ký trên ShopGo.', 404);
}

// Commit both counters even when the following account lookup rejects the request.
export async function limitAuthRequest(
  db: Db,
  ip: [key: string, maximum: number],
  contact: [key: string, maximum: number],
  message: string,
) {
  const allowed = await db.tx(async (tx) => {
    const byIp = await rateLimit(tx, ip[0], ip[1], 600);
    const byContact = await rateLimit(tx, contact[0], contact[1], 600);
    return byIp && byContact;
  });
  if (!allowed) fail('RATE_LIMITED', message, 429);
}
