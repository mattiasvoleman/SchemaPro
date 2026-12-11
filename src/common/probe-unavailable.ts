import { ServiceUnavailableException } from '@nestjs/common';

/**
 * A health probe's 503. Railway asks until it gets a 2xx, so a deploy that cannot become ready makes many of these: the exception filter writes each as ONE line
 * with `reason` (no stack, which says nothing about why a database does not answer), and the response says no more than the message.
 */
export class ProbeUnavailableException extends ServiceUnavailableException {
  constructor(
    message: string,
    /** What the log says: why the probe failed, never a driver's message (it can hold the connection string). */
    readonly reason: string,
  ) {
    super(message);
  }
}
