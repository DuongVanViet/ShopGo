import { OrdersView } from '@/features/orders/orders-view';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const completed = (await searchParams).status === 'COMPLETED';
  return <OrdersView key={String(completed)} initialStatus={completed ? 'COMPLETED' : ''} />;
}
