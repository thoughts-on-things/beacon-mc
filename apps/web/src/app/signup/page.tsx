import { redirect } from "next/navigation";

type Search = { token?: string; sent?: string; error?: string };

export default async function SignupPage(props: {
  searchParams: Promise<Search>;
}) {
  const sp = await props.searchParams;
  const params = new URLSearchParams();
  if (sp.token) params.set("token", sp.token);
  if (sp.sent) params.set("sent", sp.sent);
  if (sp.error) params.set("error", sp.error);
  redirect(`/join${params.size ? `?${params.toString()}` : ""}`);
}
