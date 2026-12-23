// The Workflows engine stores the message of every failed step attempt, and
// shows it in the dashboard, outside our databases and their retention (#82).
// A driver, parser or supplier error can quote the address it choked on, so a
// step only ever fails with a code. The name is kept: the engine reads it to
// recognise NonRetryableError.
import { errorCode } from "../lib/log";
import type { StepRunner } from "./workflow.run";

function codeOnly(e: unknown): Error {
  const code = errorCode(e) ?? "error";
  const out = new Error(code);
  if (e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name)) out.name = e.name;
  out.stack = undefined;
  return Object.assign(out, { code });
}

/** `step` with every `do` callback failing by code only; other methods pass through. */
export function codeOnlyErrors(step: StepRunner): StepRunner {
  const run = (name: string, ...rest: unknown[]) => {
    const fn = rest.pop() as (...a: unknown[]) => Promise<unknown>;
    const guarded = async (...a: unknown[]) => {
      try {
        return await fn(...a);
      } catch (e) {
        throw codeOnly(e);
      }
    };
    return (step.do as (...a: unknown[]) => Promise<unknown>)(name, ...rest, guarded);
  };
  return new Proxy(step, {
    get(target, key) {
      if (key === "do") return run;
      const v = Reflect.get(target, key, target) as unknown;
      // Called on the target, not bound: the engine's step may be an RPC stub.
      return typeof v === "function" ? (...a: unknown[]) => (target as unknown as Record<PropertyKey, (...x: unknown[]) => unknown>)[key](...a) : v;
    },
  });
}
