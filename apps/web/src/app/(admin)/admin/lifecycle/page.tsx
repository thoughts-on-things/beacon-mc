import { redirect } from "next/navigation";

export default function LifecycleRedirect() {
  redirect("/admin/server");
}
