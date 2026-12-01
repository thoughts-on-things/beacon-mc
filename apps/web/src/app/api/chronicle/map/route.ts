import { readChronicleMapImage } from "@/lib/chronicle-map";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

export async function GET() {
  const me = await getCurrentUser();
  if (!me || me.profile.status !== "approved") {
    return new Response("Not found", { status: 404 });
  }
  const image = await readChronicleMapImage();
  if (!image) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(image), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=300",
    },
  });
}
