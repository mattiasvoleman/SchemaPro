#!/usr/bin/env python3
"""What the longest stretch of a .cpuprofile taken by loop-stall-meter.cjs was made of: the functions of the built API and the self time, in that window.

usage: python3 scripts/bench/loop-stall-profile.py <file.cpuprofile> [how-many-stretches] [another profile of the same process, for its clock]

The sampler's clock and performance.now() differ by a constant for one process, found from the marker; a profile whose marker the compiler swallowed borrows another's.
"""
from __future__ import annotations

import json
import sys
from collections import Counter


def clock_of(profile) -> float | None:
    """The sampler's microseconds minus performance.now() in microseconds, from the marker."""
    nodes = {node['id']: node for node in profile['nodes']}
    parent = {child: node['id'] for node in profile['nodes'] for child in node.get('children', [])}
    at = profile['startTime']
    for delta, sample in zip(profile['timeDeltas'], profile['samples']):
        at += delta
        node_id = sample
        while node_id is not None:
            if nodes[node_id]['callFrame']['functionName'] == 'stallMarker':
                return at - profile['markerAt'] * 1000
            node_id = parent.get(node_id)
    return None


def main() -> None:
    profile = json.load(open(sys.argv[1]))
    nodes = {node['id']: node for node in profile['nodes']}
    parent = {child: node['id'] for node in profile['nodes'] for child in node.get('children', [])}

    def stack(node_id):
        while node_id is not None:
            yield nodes[node_id]['callFrame']
            node_id = parent.get(node_id)

    def name(frame):
        url = frame['url']
        short = url.split('/dist/')[-1] if '/dist/' in url else url.split('/node_modules/')[-1]
        return f"{frame['functionName'] or '(anonym)'} {short}:{frame['lineNumber'] + 1}" if url else frame['functionName']

    at, times = profile['startTime'], []
    for delta in profile['timeDeltas']:
        at += delta
        times.append(at)
    offset = clock_of(profile)
    if offset is None and len(sys.argv) > 3:
        offset = clock_of(json.load(open(sys.argv[3])))
    if offset is None:
        sys.exit('no sample of stallMarker: the stretches cannot be placed (pass another profile of the same process)')
    gaps = sorted(profile['gaps'] or [], key=lambda gap: -gap['gap'])
    print(f'{len(gaps)} stretches over 30 ms; over 100 ms: ' + ', '.join(str(round(g['gap'])) for g in gaps if g['gap'] > 100))
    for gap in gaps[: int(sys.argv[2]) if len(sys.argv) > 2 else 1]:
        low, high = (gap['end'] - gap['gap']) * 1000 + offset, gap['end'] * 1000 + offset
        inside = [s for t, s in zip(times, profile['samples']) if low <= t <= high]
        inclusive, own = Counter(), Counter()
        for sample in inside:
            frames = list(stack(sample))
            own[name(frames[0])] += 1
            for frame in {name(f) for f in frames if '/dist/' in f['url']}:
                inclusive[frame] += 1
        total = max(len(inside), 1)
        print(f"\n== {round(gap['gap'])} ms, {len(inside)} samples\n-- the API's own functions, share of the stretch (inclusive)")
        for key, count in inclusive.most_common(18):
            print(f'{100 * count / total:5.0f} %  {key}')
        start_ms, end_ms = gap['end'] - gap['gap'], gap['end']
        events = sorted(
            [(sent, 'sent    ', rows, text) for sent, _, rows, text in profile.get('statements') or [] if start_ms - 5 <= sent <= end_ms]
            + [(answered, 'answered', rows, text) for _, answered, rows, text in profile.get('statements') or [] if start_ms - 5 <= answered <= end_ms]
        )
        print('-- statements in the stretch: milliseconds into it, sent or answered, rows')
        for at_ms, what, rows, text in events[:40]:
            print(f'{at_ms - start_ms:7.0f} {what} {rows:6d}  {text}')
        print('-- in order: the innermost function of the API (or the package that had the processor), and how long')
        segments = []
        for sample in inside:
            frames = list(stack(sample))
            inner = next((name(f) for f in frames if '/dist/' in f['url']), None)
            if inner is None:
                url = frames[0]['url']
                inner = ('@' + url.split('/node_modules/')[-1].split('/')[0]) if '/node_modules/' in url else frames[0]['functionName']
            if segments and segments[-1][0] == inner:
                segments[-1][1] += 1
            else:
                segments.append([inner, 1])
        long_ones = [(n, c) for n, c in segments if c >= max(3, total // 40)]
        for segment, count in long_ones[:40]:
            print(f'{count:5d}    {segment}')
        print('-- where the processor was (self)')
        for key, count in own.most_common(10):
            print(f'{100 * count / total:5.0f} %  {key}')


main()
