import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, isSessionFailure } from "./api";
import { dataIsStale } from './data-freshness.mjs';
const Context = createContext();
export const useTrading = () => useContext(Context);
export function TradingProvider({ children, onLogout }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(null),
    [loading, setLoading] = useState(true),
    [lastUpdatedAt, setLastUpdatedAt] = useState(null),
    [now, setNow] = useState(Date.now()),
    flight = useRef(null),
    mounted = useRef(true);
  const refresh = useCallback(({afterCurrent=false}={}) => {
    if (flight.current) return afterCurrent
      ? flight.current.catch(()=>{}).then(()=>refresh())
      : flight.current;
    const request = (async () => {
      try {
        const result = await api.get("/overview", { timeout: 20000 });
        if (mounted.current) {
          setData(result);
          api.mode = result.mode;
          setError(null);
          const at = Date.now();
          setLastUpdatedAt(at); setNow(at);
          api.lastOverviewAt = at; api.overviewFailed = false;
        }
        return result;
      } catch (e) {
        if (isSessionFailure(e)) onLogout();
        else if (mounted.current) { setError(e); api.overviewFailed = true; }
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
    const freshnessTimer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      clearInterval(freshnessTimer);
    };
  }, [refresh]);
  return (
    <Context.Provider value={{ data, error, loading, refresh, lastUpdatedAt, now, stale: dataIsStale(lastUpdatedAt, Boolean(error), now) }}>
      {children}
    </Context.Provider>
  );
}
export function useApiResource(url, refreshKey = null) {
  const [data, setData] = useState(null),
    [dataUrl,setDataUrl]=useState(null),
    [error, setError] = useState(null),
    [loading, setLoading] = useState(true),
    epoch = useRef(0);
  const reload = useCallback(async ({ background = false } = {}) => {
    const current = ++epoch.current;
    if (!background) setLoading(true);
    try {
      const result = await api.get(url);
      if (epoch.current === current) {
        setData(result);
        setDataUrl(url);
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
  const previousRefreshKey = useRef(refreshKey);
  useEffect(() => {
    if (previousRefreshKey.current === refreshKey) return;
    previousRefreshKey.current = refreshKey;
    void reload({ background: true }).catch(() => {});
  }, [refreshKey, reload]);
  return { data, dataUrl, error, loading, reload, setData };
}
