export const groups = [
  {
    label: "General",
    pages: [
      { key: "center", label: "Centro de mando", path: "/", icon: "grid" },
      {
        key: "portfolio",
        label: "Portafolio",
        path: "/portfolio",
        icon: "wallet",
      },
    ],
  },
  {
    label: "Futuros",
    pages: [
      {
        key: "futures",
        label: "Panel Futuros",
        path: "/futures",
        icon: "chart",
      },
      {
        key: "scanner",
        label: "Mercados",
        path: "/futures/markets",
        icon: "market",
      },
      {
        key: "decisions",
        label: "Oportunidades",
        path: "/futures/opportunities",
        icon: "routes",
      },
      {
        key: "futuresSettings",
        label: "Configuración",
        path: "/futures/configuration",
        icon: "settings",
      },
    ],
  },
  {
    label: "FX",
    pages: [
      { key: "fx", label: "Panel FX", path: "/fx", icon: "exchange" },
      {
        key: "fxOpportunities",
        label: "Oportunidades FX",
        path: "/fx/opportunities",
        icon: "routes",
      },
      {
        key: "fxSettings",
        label: "Configuración",
        path: "/fx/configuration",
        icon: "settings",
      },
    ],
  },
];
export const pages = groups.flatMap((g) => g.pages);
export const pageFromPath = (path) =>
  pages.find(
    (p) =>
      p.path ===
      (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path),
  )?.key || "center";
export const pagePath = (key) => pages.find((p) => p.key === key)?.path || "/";
