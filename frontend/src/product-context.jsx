import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, isSessionFailure } from "./api";
const Context = createContext();
export const useProduct = () => useContext(Context);
export function ProductProvider({ children, onLogout }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(null),
    [loading, setLoading] = useState(true),
    flight = useRef(null),
    mounted = useRef(true);
  const refresh = useCallback(() => {
    if (flight.current) return flight.current;
    const request = (async () => {
      try {
        const result = await api.get("/general/overview", { timeout: 20000 });
        if (mounted.current) {
          setData(result);
          api.mode = result.futures.mode;
          setError(null);
        }
        return result;
      } catch (e) {
        if (isSessionFailure(e)) onLogout();
        else if (mounted.current) setError(e);
        throw e;
      } finally {
        if (mounted.current) setLoading(false);
        flight.current = null;
      }
    })();
    flight.current = request;
    return request;
  }, [onLogout]);
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => {});
    const timer = setInterval(() => void refresh().catch(() => {}), 4000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [refresh]);
  return (
    <Context.Provider value={{ data, error, loading, refresh }}>
      {children}
    </Context.Provider>
  );
}
export function useApiResource(url) {
  const [data, setData] = useState(null),
    [error, setError] = useState(null),
    [loading, setLoading] = useState(true),
    epoch = useRef(0);
  const reload = useCallback(async () => {
    const current = ++epoch.current;
    setLoading(true);
    try {
      const result = await api.get(url);
      if (epoch.current === current) {
        setData(result);
        setError(null);
      }
      return result;
    } catch (e) {
      if (epoch.current === current) setError(e);
      throw e;
    } finally {
      if (epoch.current === current) setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    void reload().catch(() => {});
    return () => {
      epoch.current++;
    };
  }, [reload]);
  return { data, error, loading, reload, setData };
}
