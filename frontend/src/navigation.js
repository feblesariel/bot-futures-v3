export const pages = [
  ['center', 'Centro de mando'],
  ['fx', 'FX Engine'],
  ['scanner', 'Mercados'],
  ['decisions', 'Oportunidades'],
  ['portfolio', 'Portafolio'],
  ['settings', 'Configuración'],
  ['help', 'Ayuda'],
];

export const isOpportunityPath = pathname => /^\/(?:opportunities|decisions)\/?$/i.test(pathname);
export function syncOpportunityRoute(page, location, history) {
  if (page === 'decisions') {
    if (location.pathname !== '/opportunities') history.replaceState(null, '', '/opportunities' + (location.search || '') + (location.hash || ''));
  } else if (isOpportunityPath(location.pathname)) history.replaceState(null, '', '/');
}

// Research infrastructure remains available through the authenticated API.
// Its former presentation route is intentionally outside product navigation.
export function redirectResearch(location, history) {
  if (/^\/research(?:\/|$)/i.test(location.pathname) || /^#\/?research(?:[/?]|$)/i.test(location.hash || '')) {
    history.replaceState(null, '', '/');
    return 'center';
  }
  return null;
}
