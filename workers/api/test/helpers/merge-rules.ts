// Bundles the pieces handlers together with merge.ts so the registered
// rules can be read from one module instance.
import "../../src/consumer/pieces/handlers";
import { MERGE_RULES } from "../../src/consumer/merge";
export const rules = () => MERGE_RULES.slice();
