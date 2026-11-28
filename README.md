# Ganesha Tantra API

Backend REST independiente de Ganesha Tantra. Este repositorio contiene únicamente los Route Handlers de la API, los adaptadores de Supabase del servidor y su despliegue en Render.

- **Base URL:** `https://ganesha-tantra-api.onrender.com`
- **Health check:** `GET /api/v1/auth`
- **Frontend:** `https://ganesha-tantra.vercel.app`
- **Repositorio frontend:** `https://github.com/fgdiaz-JR/ganesha-tantra`

## Arquitectura

El frontend consume rutas relativas `/api/v1/*`. Vercel reescribe esas peticiones hacia este servicio de Render mediante `RENDER_API_URL`. La cookie de sesión de Supabase viaja en la petición al backend, que vuelve a validar identidad, rol y acceso a datos. El backend usa la clave pública anon con RLS; no necesita una clave `service_role`.

Este backend es una aplicación Next.js independiente que expone Route Handlers. Ya está desplegado como servicio separado del frontend, aunque la API continúa usando Next.js como servidor HTTP.

## Desarrollo local

Requiere Node.js compatible con Next.js 16, npm y un proyecto Supabase.

```bash
npm ci
```

Copia `.env.example` a `.env.local` y configura:

```env
NEXT_PUBLIC_SUPABASE_URL=https://<proyecto>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<clave-publica-anon>
```

```bash
npm run dev
```

La API queda disponible en `http://localhost:3000/api/v1`. No se debe configurar una clave `service_role` como variable pública.

## API

Las respuestas exitosas tienen la forma `{ "data": ... }`; las respuestas de error, `{ "error": { "code": "...", "message": "..." } }`.

| Método | Endpoint | Acceso | Función |
| --- | --- | --- | --- |
| `GET`, `POST`, `DELETE` | `/api/v1/auth` | Público con sesión para GET/DELETE | Sesión, login, registro y logout. |
| `GET`, `PUT` | `/api/v1/profile` | Ciudadano autenticado | Perfil, habilidades y avatar. |
| `GET`, `POST` | `/api/v1/services` | Ciudadano autenticado | Explorar servicios activos y guardar servicios propios. |
| `GET`, `POST`, `PATCH` | `/api/v1/requests` | Ciudadano autenticado | Solicitudes, transiciones de estado y conversaciones. |
| `GET`, `POST`, `DELETE` | `/api/v1/messages` | Participante autenticado | Mensajes y adjuntos privados. |
| `POST` | `/api/v1/ratings` | Participante autenticado | Valorar una solicitud completada. |
| `GET`, `POST` | `/api/v1/courses` | Público para catálogo; autenticado para inscripción; moderador para crear | Catálogo, creación e inscripción. |
| `GET`, `PATCH` | `/api/v1/courses/{id}` | Depende de publicación, inscripción y rol | Lecciones, edición, publicación y archivo. |
| `PATCH` | `/api/v1/courses/{id}/progress` | Estudiante inscrito | Guardar avance. |
| `POST`, `PATCH` | `/api/v1/course-materials` | Moderador o Super | Firmar carga y registrar videos, VTT y PDF. |
| `GET`, `POST` | `/api/v1/moderation` | Moderador o Super | Consultar reportes y ejecutar acciones auditadas. |
| `GET`, `POST` | `/api/v1/super` | Super | Roles, solicitudes administrativas y suspensiones. |

Consulta `docs/api-rest.md` para cuerpos, parámetros y ejemplos.

## Despliegue en Render

El servicio se define en `render.yaml`. En Render, conecta este repositorio privado, usa la rama `main` y configura `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` como variables del servicio. Build: `npm ci && npm run build`. Start: `npm run start -- --hostname 0.0.0.0`. Health check: `/api/v1/auth`.

Al cambiar el contrato, actualiza `docs/api-rest.md`, verifica lint/build y despliega el commit. Las migraciones de Supabase siguen viviendo en el repositorio frontend en `supabase/migrations/` para mantener una única fuente de verdad del esquema; aplica las migraciones antes de desplegar código que las requiera.

## Seguridad

- Todas las entradas se validan con Zod o validaciones equivalentes antes de mutar datos.
- La sesión se verifica en servidor con `supabase.auth.getUser()`.
- Los roles se consultan en `profiles`; las tablas y Storage dependen también de políticas RLS.
- Los adjuntos privados se entregan con URL firmada de duración limitada.
- `.env*` está ignorado; solo `.env.example` se versiona.
