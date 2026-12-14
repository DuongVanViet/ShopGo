import { one, Tx } from '../database/db';

export async function rateLimit(tx: Tx, key: string, maximum: number, seconds: number) {
  const row = await one(
    tx,
    `INSERT INTO rate_limits(key,count,resets_at) VALUES($1,1,clock_timestamp()+$2*interval '1 second')
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.resets_at<=clock_timestamp() THEN 1 ELSE rate_limits.count+1 END,
    resets_at=CASE WHEN rate_limits.resets_at<=clock_timestamp() THEN clock_timestamp()+$2*interval '1 second' ELSE rate_limits.resets_at END RETURNING count`,
    [key, seconds],
  );
  return row!.count <= maximum;
}
