import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { localDate } from '../../i18n/format';
import { ApiError } from '../../services/api';
import { fetchFamilyComing, longerRange, type ComingRange, type FamilyComing } from '../../services/familyComing';

/**
 * One pupil's "Kommande" as the screen holds it. Nothing of it is kept on the
 * phone: it lives while the screen does.
 *
 * Asked only while the view is chosen, since every read is logged. A read that
 * fails leaves the rows already there; one the gateway refuses (403, 404) takes
 * them down. Another child is emptied before it is asked for, and a late answer
 * about the one left is dropped. The list is read again when the app comes to
 * the front on another day than it was read.
 */
export function useFamilyComing(studentId: string, active: boolean) {
  const [answer, setAnswer] = useState<FamilyComing | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // null is the gateway's own range; "four weeks more" and another try at it ask for this one.
  const range = useRef<ComingRange | null>(null);
  const asked = useRef(0);
  // The phone's day of the last read that answered.
  const readOn = useRef<string | null>(null);

  const reload = useCallback(async () => {
    const ticket = ++asked.current;
    setBusy(true);
    try {
      const next = await fetchFamilyComing(studentId, range.current);
      if (ticket !== asked.current) return;
      readOn.current = localDate();
      setAnswer(next);
      setFailed(false);
    } catch (error) {
      if (ticket !== asked.current) return;
      // Not a session that could not be renewed (401), which is what a poor connection looks like once the token has run out.
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) setAnswer(null);
      setFailed(true);
    }
    setBusy(false);
  }, [studentId]);

  useEffect(() => {
    asked.current += 1;
    range.current = null;
    readOn.current = null;
    setAnswer(null);
    setFailed(false);
    setBusy(false);
  }, [studentId]);

  useEffect(() => {
    if (!active) return undefined;
    void reload();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && readOn.current !== null && readOn.current !== localDate()) void reload();
    });
    return () => subscription.remove();
  }, [active, reload]);

  // Only an answer about the child on screen.
  const shown = answer && answer.student.id === studentId ? answer : null;

  const showMore = useCallback(() => {
    if (!shown) return;
    range.current = longerRange(shown);
    void reload();
  }, [shown, reload]);

  return { shown, failed, busy, reload, showMore };
}
