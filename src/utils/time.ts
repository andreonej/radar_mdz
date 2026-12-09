import type { FrameCandidate } from '../types/radar';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Redondea hacia abajo una fecha al minuto par UTC más cercano (ss=0, ms=0).
 */
export function floorToEvenUtcMinute(date: Date, cadenceMinutes = 2): Date {
  const d = new Date(date.getTime());
  d.setUTCSeconds(0, 0);
  const mod = d.getUTCMinutes() % cadenceMinutes;
  if (mod !== 0) {
    d.setUTCMinutes(d.getUTCMinutes() - mod);
  }
  return d;
}

export function formatUtcFolder(date: Date): string {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}

export function formatUtcTimeSlug(date: Date): string {
  return `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}00`;
}

export function formatFrameId(date: Date): string {
  return `${formatUtcFolder(date)}_${formatUtcTimeSlug(date)}`;
}

/**
 * Genera candidatos retrospectivos [T, T-step, ..., T-window] calculando la carpeta UTC
 * individualmente para cubrir el cruce de día 23:58 UTC -> 00:00 UTC.
 */
export function generateBackwardCandidates(
  now: Date,
  windowMinutes = 20,
  cadenceMinutes = 2,
  imageSuffix = '_dbz.png'
): FrameCandidate[] {
  const anchor = floorToEvenUtcMinute(now, cadenceMinutes);
  const candidates: FrameCandidate[] = [];

  for (let offsetMin = 0; offsetMin <= windowMinutes; offsetMin += cadenceMinutes) {
    const ts = new Date(anchor.getTime() - offsetMin * 60_000);
    const folderUtc = formatUtcFolder(ts);
    const timeSlugUtc = formatUtcTimeSlug(ts);
    candidates.push({
      id: `${folderUtc}_${timeSlugUtc}`,
      timestampUtc: ts,
      folderUtc,
      timeSlugUtc,
      relativePath: `${folderUtc}/${timeSlugUtc}${imageSuffix}`,
    });
  }

  return candidates;
}

export function formatMendozaLocalTimestamp(
  date: Date,
  timeZone = 'America/Argentina/Mendoza'
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} (${timeZone})`;
}

export function formatMendozaClock(
  date: Date,
  timeZone = 'America/Argentina/Mendoza'
): string {
  return new Intl.DateTimeFormat('es-AR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function getAgeMinutes(fromDate: Date, now: Date): number {
  return Math.max(0, (now.getTime() - fromDate.getTime()) / 60_000);
}

export function formatAgeLabelEs(ageMinutes: number): string {
  const rounded = Math.round(ageMinutes);
  if (rounded <= 0) return 'Hace menos de 1 minuto';
  if (rounded === 1) return 'Hace 1 minuto';
  return `Hace ${rounded} minutos`;
}
