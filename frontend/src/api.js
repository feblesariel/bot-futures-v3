import axios from "axios";
export const api = axios.create({ baseURL: "/api", timeout: 120000 });
export { isSessionFailure } from "./session";
api.interceptors.request.use((config) => {
  if (
    api.mode &&
    !config.url.startsWith("/fx/") &&
    !config.url.startsWith("/general/") &&
    !["/config", "/dashboard", "/login"].includes(config.url)
  )
    config.params = { ...config.params, mode: api.mode };
  const token = sessionStorage.getItem("v3_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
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
    failure.details = error.response?.data?.details || null;
    return Promise.reject(failure);
  },
);
