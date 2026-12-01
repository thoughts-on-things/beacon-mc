import { redirect } from "next/navigation";
export default async function LifecycleDetailRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/admin/server/activity/${id}`);
}
