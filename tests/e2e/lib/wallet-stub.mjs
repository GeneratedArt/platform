// An EIP-1193 `window.ethereum` stub backed by a secp256k1 key generated in
// the test process. Every call is recorded in window.__walletCalls so a test
// can prove the wallet was (or was not) asked to do anything.
import { createRequire } from "node:module";
import { join } from "node:path";
import { ROOT } from "./harness.mjs";

const require = createRequire(join(ROOT, "workers/api/package.json"));

export async function installWallet(page) {
  const { generatePrivateKey, privateKeyToAccount } = await import(require.resolve("viem/accounts"));
  const account = privateKeyToAccount(generatePrivateKey());
  await page.exposeFunction("__walletSign", async (hexMessage) =>
    account.signMessage({ message: { raw: hexMessage } }));
  await page.addInitScript((address) => {
    window.__walletCalls = [];
    window.ethereum = {
      async request({ method, params }) {
        window.__walletCalls.push(method);
        switch (method) {
          case "eth_requestAccounts":
          case "eth_accounts": return [address];
          case "eth_chainId": return "0x1";
          case "personal_sign": return window.__walletSign(params[0]);
          default: throw new Error("wallet stub: unsupported " + method);
        }
      },
      on() {}, removeListener() {},
    };
  }, account.address);
  return account;
}
