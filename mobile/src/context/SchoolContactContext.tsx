import React, { createContext, useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { fetchSchoolContact, keepSchoolContact, keptSchoolContact, type SchoolContact } from '../services/schoolContact';
import { SecureTokenStore } from '../services/auth/secureTokenStore';
import { useAuth } from './AuthContext';

const SchoolContactContext = createContext<SchoolContact | null>(null);

/**
 * How the school is reached, read when somebody is signed in and not when a screen asks for it: the screens that say
 * "ring skolan" say it when there is no network to read a number with. What this person was last answered stands until the
 * gateway answers, and when it does not.
 */
export function SchoolContactProvider({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const { authState } = useAuth();
  const userId = authState.isAuthenticated ? authState.teacherId : null;
  const [held, setHeld] = useState<{ readonly userId: string; readonly contact: SchoolContact } | null>(null);

  useEffect(() => {
    if (!userId) return undefined;
    let here = true;
    const read = async (): Promise<void> => {
      const before = SecureTokenStore.sessionsCleared();
      try {
        const contact = await fetchSchoolContact();
        // `here` turns false only at the next render, after the sign-out has emptied the keychain.
        if (!here || before !== SecureTokenStore.sessionsCleared()) return;
        setHeld({ userId, contact });
        await keepSchoolContact(userId, contact);
      } catch {
        // What was kept stands.
      }
    };
    void keptSchoolContact(userId).then((contact) => {
      if (here && contact) setHeld((now) => (now?.userId === userId ? now : { userId, contact }));
    });
    void read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => {
      here = false;
      subscription.remove();
    };
  }, [userId]);

  // Drawn for the one it was answered to alone, also in the render before the effect has run.
  return <SchoolContactContext.Provider value={held && held.userId === userId ? held.contact : null}>{children}</SchoolContactContext.Provider>;
}

/** null while nothing is known, and outside the provider. */
export const useSchoolContact = (): SchoolContact | null => useContext(SchoolContactContext);
