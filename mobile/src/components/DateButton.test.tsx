/**
 * The date picker by tapping (A1): what the field shows and says, which days can be chosen, and that a tap hands the day to the screen.
 */

import React from 'react';
import { Modal } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../i18n';
import { DateButton } from './DateButton';

jest.mock('../context/LocaleContext', () => {
  const value = { t: require('../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});

const t = translatorFor('sv');

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

/** The host button a screen reader reads as `label`. */
const button = (tree: Tree, label: string): Instance =>
  tree.root.find((n) => typeof n.type !== 'string' && n.props.accessibilityLabel === label && typeof n.props.onPress === 'function');
const has = (tree: Tree, label: string): boolean =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label).length > 0;
const press = async (tree: Tree, label: string): Promise<void> => {
  await act(async () => {
    button(tree, label).props.onPress();
  });
};

const FIELD = t('picker.fieldA11y', { label: 'Från dag', value: 'tisdag 23 mars 2027' });

let tree: Tree;
const onChange = jest.fn();

async function open(props: Partial<React.ComponentProps<typeof DateButton>> = {}): Promise<void> {
  await act(async () => {
    tree = TestRenderer.create(<DateButton label="Från dag" value="2027-03-23" onChange={onChange} {...props} />);
  });
}

afterEach(async () => {
  await act(async () => tree.unmount());
});

describe('DateButton', () => {
  it('is a button that says the field and the day in full, with no calendar until it is tapped', async () => {
    await open();
    expect(button(tree, FIELD).props.accessibilityHint).toBe(t('picker.openCalendar'));
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);
    expect(tree.root.findAll((n) => (n.type as unknown) === 'TextInput')).toHaveLength(0);
  });

  it('opens on the month of its day, marks it, and hands over the day that is tapped', async () => {
    await open();
    await press(tree, FIELD);
    expect(button(tree, 'tisdag 23 mars 2027').props.accessibilityState).toEqual({ selected: true, disabled: false });
    await press(tree, 'fredag 26 mars 2027');
    expect(onChange).toHaveBeenCalledWith('2027-03-26');
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);
  });

  it('goes to the next and the previous month, and closes without choosing', async () => {
    await open();
    await press(tree, FIELD);
    await press(tree, t('picker.nextMonth'));
    expect(has(tree, 'torsdag 1 april 2027')).toBe(true);
    expect(has(tree, 'tisdag 23 mars 2027')).toBe(false);
    await press(tree, t('picker.previousMonth'));
    await press(tree, t('picker.previousMonth'));
    expect(has(tree, 'måndag 1 februari 2027')).toBe(true);
    await act(async () => {
      tree.root.findByType(Modal).props.onRequestClose();
    });
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers no day outside its bounds, and goes to no month that has none', async () => {
    await open({ min: '2027-03-22', max: '2027-04-02' });
    await press(tree, FIELD);
    expect(button(tree, 'söndag 21 mars 2027').props.disabled).toBe(true);
    expect(button(tree, 'måndag 22 mars 2027').props.disabled).toBe(false);
    expect(button(tree, t('picker.previousMonth')).props.disabled).toBe(true);
    await press(tree, t('picker.nextMonth'));
    expect(button(tree, 'fredag 2 april 2027').props.disabled).toBe(false);
    expect(button(tree, 'lördag 3 april 2027').props.disabled).toBe(true);
    expect(button(tree, t('picker.nextMonth')).props.disabled).toBe(true);
  });

  it('opens on the first day that can be chosen when its own day is before it', async () => {
    await open({ min: '2027-05-03' });
    await press(tree, FIELD);
    expect(has(tree, 'måndag 3 maj 2027')).toBe(true);
  });
});
