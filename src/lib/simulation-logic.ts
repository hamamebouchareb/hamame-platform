import { createHash } from "node:crypto";

export type SimulationAccessMode = "public_free" | "pack_required";
export type SimulationScope = "all" | "annales";

export interface SimulationConfig {
  accessMode: SimulationAccessMode;
  scope: SimulationScope;
  moduleIds: string[];
}

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  accessMode: "public_free",
  scope: "all",
  moduleIds: [],
};

const SIM_CFG_MARKER_PREFIX = "<!--HAMAME_SIM_CFG:";
const SIM_CFG_MARKER_SUFFIX = "-->";
const SIM_CFG_MARKER_REGEX = /\s*<!--HAMAME_SIM_CFG:([\s\S]*?)-->\s*$/;
const SIM_CFG_MARKER_GLOBAL_REGEX = /\s*<!--HAMAME_SIM_CFG:[\s\S]*?-->\s*/g;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSimulationConfig(raw: Partial<SimulationConfig> | null | undefined): SimulationConfig {
  const accessMode: SimulationAccessMode =
    raw?.accessMode === "pack_required" ? "pack_required" : "public_free";
  const scope: SimulationScope = raw?.scope === "annales" ? "annales" : "all";
  const moduleIds: string[] = [];
  if (Array.isArray(raw?.moduleIds)) {
    const seen = new Set<string>();
    for (const item of raw.moduleIds) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (UUID_REGEX.test(trimmed) && !seen.has(trimmed)) {
          seen.add(trimmed);
          moduleIds.push(trimmed);
        }
      }
      if (moduleIds.length >= 30) break;
    }
  }
  return { accessMode, scope, moduleIds };
}

export function parseSimulationDescription(raw: string | null | undefined): {
  description: string | null;
  config: SimulationConfig;
} {
  if (!raw || typeof raw !== "string") {
    return { description: null, config: { ...DEFAULT_SIMULATION_CONFIG, moduleIds: [] } };
  }

  let config: SimulationConfig = { ...DEFAULT_SIMULATION_CONFIG, moduleIds: [] };
  const match = SIM_CFG_MARKER_REGEX.exec(raw);
  if (match && match[1]) {
    try {
      const parsed = JSON.parse(match[1]) as Partial<SimulationConfig>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        config = normalizeSimulationConfig(parsed);
      }
    } catch {
      config = { ...DEFAULT_SIMULATION_CONFIG, moduleIds: [] };
    }
  }

  const stripped = raw.replace(SIM_CFG_MARKER_GLOBAL_REGEX, "").trim();
  return {
    description: stripped.length > 0 ? stripped : null,
    config,
  };
}

