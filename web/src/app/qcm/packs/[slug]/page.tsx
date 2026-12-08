import PackDetailClient from "./PackDetailClient";

export default async function PackDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PackDetailClient packKey={slug} />;
}
