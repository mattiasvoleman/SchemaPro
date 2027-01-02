import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSchoolMenu, menuMissing } from '../../services/schoolMenu';

export interface ShownMenu {
  /** The dishes of the days asked for, by date; empty until they are read, and for a school that has written none. */
  readonly dishes: ReadonlyMap<string, string>;
  /** The last read of these days failed. A gateway without a menu is not a failure. */
  readonly failed: boolean;
  /** Reads the same days again: a pull to refresh. Never rejects. */
  reload(): Promise<void>;
}

interface Read {
  readonly key: string;
  readonly dishes: ReadonlyMap<string, string>;
  readonly failed: boolean;
}

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * The menu beside a schedule, read on its own: the schedule never waits for it and is never taken down by it.
 *
 * `whose` is the schedule it stands beside. What was read for another child or other days is never shown: a new one is
 * empty until its own answer, and a late answer for one that was left is dropped. A read of the same days that fails
 * leaves the dishes there.
 */
export function useSchoolMenu(from: string | null, to: string | null, whose: string | null): ShownMenu {
  const [read, setRead] = useState(null as Read | null);
  const asked = useRef(0);
  const key = from && to && whose ? `${whose}|${from}|${to}` : null;

  const reload = useCallback(async (): Promise<void> => {
    if (!key || !from || !to) return;
    const ticket = ++asked.current;
    try {
      const answer = await fetchSchoolMenu(from, to);
      if (ticket !== asked.current) return;
      setRead({ key, dishes: new Map(answer.days.map((day) => [day.date, day.text])), failed: false });
    } catch (error) {
      if (ticket !== asked.current) return;
      if (menuMissing(error)) setRead({ key, dishes: NONE, failed: false });
      else setRead((last) => ({ key, dishes: last?.key === key ? last.dishes : NONE, failed: true }));
    }
  }, [key, from, to]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const current = read && read.key === key ? read : null;
  return { dishes: current?.dishes ?? NONE, failed: current?.failed ?? false, reload };
}
