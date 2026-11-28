import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, requireApiUser, validationFailure } from "@/lib/api/server";

const acceptedTypes = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);

export async function GET(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const conversationId = new URL(request.url).searchParams.get("conversationId");
  if (!conversationId || !z.uuid().safeParse(conversationId).success) return validationFailure();
  const { data, error } = await context.supabase.from("messages").select("id,conversation_id,sender_id,body,created_at,message_attachments(file_name,storage_path)").eq("conversation_id", conversationId).order("created_at");
  if (error) return databaseFailure();
  const messages = await Promise.all((data ?? []).map(async (message) => {
    const attachments = await Promise.all((message.message_attachments ?? []).map(async (attachment) => {
      const { data: signed, error: signedError } = await context.supabase.storage.from("message-attachments").createSignedUrl(attachment.storage_path, 15 * 60);
      return { ...attachment, signed_url: signedError ? "" : signed.signedUrl };
    }));
    return { ...message, attachments };
  }));
  return apiSuccess({ messages });
}

export async function POST(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  let form: FormData;
  try { form = await request.formData(); } catch { return apiFailure("No pudimos leer el mensaje.", 400, "INVALID_FORM"); }
  const conversationId = String(form.get("conversationId") ?? "");
  const body = String(form.get("body") ?? "").trim();
  const files = form.getAll("files").filter((item): item is File => item instanceof File && item.size > 0);
  if (!z.uuid().safeParse(conversationId).success || body.length > 4000 || (!body && files.length === 0)) return validationFailure();
  if (files.length > 3 || files.some((file) => file.size > 5 * 1024 * 1024 || !acceptedTypes.has(file.type))) return apiFailure("Adjunta hasta 3 imágenes o PDF de menos de 5 MB cada uno.", 422, "INVALID_ATTACHMENTS");
  const { data: conversation, error: conversationError } = await context.supabase.from("conversations").select("id").eq("id", conversationId).single();
  if (conversationError || !conversation) return apiFailure("No encontramos una conversación disponible.", 404, "CONVERSATION_NOT_FOUND");
  const { data: message, error } = await context.supabase.from("messages").insert({ conversation_id: conversationId, sender_id: context.user.id, body: body || "Archivo adjunto" }).select("id").single();
  if (error || !message) return databaseFailure();
  const uploaded: string[] = [];
  const rows: { message_id: string; storage_path: string; file_name: string; mime_type: string; size_bytes: number }[] = [];
  for (const file of files) {
    const extension = file.type === "image/png" ? "png" : file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "pdf";
    const path = `${conversationId}/${message.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await context.supabase.storage.from("message-attachments").upload(path, file, { upsert: false, contentType: file.type });
    if (uploadError) {
      await context.supabase.storage.from("message-attachments").remove(uploaded);
      await context.supabase.from("messages").delete().eq("id", message.id);
      return apiFailure("No pudimos subir los adjuntos; el mensaje fue cancelado.", 422, "ATTACHMENT_UPLOAD_FAILED");
    }
    uploaded.push(path);
    rows.push({ message_id: message.id, storage_path: path, file_name: file.name.slice(0, 255), mime_type: file.type, size_bytes: file.size });
  }
  if (rows.length) {
    const { error: attachmentError } = await context.supabase.from("message_attachments").insert(rows);
    if (attachmentError) {
      await context.supabase.storage.from("message-attachments").remove(uploaded);
      await context.supabase.from("messages").delete().eq("id", message.id);
      return databaseFailure();
    }
  }
  return apiSuccess({ id: message.id }, 201);
}

export async function DELETE(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !z.uuid().safeParse(id).success) return validationFailure();
  const { data: message, error } = await context.supabase.from("messages").select("id,sender_id,message_attachments(storage_path)").eq("id", id).single();
  if (error || !message) return apiFailure("No encontramos ese mensaje.", 404, "MESSAGE_NOT_FOUND");
  if (message.sender_id !== context.user.id) return apiFailure("Solo puedes eliminar tus propios mensajes.", 403, "FORBIDDEN");
  const paths = (message.message_attachments ?? []).map((item) => item.storage_path);
  if (paths.length) await context.supabase.storage.from("message-attachments").remove(paths);
  const { error: deleteError } = await context.supabase.from("messages").delete().eq("id", id);
  if (deleteError) return databaseFailure();
  return apiSuccess({ deleted: true });
}
