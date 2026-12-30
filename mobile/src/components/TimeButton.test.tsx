/**
 * The time picker by tapping (A1): the hour and the minute are chips, and each tap hands the screen the whole time.
 */

import React, { useState } from 'react';
import { Modal } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../i18n';
import { TimeButton } from './TimeButton';

jest.mock('../context/LocaleContext', () => {
  const value = { t: require('../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});

const t = translatorFor('sv');

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const button = (tree: Tree, label: string): Instance =>
  tree.root.find((n) => typeof n.type !== 'string' && n.props.accessibilityLabel === label && typeof n.props.onPress === 'function');
const press = async (tree: Tree, label: string): Promise<void> => {
  await act(async () => {
    button(tree, label).props.onPress();
  });
};

const seen = jest.fn();

function Held(): React.JSX.Element {
  const [value, setValue] = useState('08:00');
  return (
    <TimeButton
      label="Borta från"
      value={value}
      onChange={(next) => {
        seen(next);
        setValue(next);
      }}
    />
  );
}

describe('TimeButton', () => {
  it('opens the hours and the minutes, keeps the other half of the time, and closes on done', async () => {
    let tree!: Tree;
    await act(async () => {
      tree = TestRenderer.create(<Held />);
    });
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);
    await press(tree, t('picker.fieldA11y', { label: 'Borta från', value: '08:00' }));
    expect(button(tree, t('picker.hourA11y', { hour: '08' })).props.accessibilityState).toEqual({ selected: true });

    await press(tree, t('picker.hourA11y', { hour: '13' }));
    await press(tree, t('picker.minuteA11y', { minute: '45' }));
    expect(seen.mock.calls).toEqual([['13:00'], ['13:45']]);
    expect(button(tree, t('picker.minuteA11y', { minute: '45' })).props.accessibilityState).toEqual({ selected: true });

    await act(async () => {
      tree.root.find((n) => typeof n.props.onPress === 'function' && n.findAll((c) => (c.type as unknown) === 'Text' && c.props.children === t('picker.done')).length > 0 && n.props.accessibilityRole === 'button').props.onPress();
    });
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  it('keeps the minutes when another hour is tapped', async () => {
    let tree!: Tree;
    await act(async () => {
      tree = TestRenderer.create(<Held />);
    });
    await press(tree, t('picker.fieldA11y', { label: 'Borta från', value: '08:00' }));
    await press(tree, t('picker.minuteA11y', { minute: '45' }));
    await press(tree, t('picker.hourA11y', { hour: '13' }));
    expect(seen).toHaveBeenLastCalledWith('13:45');
    await act(async () => tree.unmount());
  });
});
