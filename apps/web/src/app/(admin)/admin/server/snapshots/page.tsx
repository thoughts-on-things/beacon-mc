import { redirect } from "next/navigation";

// Snapshots moved to its own top-level page. Keep this redirect so old
// bookmarks and in-app links to /admin/server/snapshots still land correctly.
export default function ServerSnapshotsRedirect() {
  redirect("/admin/snapshots");
}