export function serializeSimulationDescription(
  description: string | null | undefined,
  config: Partial<SimulationConfig> | null | undefined
): string | null {
  const cleaned =
    typeof description === "string"
      ? description.replace(SIM_CFG_MARKER_GLOBAL_REGEX, "").trim()
      : "";
  const normalized = normalizeSimulationConfig(config);
  const isDefault =
    normalized.accessMode === DEFAULT_SIMULATION_CONFIG.accessMode &&
    normalized.scope === DEFAULT_SIMULATION_CONFIG.scope &&
    normalized.moduleIds.length === 0;

  if (isDefault) {
    return cleaned.length > 0 ? cleaned : null;
  }

  const marker = `${SIM_CFG_MARKER_PREFIX}${JSON.stringify(normalized)}${SIM_CFG_MARKER_SUFFIX}`;
  return cleaned.length > 0 ? `${cleaned}\n${marker}` : marker;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function selectDeterministicQuestionIds(
  simulationId: string,
  candidateIds: string[],
  count: number
): string[] {
  const limit = Math.min(Math.max(0, Math.floor(count)), 200);
  if (limit === 0 || candidateIds.length === 0) return [];

  const unique = [...new Set(candidateIds)];
  const ranked = unique
    .map((id) => ({ id, hash: sha256Hex(`${simulationId}:${id}`) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.id < b.id ? -1 : 1));

  return ranked.slice(0, Math.min(limit, ranked.length)).map((entry) => entry.id);
}

export function shuffleForStudent(
  simulationId: string,
  userId: string,
  questionIds: string[]
): string[] {
  if (questionIds.length <= 1) return [...questionIds];

  return questionIds
    .map((id) => ({ id, hash: sha256Hex(`${simulationId}:${userId}:${id}`) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.id < b.id ? -1 : 1))
    .map((entry) => entry.id);
}

export function selectAdaptiveQuestionIds(params: {
  missedIds: string[];
  unseenIds: string[];
  masteredIds: string[];
  count: number;
}): { ids: string[]; usedFallback: boolean } {
  const target = Math.max(0, Math.floor(params.count));
  if (target === 0) {
    return { ids: [], usedFallback: params.missedIds.length === 0 };
  }

  // Deduplicate across pools with priority: missed > unseen > mastered.
  const seen = new Set<string>();
  const missed: string[] = [];
  for (const id of params.missedIds) {
    if (!seen.has(id)) {
      seen.add(id);
      missed.push(id);
    }
  }
  const unseen: string[] = [];
  for (const id of params.unseenIds) {
    if (!seen.has(id)) {
      seen.add(id);
      unseen.push(id);
    }
  }
  const mastered: string[] = [];
  for (const id of params.masteredIds) {
    if (!seen.has(id)) {
      seen.add(id);
      mastered.push(id);
    }
  }

  const usedFallback = missed.length === 0;
  const totalAvailable = missed.length + unseen.length + mastered.length;
  const finalTarget = Math.min(target, totalAvailable);

  const missedQuota = Math.round(finalTarget * 0.5);
  const unseenQuota = Math.round(finalTarget * 0.3);
  const masteredQuota = Math.max(0, finalTarget - missedQuota - unseenQuota);

  const pickedMissed = missed.slice(0, missedQuota);
  const pickedUnseen = unseen.slice(0, unseenQuota);
  const pickedMastered = mastered.slice(0, masteredQuota);

  const result: string[] = [...pickedMissed, ...pickedUnseen, ...pickedMastered];
  let shortfall = finalTarget - result.length;

  // Fill any shortfall cleanly from remaining pools: unseen -> missed -> mastered.
  if (shortfall > 0) {
    const remUnseen = unseen.slice(pickedUnseen.length);
    const take = remUnseen.slice(0, shortfall);
    result.push(...take);
    shortfall -= take.length;
  }
  if (shortfall > 0) {
    const remMissed = missed.slice(pickedMissed.length);
    const take = remMissed.slice(0, shortfall);
    result.push(...take);
    shortfall -= take.length;
  }
  if (shortfall > 0) {
    const remMastered = mastered.slice(pickedMastered.length);
    const take = remMastered.slice(0, shortfall);
    result.push(...take);
  }

  return { ids: result, usedFallback };
}

export function computeFairRemainingSeconds(
  endsAt: Date,
  durationMinutes: number,
  now: Date = new Date()
): number {
  const maxSeconds = Math.max(60, Math.floor(durationMinutes * 60));
  const rawRemaining = Math.floor((endsAt.getTime() - now.getTime()) / 1000);
  return Math.min(maxSeconds, Math.max(60, rawRemaining));
}

export function formatLeaderboardDisplayName(fullName: string | null | undefined): string {
  if (!fullName || typeof fullName !== "string") return "Étudiant";
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return "Étudiant";
  if (parts.length === 1) return parts[0];
  const firstName = parts[0];
  const initial = parts[1].charAt(0).toUpperCase();
  return `${firstName} ${initial}.`;
}

export interface LeaderboardEntryInput {
  userId: string;
  fullName: string | null;
  facultyName: string | null;
  scorePercent: number;
  durationSeconds: number;
  completedAt: Date;
}

export interface LeaderboardDistributionBucket {
  label: "<10" | "10-12" | "12-14" | "14-16" | "16+";
  count: number;
}

export interface LeaderboardTopRow {
  rank: number;
  displayName: string;
  facultyName: string | null;
  scorePercent: number;
  scoreOutOf20: number;
  durationSeconds: number;
  isMe: boolean;
}

export interface LeaderboardMeSummary {
  rank: number;
  total: number;
  percentileTop: number;
  scorePercent: number;
  scoreOutOf20: number;
  deltaVsAverageOutOf20: number;
  durationSeconds: number;
}

export interface SimulationLeaderboardSummary {
  participantCount: number;
  averagePercent: number;
  averageOutOf20: number;
  topPercent: number;
  topOutOf20: number;
  distributionBuckets: LeaderboardDistributionBucket[];
  top10: LeaderboardTopRow[];
  me: LeaderboardMeSummary | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentToOutOf20(scorePercent: number): number {
  return round2(Math.max(0, Math.min(100, scorePercent)) * 0.2);
}

export function computeSimulationLeaderboard(
  entries: LeaderboardEntryInput[],
  viewerId: string | null
): SimulationLeaderboardSummary {
  const buckets: LeaderboardDistributionBucket[] = [
    { label: "<10", count: 0 },
    { label: "10-12", count: 0 },
    { label: "12-14", count: 0 },
    { label: "14-16", count: 0 },
    { label: "16+", count: 0 },
  ];

  if (entries.length === 0) {
    return {
      participantCount: 0,
      averagePercent: 0,
      averageOutOf20: 0,
      topPercent: 0,
      topOutOf20: 0,
      distributionBuckets: buckets,
      top10: [],
      me: null,
    };
  }

  const sorted = [...entries].sort((a, b) => {
    if (b.scorePercent !== a.scorePercent) return b.scorePercent - a.scorePercent;
    if (a.durationSeconds !== b.durationSeconds) return a.durationSeconds - b.durationSeconds;
    return a.completedAt.getTime() - b.completedAt.getTime();
  });

  let sumPercent = 0;
  for (const entry of sorted) {
    sumPercent += entry.scorePercent;
    const outOf20 = percentToOutOf20(entry.scorePercent);
    if (outOf20 < 10) buckets[0].count += 1;
    else if (outOf20 < 12) buckets[1].count += 1;
    else if (outOf20 < 14) buckets[2].count += 1;
    else if (outOf20 < 16) buckets[3].count += 1;
    else buckets[4].count += 1;
  }

  const participantCount = sorted.length;
  const averagePercent = round2(sumPercent / participantCount);
  const averageOutOf20 = round2(averagePercent * 0.2);
  const topPercent = round2(sorted[0].scorePercent);
  const topOutOf20 = percentToOutOf20(sorted[0].scorePercent);

  const top10: LeaderboardTopRow[] = sorted.slice(0, 10).map((entry, idx) => ({
    rank: idx + 1,
    displayName: formatLeaderboardDisplayName(entry.fullName),
    facultyName: entry.facultyName,
    scorePercent: round2(entry.scorePercent),
    scoreOutOf20: percentToOutOf20(entry.scorePercent),
    durationSeconds: Math.max(0, Math.round(entry.durationSeconds)),
    isMe: viewerId !== null && entry.userId === viewerId,
  }));

  let me: LeaderboardMeSummary | null = null;
  if (viewerId !== null) {
    const myIndex = sorted.findIndex((entry) => entry.userId === viewerId);
    if (myIndex !== -1) {
      const myEntry = sorted[myIndex];
      const rank = myIndex + 1;
      const myOutOf20 = percentToOutOf20(myEntry.scorePercent);
      const percentileTop = Math.max(1, Math.min(100, Math.round((rank / participantCount) * 100)));
      me = {
        rank,
        total: participantCount,
        percentileTop,
        scorePercent: round2(myEntry.scorePercent),
        scoreOutOf20: myOutOf20,
        deltaVsAverageOutOf20: round2(myOutOf20 - averageOutOf20),
        durationSeconds: Math.max(0, Math.round(myEntry.durationSeconds)),
      };
    }
  }

  return {
    participantCount,
    averagePercent,
    averageOutOf20,
    topPercent,
    topOutOf20,
    distributionBuckets: buckets,
    top10,
    me,
  };
}
