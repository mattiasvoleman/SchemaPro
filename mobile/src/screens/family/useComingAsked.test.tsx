/**
 * A tap on the notice of Kommande's daily summary names the view in the route: each one is counted, and the name is taken off the route so that the next is heard.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useComingAsked } from './useComingAsked';

let mockParams: { view?: string } = {};
const mockSetParams = jest.fn((next: { view?: string }) => {
  mockParams = next;
});
jest.mock('expo-router', () => {
  const router = { setParams: (next: { view?: string }) => mockSetParams(next) };
  return { useLocalSearchParams: () => mockParams, useRouter: () => router };
});

const heard: number[] = [];
function Probe({ tap: _tap }: { tap: number }): null {
  heard.push(useComingAsked());
  return null;
}

describe('useComingAsked', () => {
  it('counts each tap that names Kommande, and nothing else', async () => {
    let tree!: TestRenderer.ReactTestRenderer;
    const draw = (tap: number) => act(async () => tree.update(<Probe tap={tap} />));
    await act(async () => {
      tree = TestRenderer.create(<Probe tap={0} />);
    });
    expect(heard.at(-1)).toBe(0);

    mockParams = { view: 'coming' };
    await draw(1);
    expect(heard.at(-1)).toBe(1);
    expect(mockSetParams).toHaveBeenLastCalledWith({ view: undefined });
    await draw(2);
    expect(heard.at(-1)).toBe(1);

    mockParams = { view: 'coming' };
    await draw(3);
    expect(heard.at(-1)).toBe(2);

    mockParams = { view: 'week' };
    await draw(4);
    expect(heard.at(-1)).toBe(2);
    expect(mockSetParams).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });
});
