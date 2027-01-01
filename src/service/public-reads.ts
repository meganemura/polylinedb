// Says why a public GitHub read failed. Workers share outgoing addresses, so a refusal is often about the
// address and not about this board: without the status and the remaining limit, a log cannot tell the two apart.
export class ReadFailure extends Error {
  readonly reason:string;
  readonly response?:Response;
  constructor(reason:string,response?:Response) { super(reason); this.reason=reason; this.response=response; }
}

/** One warning for each failed repository. Response bodies and request headers stay out of it. */
export function warnReadFailure(event:string,repository:string,error:unknown) {
  const response=error instanceof ReadFailure ? error.response : undefined;
  const header=(name:string)=>response?.headers.get(name)?.slice(0,64)??undefined;
  console.warn({event,repository,
    reason:error instanceof ReadFailure ? error.reason : error instanceof Error && error.name==='TimeoutError' ? 'timeout' : 'network',
    status:response?.status,remaining:header('x-ratelimit-remaining'),reset:header('x-ratelimit-reset'),retry_after:header('retry-after')});
}
