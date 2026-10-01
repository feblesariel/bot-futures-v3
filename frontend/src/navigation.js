export const pages = [
  ['center', 'Centro de mando'],
  ['scanner', 'Mercados'],
  ['decisions', 'Decisiones'],
  ['portfolio', 'Portafolio'],
  ['settings', 'Configuración'],
  ['help', 'Ayuda'],
];

// Research infrastructure remains available through the authenticated API.
// Its former presentation route is intentionally outside product navigation.
export function redirectResearch(location, history) {
  if (/^\/research(?:\/|$)/i.test(location.pathname) || /^#\/?research(?:[/?]|$)/i.test(location.hash || '')) {
    history.replaceState(null, '', '/');
    return 'center';
  }
  return null;
}
