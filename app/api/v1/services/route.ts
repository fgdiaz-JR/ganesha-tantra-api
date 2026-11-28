import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, requireApiUser, validationFailure } from "@/lib/api/server";

const serviceSchema = z.object({
  title: z.string().trim().min(2).max(50), category: z.string().trim().min(2).max(80),
  description: z.string().trim().min(10).max(400), modality: z.enum(["virtual", "presencial", "hibrida"]),
  location: z.string().trim().max(120), availability: z.string().trim().max(120), duration: z.string().trim().max(120),
  barter_terms: z.string().trim().min(2).max(280), skill_id: z.uuid(), status: z.enum(["borrador", "activo"]),
});

export async function GET(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const url = new URL(request.url);
  const mine = url.searchParams.get("mine") === "true";
  let query = context.supabase.from("services").select("id,title,category,description,modality,location,availability,duration,barter_terms,status,skill_id,owner_id,skills(title),service_images(storage_path),created_at");
  query = mine ? query.eq("owner_id", context.user.id) : query.eq("status", "activo");
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) return databaseFailure();
  const ownerIds = [...new Set((data ?? []).map((item) => item.owner_id))];
  const { data: profiles, error: profilesError } = ownerIds.length
    ? await context.supabase.from("public_profiles").select("id,public_name").in("id", ownerIds)
    : { data: [], error: null };
  if (profilesError) return databaseFailure();
  const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.public_name]));
  const services = (data ?? []).map((service) => {
    const skill = Array.isArray(service.skills) ? service.skills[0] : service.skills;
    return {
      ...service,
      skill_title: skill?.title ?? "Habilidad no disponible",
      owner_name: names.get(service.owner_id) ?? "Talento de la comunidad",
      images: (service.service_images ?? []).map((image) => context.supabase.storage.from("service-images").getPublicUrl(image.storage_path).data.publicUrl),
    };
  });
  const skills = mine ? await context.supabase.from("skills").select("id,title").eq("profile_id", context.user.id).eq("status", "activa").order("title") : null;
  if (skills?.error) return databaseFailure();
  return apiSuccess({ services, skills: skills?.data ?? [], userId: context.user.id });
}

export async function POST(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  let formData: FormData;
  try { formData = await request.formData(); } catch { return apiFailure("No pudimos leer los datos del servicio.", 400, "INVALID_FORM"); }
  const input = serviceSchema.safeParse(Object.fromEntries(["title", "category", "description", "modality", "location", "availability", "duration", "barter_terms", "skill_id", "status"].map((key) => [key, formData.get(key) ?? ""])));
  if (!input.success) return validationFailure();
  const serviceId = String(formData.get("id") ?? "").trim();
  if (serviceId && !z.uuid().safeParse(serviceId).success) return validationFailure();
  const images = formData.getAll("images").filter((item): item is File => item instanceof File && item.size > 0);
  if (images.length > 3 || images.some((image) => image.size > 5 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(image.type))) {
    return apiFailure("Adjunta hasta 3 imágenes PNG, JPG o WEBP de menos de 5 MB cada una.", 422, "INVALID_IMAGES");
  }
  const values = {
    ...input.data, location: input.data.location || null, availability: input.data.availability || null,
    duration: input.data.duration || null, updated_at: new Date().toISOString(),
  };
  let id = serviceId;
  if (serviceId) {
    const { data, error } = await context.supabase.from("services").update(values).eq("id", serviceId).eq("owner_id", context.user.id).select("id").maybeSingle();
    if (error || !data) return apiFailure("No encontramos un servicio tuyo para actualizar.", 404, "SERVICE_NOT_FOUND");
    id = data.id;
  } else {
    const { data, error } = await context.supabase.from("services").insert({ owner_id: context.user.id, ...values }).select("id").single();
    if (error || !data) return apiFailure("No pudimos guardar el servicio. Revisa los campos y el límite de servicios activos.", 422, "SERVICE_SAVE_FAILED");
    id = data.id;
  }

  if (images.length) {
    const { data: previous } = await context.supabase.from("service_images").select("storage_path").eq("service_id", id);
    const uploaded: string[] = [];
    for (const image of images) {
      const ext = image.type === "image/png" ? "png" : image.type === "image/webp" ? "webp" : "jpg";
      const path = `${id}/${crypto.randomUUID()}.${ext}`;
      const { error } = await context.supabase.storage.from("service-images").upload(path, image, { contentType: image.type, upsert: false });
      if (error) {
        if (uploaded.length) await context.supabase.storage.from("service-images").remove(uploaded);
        return apiFailure("El servicio se guardó, pero no pudimos subir todas las imágenes.", 422, "IMAGE_UPLOAD_FAILED");
      }
      uploaded.push(path);
    }
    if (previous?.length) await context.supabase.from("service_images").delete().eq("service_id", id);
    const { error: rowError } = await context.supabase.from("service_images").insert(uploaded.map((path, index) => ({ service_id: id, storage_path: path, sort_order: index })));
    if (rowError) {
      await context.supabase.storage.from("service-images").remove(uploaded);
      if (previous?.length) await context.supabase.from("service_images").insert(previous.map((image, index) => ({ service_id: id, storage_path: image.storage_path, sort_order: index })));
      return databaseFailure();
    }
    if (previous?.length) {
      await context.supabase.storage.from("service-images").remove(previous.map((item) => item.storage_path));
    }
  }
  return apiSuccess({ id }, serviceId ? 200 : 201);
}
