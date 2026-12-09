// Test-only Worker: the real src/index.ts plus fixture implementations of
// the order seams, standing in for REL-400/403/405 until they land. The
// fixture directory holds synthetic orders only.
import worker from "../../src/index";
import { registerOrderDirectory, registerOrderGrantIssuer } from "../../src/orders/seams";

export const fixtures = {
  orders: new Map<string, { orderId: string; emailNorm: string }>(),
  grants: [] as { accountId: string; orderId: string; source: string; now: number }[],
  lookups: 0,
};

registerOrderDirectory({
  async findByNumber(_env, n) {
    fixtures.lookups += 1;
    return fixtures.orders.get(n) ?? null;
  },
});
registerOrderGrantIssuer({
  async attach(_env, g) {
    fixtures.grants.push(g);
  },
});

export default worker;
