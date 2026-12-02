import { isNativeApp } from "@/lib/capacitor";

export const DEFAULT_TEST_REWARDED_AD_ID = "ca-app-pub-3940256099942544/5224354917";

export function getRewardedAdUnitId(): string {
  return process.env.NEXT_PUBLIC_ADMOB_REWARDED_ID?.trim() || DEFAULT_TEST_REWARDED_AD_ID;
}

let initialized = false;

/**
 * Prepares and displays an opt-in AdMob Rewarded Video ad inside the native
 * Capacitor Android shell, passing `ssv.userId` so Google AdMob SSV credits
 * the student server-side. Returns true if a reward was earned.
 */
export async function showRewardedQcmAd(userId: string): Promise<boolean> {
  if (!isNativeApp()) return false;

  const adId = getRewardedAdUnitId();
  const isTesting = adId === DEFAULT_TEST_REWARDED_AD_ID;
  const { AdMob } = await import("@capacitor-community/admob");

  if (!initialized) {
    await AdMob.initialize({ initializeForTesting: isTesting });
    initialized = true;
  }

  await AdMob.prepareRewardVideoAd({
    adId,
    isTesting,
    ssv: { userId },
  });

  const reward = await AdMob.showRewardVideoAd();
  return Boolean(reward && (typeof reward.amount !== "number" || reward.amount > 0));
}
