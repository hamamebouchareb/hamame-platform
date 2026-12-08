import PackDetailClient from "./PackDetailClient";

export default async function PackDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ faculty?: string; tab?: string }>;
}) {
  const { slug } = await params;
  const { faculty, tab } = await searchParams;
  return (
    <PackDetailClient
      packKey={slug}
      initialFacultySlug={faculty ?? null}
      initialResTab={tab === "externat_program" ? "externat_program" : "annales"}
    />
  );
}
