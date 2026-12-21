import { requireUser } from "@/lib/server/auth";
import { db, serializable } from "@/lib/server/db";
import { handle, HttpError } from "@/lib/server/http";
import { loadFile,removeFile } from "@/lib/server/storage";
export const runtime = "nodejs";
export const GET = handle(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const user = await requireUser(request);
    const { id } = await context.params;
    const document = await db.document.findUnique({
      where: { id },
      include: { order: true },
    });
    if (
      !document ||
      (user.role !== "ADMIN" &&
        document.ownerId !== user.id &&
        document.order?.userId !== user.id) ||
      (user.role!=='ADMIN'&&document?.kind==='PROVIDER_FEEDBACK'&&!document.publishedAt)||
      (user.role!=='ADMIN'&&document?.kind==='DELIVERABLE'&&(!document.publishedAt||document.order?.status!=='COMPLETED'))
    )
      throw new HttpError(404, "Document introuvable");
    const bytes = await loadFile(document.storageKey);
    const inline=new URL(request.url).searchParams.get("preview")==="1"&&["application/pdf","image/jpeg","image/png"].includes(document.mimeType);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": document.mimeType,
        "Content-Length": String(bytes.length),
        "Content-Disposition": `${inline?"inline":"attachment"}; filename="document"; filename*=UTF-8''${encodeURIComponent(document.fileName)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": inline ? "default-src 'none'; frame-ancestors 'self'" : "default-src 'none'; sandbox",
      },
    });
  },
);
export const DELETE=handle(async(request:Request,context:{params:Promise<{id:string}>})=>{
 const admin=await requireUser(request,true),{id}=await context.params;
 const key=await serializable(async tx=>{
  const document=await tx.document.findUnique({where:{id}});
  if(!document||document.kind!=='DELIVERABLE')throw new HttpError(404,'Livrable introuvable.');
  if(document.publishedAt)throw new HttpError(409,'Un livrable déjà partagé reste dans l’historique.');
  await tx.document.delete({where:{id}});
  await tx.auditLog.create({data:{actorId:admin.id,action:'ORDER_DELIVERABLE_REMOVE',targetId:document.orderId||id,details:{documentId:id}}});return document.storageKey;
 });
 await removeFile(key);return new Response(null,{status:204});
});
