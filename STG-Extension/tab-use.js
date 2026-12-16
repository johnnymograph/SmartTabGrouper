// Cuánto hace que no se usa una pestaña y si está dormida
const DAY_MS = 24 * 60 * 60 * 1000;
const OLD_DAYS = 7; // desde aquí se muestra la antigüedad en el tablero

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

// La pestaña activa de una ventana está en uso, aunque se abriera hace días.
// Al reiniciar, el navegador solo conserva la fecha de las pestañas que se visitaron alguna vez.
const idleDays = (tab, now) =>
  tab.active || !tab.lastAccessed ? 0 : Math.max(0, Math.floor((now - tab.lastAccessed) / DAY_MS));

// Tras reiniciar, las que aún no se han cargado están "unloaded" sin estar descartadas
export const isSleeping = tab => Boolean(tab.discarded) || tab.status === 'unloaded';

// "12d", "3w", "2mo", "1y", o vacío si se usó hace poco
export function shortAge(tab, now = Date.now()) {
  const days = idleDays(tab, now);
  if (days < OLD_DAYS) return '';
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

// "Last used 12 days ago · Sleeping"
export function describeUse(tab, now = Date.now()) {
  const parts = [];
  if (!tab.active && tab.lastAccessed) parts.push(`Last used ${relative.format(-idleDays(tab, now), 'day')}`);
  if (isSleeping(tab)) parts.push('Sleeping');
  return parts.join(' · ');
}
