import { OfferDetail } from '@/features/catalog/offer-detail';
export default async function Page({
  params,
}: {
  params: Promise<{ storeId: string; skuId: string }>;
}) {
  const { storeId, skuId } = await params;
  return <OfferDetail storeId={storeId} skuId={skuId} />;
}
