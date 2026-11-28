# Contrato REST de Ganesha Tantra

Base URL pública: `https://ganesha-tantra-api.onrender.com`. En producción, el frontend usa rutas relativas `/api/v1/*` y Vercel las reescribe a esa URL. El cuerpo de respuestas tiene envoltura común:

```json
{ "data": { "...": "..." } }
```

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Revisa los datos ingresados e inténtalo de nuevo." } }
```

La sesión se transporta mediante cookies SSR de Supabase. La API no espera un JWT en el cuerpo JSON. Las mutaciones JSON usan `Content-Type: application/json`; uploads de perfil, servicios y mensajes usan `multipart/form-data`.

## Endpoints

| Método y ruta | Acceso | Entrada / parámetros | Resultado principal |
| --- | --- | --- | --- |
| `GET /api/v1/auth` | Público | Cookie opcional | `{ user: { id, email } \| null, role }`. También sirve de health check. |
| `POST /api/v1/auth` | Público | `{ action: "login", email, password }` o `{ action: "register", email, password, publicName, requestAdmin }` | Login: usuario. Registro: estado de autenticación y mensaje. |
| `DELETE /api/v1/auth` | Sesión opcional | Sin cuerpo | `{ signedOut: true }`. |
| `GET /api/v1/profile` | Ciudadano | Sin parámetros | Perfil propio, habilidades activas y URL pública del avatar. |
| `PUT /api/v1/profile` | Ciudadano | Multipart: `public_name`, `bio`, `location`, `availability`, `experience`, `portfolio_url`, `skills` (JSON) y avatar opcional | `{ saved, avatarPath, avatarUrl }`. Avatar PNG/JPG/WEBP hasta 5 MB; máximo 10 habilidades. |
| `GET /api/v1/services` | Sesión requerida | `?mine=true` para servicios propios | Servicios activos para explorar; con `mine=true`, servicios y habilidades del usuario. |
| `POST /api/v1/services` | Ciudadano | Multipart de campos del servicio, `skill_id`, `status`, `id` opcional e imágenes opcionales | Crea o actualiza. Máximo 3 imágenes PNG/JPG/WEBP de 5 MB cada una. |
| `GET /api/v1/requests` | Ciudadano | Sin parámetros | Solicitudes propias, conversaciones y estado de valoración. |
| `POST /api/v1/requests` | Ciudadano | `{ service_id, message }` | `{ id }`; no permite propio servicio ni duplicado. |
| `PATCH /api/v1/requests` | Participante | `{ id, status }`, donde status es `aceptada`, `rechazada`, `cancelada` o `completada` | `{ updated: true }`; transiciones dependen del estado y participante. |
| `GET /api/v1/messages` | Participante | `?conversationId=<uuid>` | Mensajes y URLs firmadas de adjuntos, con vigencia de 15 minutos. |
| `POST /api/v1/messages` | Participante | Multipart: `conversationId`, `body`, `files[]` opcionales | `{ id }`; hasta 3 PNG/JPG/WEBP/PDF, 5 MB cada uno. |
| `DELETE /api/v1/messages?id=<uuid>` | Autor del mensaje | UUID en query | `{ deleted: true }`. |
| `POST /api/v1/ratings` | Participante de trueque completado | `{ request_id, stars, review }`; estrellas 1–5, reseña hasta 250 caracteres | `{ saved: true }`; una calificación por autor y solicitud. |
| `GET /api/v1/courses` | Público | `?manage=true` requiere Moderador/Super | Cursos publicados, o todos los gestionables. |
| `POST /api/v1/courses` | Según acción | `create`: curso/categoría/lecciones (Moderador/Super); `enroll`: `{ action: "enroll", courseId }` (usuario autenticado) | ID creado o inscripción y progreso inicial. |
| `GET /api/v1/courses/{id}` | Público/inscrito/gestor | `?manage=true` requiere Moderador/Super | Curso, lecciones permitidas, inscripción y flags de acceso. |
| `PATCH /api/v1/courses/{id}` | Moderador/Super | `{ action: "update", ... }`, `{ action: "publish" }` o `{ action: "archive" }` | Resultado de edición/publicación. Para publicar debe haber lecciones y subtítulos en cada video. |
| `PATCH /api/v1/courses/{id}/progress` | Inscrito | Sin cuerpo | Avance de lecciones completadas. |
| `POST /api/v1/course-materials` | Moderador/Super | `{ action: "prepare", courseId, lessonId, kind, fileName, contentType, size }` | `path` y token firmado temporal de subida. |
| `PATCH /api/v1/course-materials` | Moderador/Super | `{ action: "complete", courseId, lessonId, kind, path, fileName }` | `{ saved: true }`. Tipos: video MP4/WebM/QuickTime hasta 200 MB, PDF hasta 10 MB, VTT hasta 2 MB. |
| `GET /api/v1/moderation` | Moderador/Super | Sin parámetros | Reportes y contadores de servicios/perfiles. |
| `POST /api/v1/moderation` | Moderador/Super | `{ reportId, action, reason }`; acción: `resuelto`, `descartado`, `pausado`, `suspendido` | Aplica acción, actualiza reporte y registra auditoría. Pausar/suspender requiere motivo de 2–500 caracteres. |
| `GET /api/v1/super` | Super | Sin parámetros | Perfiles y solicitudes de rol. |
| `POST /api/v1/super` | Super | `change-role`, `toggle-suspension` o `review-request` | Cambio administrativo auditado o revisión de solicitud. |

## Códigos HTTP comunes

| Estado | Uso |
| --- | --- |
| `200` | Consulta o mutación completada. |
| `201` | Recurso creado. |
| `400` | JSON o formulario ilegible. |
| `401` | Falta sesión válida o credenciales inválidas. |
| `403` | Rol, relación o transición no permitidos. |
| `404` | Recurso no encontrado o no visible al usuario. |
| `409` | Duplicado o estado ya procesado. |
| `422` | Entrada inválida o regla de negocio no satisfecha. |
| `429` | Límite temporal de registro de Supabase Auth. |
| `500` | Error de persistencia, storage o auditoría. |

## Ejemplos

Health check público:

```bash
curl -i https://ganesha-tantra-api.onrender.com/api/v1/auth
```

Crear solicitud desde sesión autenticada. El ejemplo supone una cookie obtenida por el flujo de login; no pegues una cookie real en documentación ni en Git:

```bash
curl -i -X POST https://ganesha-tantra.vercel.app/api/v1/requests \
  -H 'Content-Type: application/json' \
  -H 'Cookie: <cookie-de-sesion>' \
  --data '{"service_id":"<uuid-servicio>","message":"Puedo ofrecer una asesoría de diseño a cambio."}'
```

La UI consume los endpoints vía `lib/api/client.ts`. Zod y los validadores de formulario de cada Route Handler definen los campos aceptados. Este documento describe el contrato implementado; no reemplaza una especificación OpenAPI versionada.
