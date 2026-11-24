import { useEffect, useState } from 'react';
import type { Page } from '../shared/types';

export function usePagedList<T extends { id: number }>(
  load: ((page: number) => Promise<Page<T>>) | undefined,
  reportError: (message: string) => void,
  delay = 0,
) {
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  const [result, setResult] = useState<{
    load: typeof load;
    rows: T[];
    loading: boolean;
    next?: () => Promise<void>;
  }>();
  useEffect(() => {
    if (!load || !end) return;
    let active = true;
    let page = 1;
    const rows = new Map<number, T>();
    const fetchPage = async () => {
      setResult({ load, rows: [...rows.values()], loading: true });
      let hasNext = false;
      try {
        const result = await load(page);
        if (!active) return;
        for (const row of result.rows) rows.set(row.id, row);
        hasNext = result.hasNext;
        page++;
      } catch (error) {
        if (active) reportError(error instanceof Error ? error.message : String(error));
      } finally {
        if (active) {
          setResult({
            load,
            rows: [...rows.values()],
            loading: false,
            next: hasNext ? fetchPage : undefined,
          });
        }
      }
    };
    const timer = window.setTimeout(() => void fetchPage(), delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [load, end, reportError, delay]);

  const current = result?.load === load && end ? result : undefined;
  useEffect(() => {
    const next = current?.next;
    if (!end || !next) return;
    let watching = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!watching || !entry.isIntersecting) return;
      watching = false;
      observer.disconnect();
      void next();
    });
    observer.observe(end);
    return () => {
      watching = false;
      observer.disconnect();
    };
  }, [end, current]);

  return {
    rows: current?.rows ?? [],
    loading: Boolean(load) && (current?.loading ?? true),
    setEnd,
  };
}
