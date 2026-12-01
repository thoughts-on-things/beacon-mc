import { redirect } from "next/navigation";
export default function ServerSettingsRedirect() {
  redirect("/admin/server/loadouts");
}
