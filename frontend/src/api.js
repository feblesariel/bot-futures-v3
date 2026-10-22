import axios from "axios";
import { dataIsStale } from './data-freshness.mjs';
export const api = axios.create({ baseURL: "/api", timeout: 120000, withCredentials:true, headers:{"X-Requested-With":"TradingBotV3"} });
export { isSessionFailure } from "./session";
api.interceptors.request.use((config) => {
  if (!['get', 'head', 'options'].includes(String(config.method || 'get').toLowerCase()) &&
      !['/login', '/logout', '/session/refresh'].includes(config.url) && dataIsStale(api.lastOverviewAt, api.overviewFailed)) {
    throw Object.assign(new Error('Estado del backend desconocido. Espere una actualización antes de operar.'), { code: 'BACKEND_STALE' });
  }
  if (
    api.mode &&
    !["/config", "/dashboard", "/overview", "/login"].includes(config.url)
  )
    config.params = { ...config.params, mode: api.mode };
  return config;
});
api.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const failure = new Error(
      error.response?.data?.message ||
        "No se pudo completar la solicitud. Revise la conexión.",
    );
    failure.status = error.response?.status || null;
    failure.code = error.response?.data?.code || error.code || "NETWORK_ERROR";
    failure.endpoint = error.config?.url || null;
    failure.observedAt = new Date().toISOString();
    failure.details = error.response?.data?.details || null;
    return Promise.reject(failure);
  },
);
