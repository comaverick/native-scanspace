import { useCallback, useEffect, useRef, useState } from 'react';

/** Loads data for a screen and again when `load` changes. An answer that comes late never replaces a newer one. */
export function useLoad(load) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await load();
      if (mine !== latest.current) return;
      setData(result);
      setError('');
    } catch (err) {
      if (mine === latest.current) setError(err.message);
    }
  }, [load]);
  useEffect(() => {
    refresh();
    return () => { latest.current += 1; };
  }, [refresh]);
  return { data, error, refresh };
}
