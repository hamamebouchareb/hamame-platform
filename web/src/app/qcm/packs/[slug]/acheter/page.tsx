import PackCheckoutClient from "./PackCheckoutClient";

export default async function PackCheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ faculty?: string; orderId?: string; provider?: string }>;
}) {
  const { slug } = await params;
  const { faculty, orderId, provider } = await searchParams;
  return (
    <PackCheckoutClient
      packSlug={slug}
      initialFacultySlug={faculty ?? null}
      returnOrderId={orderId ?? null}
      returnProvider={provider ?? null}
    />
  );
}
