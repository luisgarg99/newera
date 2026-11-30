# Monitor New Hero — Ranking de EXP y Gremios (Endora PvP)

Monitor web fullstack para **Grind Hero — Servidor Endora (PvP)** construido con **Next.js (App Router)**, **TypeScript**, **Tailwind CSS** y **PostgreSQL + Drizzle ORM**.

Dado que el sitio oficial (`https://grindhero.online`) solo publica la experiencia total actual de cada personaje sin historial, este servidor realiza lecturas automáticas cada **5 minutos**, almacena las variaciones en PostgreSQL y calcula en tiempo real:

- **Ranking de EXP/h (promedio de 5 minutos):** experiencia ganada entre las dos últimas lecturas llevada a 1 hora y recalculada cada 5 minutos.
- **Experiencia por jugador:** ganancia **diaria**, **semanal** (lunes a domingo) y **mensual** adaptada a la zona horaria del visitante, incluyendo pérdidas por muertes en PvP.
- **Ficha individual de personaje:** gráficos de experiencia por hora (últimas 24 h) y por día (últimos 30 días).
- **Jugadores en línea y horas jugadas hoy:** ranking diario (se reinicia a las 00:00 de tu hora local) con quién está conectado ahora, su sesión actual, conectados por hora y por gremio.
- **Ranking por gremio (con NEW ERA `#213` destacado por defecto):** selector buscable de todos los gremios de Endora (PvP), EXP/h colectiva, experiencia y niveles subidos del gremio hoy/semana/mes, ritmo colectivo por hora, actividad de conexión (24 h / 1–7 d / +7 d inactivos), composición por clases y ranking interno con `%` de aporte de cada miembro.

---

## Requisitos para producción (24/7)

El recolector automático corre dentro del proceso Node.js de Next.js (`src/instrumentation.ts`) cada 5 minutos. Por ello, **debe desplegarse en un servidor persistente** (VPS con Docker, Railway, Render, Coolify, Dokploy o Fly.io) junto con una base de datos PostgreSQL. *No se recomienda alojarlo en funciones serverless que se apagan cuando no hay visitas (como Vercel Hobby), ya que detendrían las lecturas cada 5 minutos.*

Al iniciar el servidor por primera vez, `src/db/bootstrap.ts` crea automáticamente todas las tablas e índices necesarios en PostgreSQL.

---

## Despliegue rápido con Docker Compose (VPS / Servidor propio)

```bash
git clone https://github.com/luisgarg99/neweramonitor.git
cd neweramonitor
docker compose up -d --build
```

La aplicación quedará disponible en `http://localhost:3000` con PostgreSQL 16 y volumen persistente `pgdata`.

---

## Despliegue en Vercel

Vercel no mantiene un proceso encendido, así que las lecturas de cada 5 minutos las dispara un programador externo llamando a `/api/cron`.

1. **Código en GitHub:** el repositorio debe tener los archivos del proyecto en la raíz (`src/`, `package.json`, …). No subas un `.zip`.
2. **Importar:** en Vercel, *Add New → Project* → elige el repositorio → *Deploy* (Framework: Next.js, Root Directory vacío). La primera compilación funciona aunque aún no haya base de datos.
3. **Base de datos:** en el proyecto de Vercel, *Storage → Create Database → Neon (Postgres)* → *Connect*. Se crea la variable `DATABASE_URL`. Las tablas se crean solas.
4. **Clave del cron:** *Settings → Environment Variables* → añade `CRON_SECRET` con una clave larga inventada.
5. **Redeploy:** *Deployments → ⋯ → Redeploy* para que tome las variables.
6. **Lecturas cada 5 min:** el plan Hobby solo permite crons diarios, así que usa un programador gratuito como [cron-job.org](https://cron-job.org) con la URL `https://TU-PROYECTO.vercel.app/api/cron?key=TU_CRON_SECRET` cada 5 minutos. Usa una clave solo con letras y números (símbolos como `#`, `&` o `+` rompen la URL). La ruta responde al instante y la lectura continúa en segundo plano, así que el límite de 30 s de cron-job.org no la corta.

> Cada lectura tarda ~70 s porque el juego limita la velocidad de las consultas. En el plan gratuito de Vercel eso consume buena parte de la memoria incluida al mes; si Vercel pausa el proyecto, usa el plan Pro o un servidor con proceso permanente (Docker Compose, arriba), que no necesita el cron externo.

## Desarrollo e instalación local

1. **Clonar e instalar dependencias:**
   ```bash
   git clone https://github.com/luisgarg99/neweramonitor.git
   cd neweramonitor
   npm install
   ```

2. **Configurar variables de entorno:**
   ```bash
   cp .env.example .env
   # Edita .env con tu cadena de conexión DATABASE_URL
   ```

3. **Aplicar esquema en PostgreSQL (opcional, también se crea al iniciar):**
   ```bash
   npx drizzle-kit push
   ```

4. **Iniciar en desarrollo o producción:**
   ```bash
   # Desarrollo
   npm run dev

   # Producción
   npm run build
   npm run start
   ```

---

## Endpoints internos

| Ruta | Método | Descripción |
| --- | --- | --- |
| `/api/ranking?tz=...` | `GET` | Ranking general con EXP/h (5 min), hoy, semana y mes |
| `/api/sync` | `POST` | Dispara una lectura manual del ranking (cooldown de 2 min) |
| `/api/players/[id]?tz=...` | `GET` | Historial por hora (24 h) y por día (30 d) de un jugador |
| `/api/guilds` | `GET` / `POST` | Directorio de gremios de Endora (PvP) |
| `/api/guilds/[id]?tz=...` | `GET` / `POST` | Ranking interno, métricas de progreso y refresco de plantilla |
| `/api/guilds/activity?window=24h\|7d\|30d&tz=...` | `GET` / `POST` | Radar de entradas, salidas, cambios de bando y crecimiento de gremios |
| `/api/online?tz=...` | `GET` | Jugadores en línea, horas jugadas hoy (se reinicia a las 00:00 locales), sesión actual y conectados por hora/gremio |
| `/api/cron` | `GET` | Lectura programada para hosts sin proceso permanente (Vercel); protegida con `CRON_SECRET` |
| `/api/deaths?window=24h\|7d\|30d\|all&tz=...` | `GET` | Tracker de muertes, ranking de jugadores con más muertes / EXP perdida y muertes por gremio |
| `/api/titles` | `GET` | Catálogo de títulos de monstruos y sus bonificaciones del bestiario |
| `/api/cron/status` | `GET` | Últimas llamadas del cron (sin datos secretos): si llega y si su clave es correcta |
| `/api/health` | `GET` | Healthcheck de servidor y conexión a PostgreSQL |
