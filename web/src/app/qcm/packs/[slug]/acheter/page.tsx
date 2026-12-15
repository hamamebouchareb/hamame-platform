import PackCheckoutClient from "./PackCheckoutClient";

export default async function PackCheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ faculty?: string; orderId?: string }>;
}) {
  const { slug } = await params;
  const { faculty, orderId } = await searchParams;
  return (
    <PackCheckoutClient
      packSlug={slug}
      initialFacultySlug={faculty ?? null}
      returnOrderId={orderId ?? null}
    />
  );
}
