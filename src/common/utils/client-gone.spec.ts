import { abortsWhenClientGone, clientGone, CLIENT_GONE_STATUS, type Closable } from './client-gone';

const response = (over: Partial<Closable> = {}) => {
  let closed: () => void = () => undefined;
  const made: Closable & { close: () => void } = {
    writableFinished: false,
    destroyed: false,
    once: (_event: 'close', listener: () => void) => void (closed = listener),
    close: () => closed(),
    ...over,
  };
  return made;
};

describe('abortsWhenClientGone', () => {
  it('aborts when the response closes before it has been sent', () => {
    const made = response();
    const signal = abortsWhenClientGone(made);
    expect(signal.aborted).toBe(false);
    made.close();
    expect(signal.aborted).toBe(true);
  });

  it('does not abort when the response closes after it has been sent', () => {
    const made = response();
    const signal = abortsWhenClientGone(made);
    (made as { writableFinished: boolean }).writableFinished = true;
    made.close();
    expect(signal.aborted).toBe(false);
  });

  it('is aborted at once for a connection that had closed before it was asked for: its close has been emitted', () => {
    expect(abortsWhenClientGone(response({ destroyed: true })).aborted).toBe(true);
    expect(abortsWhenClientGone(response({ destroyed: true, writableFinished: true })).aborted).toBe(false);
  });
});

describe('clientGone', () => {
  it('ends the request with 499, which nobody reads', () => {
    expect(clientGone().getStatus()).toBe(CLIENT_GONE_STATUS);
    expect(CLIENT_GONE_STATUS).toBe(499);
  });
});
