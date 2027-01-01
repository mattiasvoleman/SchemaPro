/**
 * How the school is reached, in the app: what was kept is shown before the gateway answers and when it does not, never to
 * somebody else, and the card stands on the screens that say "ring skolan".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { Alert, AppState, Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import type { SchoolContact } from '../services/schoolContact';

let mockAuth = { isAuthenticated: true, teacherId: 'u1' as string | null };
jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ authState: mockAuth }) }));
jest.mock('../context/LocaleContext', () => {
  const value = { t: require('../i18n').translatorFor('sv'), locale: 'sv' };
  return { useI18n: () => value };
});
jest.mock('../services/schoolContact', () => ({
  ...jest.requireActual('../services/schoolContact'),
  fetchSchoolContact: jest.fn(),
  keptSchoolContact: jest.fn(),
  keepSchoolContact: jest.fn(async () => undefined),
}));
jest.mock('../services/supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

import { SchoolContactProvider } from '../context/SchoolContactContext';
import { fetchSchoolContact, keepSchoolContact, keptSchoolContact } from '../services/schoolContact';
import { SecureTokenStore } from '../services/auth/secureTokenStore';
import { SchoolContactCard } from './SchoolContactCard';

type Tree = TestRenderer.ReactTestRenderer;
const ask = fetchSchoolContact as jest.Mock;
const kept = keptSchoolContact as jest.Mock;
const NEW: SchoolContact = { absencePhone: '010-123 45 67', phone: '010-123 45 00', email: 'skolan@example.com' };
const OLD: SchoolContact = { absencePhone: null, phone: '010-999 99 99', email: null };
let appState: ((state: string) => void) | null = null;

const ways = (tree: Tree) => tree.root.findAll((n) => (n.type as unknown) === 'View' && n.props.accessibilityRole === 'link').map((n) => n.props.accessibilityLabel);
const ui = (staff: boolean) => (
  <SchoolContactProvider>
    <SchoolContactCard staff={staff} />
  </SchoolContactProvider>
);
async function render(staff = false): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(ui(staff));
  });
  return tree;
}
const settle = () => act(async () => undefined);

beforeEach(() => {
  mockAuth = { isAuthenticated: true, teacherId: 'u1' };
  jest.clearAllMocks();
  ask.mockResolvedValue(NEW);
  kept.mockResolvedValue(null);
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
    appState = listener;
    return { remove: () => (appState = null) };
  }) as never);
});

it('says the ways the school has filled in, each named with what it is for, and keeps them', async () => {
  const tree = await render();
  await settle();
  expect(ways(tree)).toEqual(['Anmäl frånvaro på telefon: 010-123 45 67', 'Expeditionen: 010-123 45 00', 'Skolans e-post: skolan@example.com']);
  expect(keepSchoolContact).toHaveBeenCalledWith('u1', NEW);
  await act(async () => tree.unmount());
  const staff = await render(true);
  await settle();
  expect(ways(staff)).toEqual(['Expeditionen: 010-123 45 00', 'Skolans e-post: skolan@example.com']);
  await act(async () => staff.unmount());
});

it('draws nothing where nothing is filled in, and outside the provider', async () => {
  ask.mockResolvedValue({ absencePhone: null, phone: null, email: null });
  const tree = await render();
  await settle();
  expect(tree.toJSON()).toBeNull();
  await act(async () => tree.unmount());
  let bare!: Tree;
  await act(async () => {
    bare = TestRenderer.create(<SchoolContactCard />);
  });
  expect(bare.toJSON()).toBeNull();
  await act(async () => bare.unmount());
});

it('shows what was kept when the gateway does not answer, and the new one when it does', async () => {
  kept.mockResolvedValue(OLD);
  ask.mockRejectedValue(new Error('offline'));
  const tree = await render();
  await settle();
  expect(kept).toHaveBeenCalledWith('u1');
  expect(ways(tree)).toEqual(['Expeditionen: 010-999 99 99']);
  expect(keepSchoolContact).not.toHaveBeenCalled();
  ask.mockResolvedValue(NEW);
  await act(async () => appState!('background'));
  expect(ask).toHaveBeenCalledTimes(1);
  await act(async () => appState!('active'));
  expect(ways(tree)[0]).toBe('Anmäl frånvaro på telefon: 010-123 45 67');
  await act(async () => tree.unmount());
});

it('does not put what was kept over an answer that came first', async () => {
  let give!: (contact: SchoolContact) => void;
  kept.mockReturnValue(new Promise((resolve) => (give = resolve)));
  const tree = await render();
  await settle();
  await act(async () => give(OLD));
  expect(ways(tree)).toContain('Expeditionen: 010-123 45 00');
  await act(async () => tree.unmount());
});

it('shows nobody another’s school, and keeps no answer that comes after the sign-out', async () => {
  const tree = await render();
  await settle();
  let give!: (contact: SchoolContact) => void;
  ask.mockReturnValue(new Promise((resolve) => (give = resolve)));
  (keepSchoolContact as jest.Mock).mockClear();
  mockAuth = { isAuthenticated: true, teacherId: 'u2' };
  await act(async () => tree.update(ui(false)));
  expect(tree.toJSON()).toBeNull();
  mockAuth = { isAuthenticated: false, teacherId: null };
  await act(async () => tree.update(ui(false)));
  await act(async () => give(NEW));
  expect(tree.toJSON()).toBeNull();
  expect(keepSchoolContact).not.toHaveBeenCalled();
  expect(appState).toBeNull();
  await act(async () => tree.unmount());
});

it('keeps no answer that comes after the keychain was emptied, before the app has drawn the sign-out', async () => {
  const tree = await render();
  await settle();
  let give!: (contact: SchoolContact) => void;
  ask.mockReturnValue(new Promise((resolve) => (give = resolve)));
  await act(async () => appState!('active'));
  (keepSchoolContact as jest.Mock).mockClear();
  await SecureTokenStore.clearSession();
  await act(async () => give(NEW));
  expect(keepSchoolContact).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

it('dials the number, and says so where nothing can', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const tree = await render();
  await settle();
  const tap = () => act(async () => void tree.root.findAll((n) => n.props.accessibilityLabel === 'Expeditionen: 010-123 45 00' && typeof n.props.onPress === 'function')[0]!.props.onPress());
  await tap();
  expect(open).toHaveBeenCalledWith('tel:0101234500');
  expect(alert).not.toHaveBeenCalled();
  open.mockRejectedValue(new Error('no telephone'));
  await tap();
  expect(alert).toHaveBeenCalledWith('Kontakta skolan', 'Det gick inte att öppna härifrån: 010-123 45 00');
  await act(async () => tree.unmount());
});

it('stands on the screens that say to ring or ask the school, and the number is read when somebody is signed in', () => {
  const read = (...path: string[]) => readFileSync(join(__dirname, '..', '..', ...path), 'utf8');
  for (const [screen, card] of [
    ['settings/SettingsScreen.tsx', /<SchoolContactCard staff=\{staff\} \/>/g],
    ['absence/OwnAbsenceScreen.tsx', /<SchoolContactCard staff \/>/g],
    ['guardian/ChildAttendanceScreen.tsx', /<SchoolContactCard \/>/g],
  ] as const) {
    expect([screen, read('src', 'screens', screen).match(card)?.length]).toEqual([screen, 1]);
  }
  // While it loads too.
  expect(read('src', 'screens', 'guardian/GuardianHomeScreen.tsx').match(/<SchoolContactCard \/>/g)).toHaveLength(2);
  // With the form, and where the school does not have the pupil as of age.
  expect(read('src', 'screens', 'student/StudentAbsenceScreen.tsx').match(/<SchoolContactCard \/>/g)).toHaveLength(2);
  expect(read('app', '_layout.tsx')).toMatch(/<AuthProvider>\s*<SchoolContactProvider>/);
});
