import { handleAdminAction } from "@/lib/admin-action";

export async function POST(request: Request) {
  const roomId = new URL(request.url).searchParams.get("roomId") ?? "";
  return handleAdminAction(request, `/admin/rooms/${roomId}`, async () => {
    throw new Error("Set the bedspace count from the apartment editor so all rooms have the same number.");
  });
}
