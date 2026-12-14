import { createParamDecorator, HttpException, type ExecutionContext } from '@nestjs/common';

/*
 * THE CALLER WHO GAVE UP (g711 M1). Avbryt in the web aborts its request: the browser closes it, and the gateway would otherwise go on waiting for work whose answer nobody will read, holding
 * whatever the work holds (Fråga motorn's one question at a time for a school).
 */

/** The status a request whose caller has gone is ended with: nobody reads it, and it is what nginx writes for the same thing, so a log of the two says the same. */
export const CLIENT_GONE_STATUS = 499;

export function clientGone(): HttpException {
  return new HttpException('Anroparen avbröt innan svaret var klart.', CLIENT_GONE_STATUS);
}

/** What of an express response is read: whether it has been sent, and when its connection is closed. */
export interface Closable {
  readonly writableFinished: boolean;
  readonly destroyed: boolean;
  once(event: 'close', listener: () => void): unknown;
}

/**
 * A signal that aborts when the caller goes before the answer has been sent. The RESPONSE's close and not the request's: since Node 16 a request emits close once its body has been read, which would
 * abort every question as it was asked. A response closes when it has been sent too, so what tells the two apart is whether it was.
 */
export function abortsWhenClientGone(response: Closable): AbortSignal {
  const controller = new AbortController();
  const gone = () => {
    if (!response.writableFinished) controller.abort();
  };
  // A connection that was closed before this was asked for has emitted its close already.
  if (response.destroyed) gone();
  else response.once('close', gone);
  return controller.signal;
}

/**
 * The caller's going, as a signal, for a handler: `@ClientGone() gone: AbortSignal`. A decorator of its own and not `@Res`, which the route inventory and the OpenAPI document read as a handler
 * that writes a file of its own.
 */
export const ClientGone = createParamDecorator((_data: unknown, context: ExecutionContext): AbortSignal => abortsWhenClientGone(context.switchToHttp().getResponse<Closable>()));
