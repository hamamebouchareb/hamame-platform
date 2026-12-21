import { redirect } from "next/navigation";

// The student jeton wallet UI was retired in favour of Packs. Old links, bookmarks and
// hosted-checkout returns (/wallet?order=…) land on /offres instead of a 404; pending
// Chargily orders are still settled server-side by POST /api/wallet/chargily/webhook.
export default function WalletPage(): never {
  redirect("/offres");
}
