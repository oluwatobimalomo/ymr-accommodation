import { handleAdminAction } from "@/lib/admin-action";
import { deleteLodge } from "@/lib/inventory/lodges";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handleAdminAction(request, `/admin/lodges/${id}`, async (_form, actor) => {
    await deleteLodge(actor, id);
  }, "/admin/lodges");
}
