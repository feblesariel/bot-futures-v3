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
      { key: "scanner", label: "Mercados", path: "/markets", icon: "market" },
      {
        key: "decisions",
        label: "Oportunidades",
        path: "/opportunities",
        icon: "routes",
      },
      {
        key: "settings",
        label: "Configuración",
        path: "/configuration",
        icon: "settings",
      },
    ],
  },
  {
    label: "Market Making",
    pages: [
      { key: "maker", label: "Panel", path: "/market-making", icon: "chart" },
      {
        key: "makerMarkets",
        label: "Mercados",
        path: "/market-making/markets",
        icon: "market",
      },
      {
        key: "makerActivity",
        label: "Quotes y actividad",
        path: "/market-making/activity",
        icon: "routes",
      },
      {
        key: "makerSettings",
        label: "Configuración",
        path: "/market-making/configuration",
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
