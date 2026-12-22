// The error report of a consumer page (REL-510a, #40). These pages draw health
// data, so an error's text never leaves them: only its name, stack frames and
// the page id do. The Worker applies the same rules again.
import { errorFrames, pageId, safeErrorName, safeFrames } from "../../src/lib/clientReport";

export function consumerReport(page: string, stack: string, name?: string): object {
  return { name: safeErrorName(name), frames: safeFrames(errorFrames(stack)), page: pageId(page) };
}
