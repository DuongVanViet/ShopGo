import type { Env } from '../../config/env';

export function canSendEmail(env: Env) {
  return Boolean(env.RESEND_API_KEY && env.RESET_EMAIL_FROM);
}

export async function sendAuthEmail(
  env: Env,
  message: { id: string; destination: string; subject: string; text: string },
) {
  if (!canSendEmail(env)) throw Error('Email not configured');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
      'Idempotency-Key': message.id,
    },
    body: JSON.stringify({
      from: env.RESET_EMAIL_FROM,
      to: [message.destination],
      subject: message.subject,
      text: message.text,
    }),
  });
  await response.body?.cancel();
  if (!response.ok) throw Error('Email delivery rejected');
}
