import { NotificationCenter } from '@/features/notifications/notification-center';

export const metadata = { title: 'Thông báo' };

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ muc?: string | string[] }>;
}) {
  const { muc } = await searchParams;
  const category = muc === 'tin-tuc' ? 'news' : muc === 'theo-doi' ? 'tracking' : 'updates';
  return <NotificationCenter category={category} />;
}
