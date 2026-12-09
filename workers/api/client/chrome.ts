/**
 * Site chrome for the `ga` layout on maker and shared pages: the account
 * slot in the header and the small-screen menu. The slot (REL-107, #49) is
 * decided by lib/accountSlot.ts from the header's section: maker pages show
 * "Maker sign-in" or "@handle Dashboard →"; shared pages show "Sign in" to
 * /account/, member links for a consumer member, or the maker slot. Nothing
 * here is required for a page to work, and nothing waits for ga-auth.js.
 */
import { menu, searchShortcut } from "./lib/chromeCommon";
import { headerAccount } from "./lib/headerAccount";

menu();
searchShortcut();
void headerAccount({ consumer: true, maker: true });
