import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

/**
 * How many times a tap has asked the Schema tab for "Kommande": comingTarget
 * (services/auth/appGate.ts) names the view in the route, and it is taken off
 * the route once heard, so that the next tap is heard too. 0 before any.
 */
export function useComingAsked(): number {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const router = useRouter();
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (view !== 'coming') return;
    setAsked((count) => count + 1);
    router.setParams({ view: undefined });
  }, [view, router]);
  return asked;
}
