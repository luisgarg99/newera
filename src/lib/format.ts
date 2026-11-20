/** Formatting helpers shared by the client components (Spanish UI). */

export const CLASS_NAMES: Record<number, string> = {
  0: "Sin clase",
  1: "Recluta",
  2: "Místico",
  3: "Luchador",
  4: "Arquero",
  5: "Sanador",
  6: "Mago",
  7: "Explorador",
  8: "Guerrero",
  9: "Clérigo",
  10: "Paladín",
  11: "Berserker",
  12: "Caído",
  13: "Santo",
  14: "Nigromante",
  15: "Archimago",
  16: "Pícaro",
  17: "Guardabosques",
};

export const className = (id: number) => CLASS_NAMES[id] ?? CLASS_NAMES[0];

export const GUILD_ROLE_NAMES: Record<number, string> = {
  0: "Miembro",
  1: "Capitán",
  2: "Líder",
};

export const guildRoleName = (role: number) => GUILD_ROLE_NAMES[role] ?? GUILD_ROLE_NAMES[0];

const LOCALE = "es-ES";
const full = new Intl.NumberFormat(LOCALE, { useGrouping: "always" });
const compact = new Intl.NumberFormat(LOCALE, { notation: "compact", maximumFractionDigits: 1 });

export const formatNumber = (n: number) => full.format(n);

/** Short form for tight spaces: 22.992.250 → 23 M */
export const formatCompact = (n: number) => compact.format(n);

/** Signed amount with a real minus sign: +1.234 / −1.234 / 0 */
export function formatGain(n: number, short = false): string {
  if (n === 0) return "0";
  const body = (short ? compact : full).format(Math.abs(n));
  return `${n > 0 ? "+" : "−"}${body}`;
}

/** Play-time style duration: 0 min / <1 min / 45 min / 5 h 07 min */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return s === 0 ? "0 min" : "<1 min";
  const totalMinutes = Math.floor(s / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

export function gainTone(n: number): string {
  if (n > 0) return "text-gain";
  if (n < 0) return "text-loss";
  return "text-dim";
}

const dateTime = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const clock = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const longDay = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "short" });
const monthYear = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" });
const shortDay = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" });
const dayMonth = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });

export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatClock = (iso: string) => clock.format(new Date(iso));
export const formatLongDay = (iso: string) => longDay.format(new Date(iso));
export const formatMonthYear = (iso: string) => monthYear.format(new Date(iso));

/** Formats a YYYY-MM-DD calendar date without shifting it across time zones. */
function calendarDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12);
}
export const formatCalendarDay = (ymd: string) => shortDay.format(calendarDate(ymd));
export const formatCalendarShort = (ymd: string) => dayMonth.format(calendarDate(ymd));

export function relativeTime(iso: string | null, now: number): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "—";
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "hace un momento";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `hace ${days} días`;
  return dayMonth.format(new Date(then));
}

/** Lower-cased, accent-free text for forgiving name search. */
export const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
