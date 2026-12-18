/**
 * Derives public statistics for a user from the stored daily aggregates.
 *
 * Everything here is pure: the server, the SVG renderers and the HTML pages all
 * consume the same `UserStats` snapshot so the dashboard, badges and API can
 * never disagree.  Number formatting always goes through `@token-island/core`.
 */

import {
  computeStreak,
  dateKey,
  dateRangeKeys,
  resolveTimezone,
  SOURCE_IDS,
  SOURCE_META,
} from '@token-island/core';
import type { CloudDay, CloudProjectDay, SourceId, Streak, TokenCounts } from '@token-island/core';
import { modelColor } from './colors.js';
import type { StoredDay, UserRecord } from './store/types.js';

export interface Totals extends TokenCounts {
  unpricedTokens: number;
  costUsd: number;
  messages: number;
}

export interface DayTotals {
  date: string;
  totalTokens: number;
  costUsd: number;
  messages: number;
}

export interface ModelStat {
  model: string;
  totalTokens: number;
  share: number;
  color: string;
}

export interface SourceStat {
  source: SourceId;
  label: string;
  short: string;
  color: string;
  totalTokens: number;
  share: number;
}

export interface ProjectStat {
  project: string;
  totalTokens: number;
  costUsd: number;
  messages: number;
  activeDays: number;
  share: number;
  color: string;
  topModel: string | null;
}

export interface UserStats {
  username: string;
  displayName: string;
  timezone?: string;
  /** Canonical project key when this snapshot is filtered to a single project. */
  project?: string | null;
  createdAt: number;
  lastSyncAt: number | null;
  firstDate: string | null;
  lastDate: string | null;
  totalDays: number;
  activeDays: number;
  today: DayTotals;
  totals: Totals;
  streak: Streak;
  /** Ascending stored days (only active days are stored). */
  daily: CloudDay[];
  models: ModelStat[];
  sources: SourceStat[];
  projects: ProjectStat[];
}

export interface ChartSeries {
  /** Zero-filled daily points, ascending, length === requested days. */
  daily: CloudDay[];
  models: ModelStat[];
  totalTokens: number;
  totalCost: number;
}

export interface StatsOptions {
  now?: number;
  timezone?: string;
}

const SOURCE_ORDER: SourceId[] = [...SOURCE_IDS];

export function emptyTotals(): Totals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    unpricedTokens: 0,
    costUsd: 0,
    messages: 0,
  };
}

export function emptyDay(date: string): CloudDay {
  return {
    date,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    unpricedTokens: 0,
    costUsd: 0,
    messages: 0,
  };
}

export function addDay(totals: Totals, day: CloudDay): Totals {
  totals.inputTokens += day.inputTokens;
  totals.outputTokens += day.outputTokens;
  totals.cacheReadTokens += day.cacheReadTokens;
  totals.cacheWriteTokens += day.cacheWriteTokens;
  totals.reasoningTokens += day.reasoningTokens;
  totals.totalTokens += day.totalTokens;
  totals.unpricedTokens += day.unpricedTokens;
  totals.costUsd += day.costUsd;
  totals.messages += day.messages;
  return totals;
}

export function sumDays(days: Iterable<CloudDay>): Totals {
  const totals = emptyTotals();
  for (const day of days) addDay(totals, day);
  return totals;
}

/**
 * Daily aggregates do not carry a per-source counter (only per-model tokens), so
 * the dashboard's "agents" panel maps well-known model families back to the
 * agent that usually produced them.  Labelled as inferred in the UI.
 */
export function inferSource(model: string): SourceId {
  const id = model.toLowerCase();
  if (
    id.includes('antigravity') ||
    /gemini-4-(?:argon|carbon|neon|hydrogen)/.test(id) ||
    /gemini-3\.[5-8]-flash-(?:high|medium|low|extra-low)/.test(id)
  ) {
    return 'antigravity';
  }
  if (id.includes('claude') || id.includes('anthropic')) return 'claude';
  if (id.includes('codex') || id.includes('gpt') || /^o[34](?:-|$)/.test(id)) return 'codex';
  if (id.includes('deepseek') || id.includes('dsh')) return 'dsh';
  if (/glm|kimi|moonshot|qwen|minimax/.test(id)) return 'opencode';
  if (id.includes('gemini') || id.includes('google')) return 'gemini';
  return 'other';
}

function buildModelsAndSources(
  days: readonly CloudDay[],
  totalTokens: number,
): { models: ModelStat[]; sources: SourceStat[] } {
  const modelTokens = new Map<string, number>();
  for (const day of days) {
    if (!day.models) continue;
    for (const [model, tokens] of Object.entries(day.models)) {
      modelTokens.set(model, (modelTokens.get(model) ?? 0) + tokens);
    }
  }
  const models: ModelStat[] = [...modelTokens.entries()]
    .filter(([, tokens]) => tokens > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([model, tokens], index) => ({
      model,
      totalTokens: tokens,
      share: totalTokens > 0 ? tokens / totalTokens : 0,
      color: modelColor(index),
    }));

  const sourceTokens = new Map<SourceId, number>();
  for (const model of models) {
    const source = inferSource(model.model);
    sourceTokens.set(source, (sourceTokens.get(source) ?? 0) + model.totalTokens);
  }
  const sourceTotal = [...sourceTokens.values()].reduce((sum, value) => sum + value, 0);
  const sources: SourceStat[] = [...sourceTokens.entries()]
    .filter(([, tokens]) => tokens > 0)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return SOURCE_ORDER.indexOf(a[0]) - SOURCE_ORDER.indexOf(b[0]);
    })
    .map(([source, tokens]) => {
      const meta = SOURCE_META[source];
      return {
        source,
        label: meta.label,
        short: meta.short,
        color: meta.color,
        totalTokens: tokens,
        share: sourceTotal > 0 ? tokens / sourceTotal : 0,
      };
    });

  return { models, sources };
}

function buildProjects(days: readonly CloudDay[], totalTokens: number): ProjectStat[] {
  const map = new Map<
    string,
    {
      totalTokens: number;
      costUsd: number;
      messages: number;
      activeDays: number;
      models: Map<string, number>;
    }
  >();
  for (const day of days) {
    if (!day.projects) continue;
    for (const [name, pDay] of Object.entries(day.projects)) {
      if (!pDay || (pDay.totalTokens <= 0 && pDay.messages <= 0)) continue;
      let acc = map.get(name);
      if (!acc) {
        acc = { totalTokens: 0, costUsd: 0, messages: 0, activeDays: 0, models: new Map() };
        map.set(name, acc);
      }
      acc.totalTokens += pDay.totalTokens;
      acc.costUsd = Math.round((acc.costUsd + pDay.costUsd) * 1e6) / 1e6;
      acc.messages += pDay.messages;
      acc.activeDays += 1;
      if (pDay.models) {
        for (const [model, count] of Object.entries(pDay.models)) {
          if (count > 0) acc.models.set(model, (acc.models.get(model) ?? 0) + count);
        }
      }
    }
  }
  return [...map.entries()]
    .filter(([, acc]) => acc.totalTokens > 0 || acc.messages > 0)
    .sort((a, b) => b[1].totalTokens - a[1].totalTokens || b[1].messages - a[1].messages)
    .map(([project, acc], index) => {
      let topModel: string | null = null;
      let topCount = -1;
      for (const [model, count] of acc.models) {
        if (count > topCount) {
          topCount = count;
          topModel = model;
        }
      }
      return {
        project,
        totalTokens: acc.totalTokens,
        costUsd: acc.costUsd,
        messages: acc.messages,
        activeDays: acc.activeDays,
        share: totalTokens > 0 ? acc.totalTokens / totalTokens : 0,
        color: modelColor(index),
        topModel,
      };
    });
}

export function computeUserStats(user: UserRecord, days: StoredDay[], options: StatsOptions = {}): UserStats {
  const timezone = resolveTimezone(options.timezone);
  const now = options.now ?? Date.now();
  const todayKey = dateKey(now, timezone);
  const byDate = new Map<string, CloudDay>();
  for (const day of days) byDate.set(day.date, day);

  const totals = sumDays(days);
  const todayPoint = byDate.get(todayKey) ?? emptyDay(todayKey);

  const streakMap = new Map<string, { totalTokens: number }>();
  for (const day of days) streakMap.set(day.date, { totalTokens: day.totalTokens });
  const streak = computeStreak(streakMap, todayKey);

  const { models, sources } = buildModelsAndSources(days, totals.totalTokens);
  const projects = buildProjects(days, totals.totalTokens);

  const activeDays = days.filter((day) => day.totalTokens > 0 || day.messages > 0).length;

  return {
    username: user.username,
    displayName: user.displayName || user.username,
    timezone,
    createdAt: user.createdAt,
    lastSyncAt: user.lastSyncAt,
    firstDate: days[0]?.date ?? null,
    lastDate: days[days.length - 1]?.date ?? null,
    totalDays: days.length,
    activeDays,
    today: {
      date: todayKey,
      totalTokens: todayPoint.totalTokens,
      costUsd: todayPoint.costUsd,
      messages: todayPoint.messages,
    },
    totals,
    streak,
    daily: days.map((day) => {
      const plain: CloudDay = { ...day };
      delete (plain as Partial<StoredDay>).updatedAt;
      return plain;
    }),
    models,
    sources,
    projects,
  };
}

/**
 * Resolves `?project=<query>` against known synced projects.
 * Prefers exact (then case-insensitive) match, falling back to a unique repo
 * suffix match (preferring `<username>/<repo>` when multiple owners share `<repo>`).
 */
export function resolveProjectMatch(stats: UserStats, rawProject: string): string | null {
  const needle = rawProject.trim();
  if (!needle) return null;
  for (const p of stats.projects) {
    if (p.project === needle) return p.project;
  }
  const lower = needle.toLowerCase();
  for (const p of stats.projects) {
    if (p.project.toLowerCase() === lower) return p.project;
  }
  const suffix = `/${lower}`;
  const suffixMatches = stats.projects.filter((p) => p.project.toLowerCase().endsWith(suffix));
  if (suffixMatches.length === 0) return null;
  const preferred = `${stats.username.toLowerCase()}${suffix}`;
  const owned = suffixMatches.find((p) => p.project.toLowerCase() === preferred);
  if (owned) return owned.project;
  return suffixMatches.length === 1 ? (suffixMatches[0]?.project ?? null) : null;
}

/** Builds a project-scoped `UserStats` slice for badges, charts, cards, and JSON API. */
export function projectStats(
  stats: UserStats,
  rawProject: string,
  options: StatsOptions = {},
): UserStats | null {
  const canonical = resolveProjectMatch(stats, rawProject);
  if (!canonical) return null;

  const timezone = resolveTimezone(options.timezone ?? stats.timezone);
  const now = options.now ?? Date.now();
  const todayKey = dateKey(now, timezone);

  const projectDays: CloudDay[] = [];
  for (const day of stats.daily) {
    const pDay: CloudProjectDay | undefined = day.projects?.[canonical];
    if (!pDay || (pDay.totalTokens <= 0 && pDay.messages <= 0)) continue;
    projectDays.push({
      date: day.date,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: pDay.totalTokens,
      unpricedTokens: 0,
      costUsd: pDay.costUsd,
      messages: pDay.messages,
      ...(pDay.models ? { models: pDay.models } : {}),
    });
  }
  if (projectDays.length === 0) return null;

  const byDate = new Map<string, CloudDay>();
  for (const day of projectDays) byDate.set(day.date, day);
  const totals = sumDays(projectDays);
  const todayPoint = byDate.get(todayKey) ?? emptyDay(todayKey);

  const streakMap = new Map<string, { totalTokens: number }>();
  for (const day of projectDays) streakMap.set(day.date, { totalTokens: day.totalTokens });
  const streak = computeStreak(streakMap, todayKey);

  const { models, sources } = buildModelsAndSources(projectDays, totals.totalTokens);
  const matchedStat = stats.projects.find((p) => p.project === canonical);
  const scopedProject: ProjectStat = matchedStat
    ? { ...matchedStat, share: 1 }
    : {
        project: canonical,
        totalTokens: totals.totalTokens,
        costUsd: totals.costUsd,
        messages: totals.messages,
        activeDays: projectDays.length,
        share: 1,
        color: modelColor(0),
        topModel: models[0]?.model ?? null,
      };

  return {
    username: stats.username,
    displayName: stats.displayName,
    timezone,
    project: canonical,
    createdAt: stats.createdAt,
    lastSyncAt: stats.lastSyncAt,
    firstDate: projectDays[0]?.date ?? null,
    lastDate: projectDays[projectDays.length - 1]?.date ?? null,
    totalDays: projectDays.length,
    activeDays: projectDays.length,
    today: {
      date: todayKey,
      totalTokens: todayPoint.totalTokens,
      costUsd: todayPoint.costUsd,
      messages: todayPoint.messages,
    },
    totals,
    streak,
    daily: projectDays,
    models,
    sources,
    projects: [scopedProject],
  };
}

/** Zero-filled rolling window ending today (inclusive). */
export function dailyWindow(stats: UserStats, days: number, options: StatsOptions = {}): CloudDay[] {
  const timezone = resolveTimezone(options.timezone ?? stats.timezone);
  const now = options.now ?? Date.now();
  const count = Math.max(1, Math.min(400, Math.trunc(days)));
  const today = dateKey(now, timezone);
  const byDate = new Map<string, CloudDay>();
  for (const day of stats.daily) byDate.set(day.date, day);
  return dateRangeKeys(today, count).map((date) => byDate.get(date) ?? emptyDay(date));
}

export function windowTotals(stats: UserStats, days: number, options: StatsOptions = {}): Totals {
  return sumDays(dailyWindow(stats, days, options));
}

/** Per-model tokens inside a rolling window, sorted descending. */
export function windowModels(stats: UserStats, days: number, options: StatsOptions = {}): ModelStat[] {
  const window = dailyWindow(stats, days, options);
  const total = window.reduce((sum, day) => sum + day.totalTokens, 0);
  const map = new Map<string, number>();
  for (const day of window) {
    if (!day.models) continue;
    for (const [model, tokens] of Object.entries(day.models)) {
      map.set(model, (map.get(model) ?? 0) + tokens);
    }
  }
  return [...map.entries()]
    .filter(([, tokens]) => tokens > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([model, tokens], index) => ({
      model,
      totalTokens: tokens,
      share: total > 0 ? tokens / total : 0,
      color: modelColor(index),
    }));
}

/** Everything a chart needs, computed once per request. */
export function chartSeries(stats: UserStats, days: number, options: StatsOptions = {}): ChartSeries {
  const daily = dailyWindow(stats, days, options);
  const models = windowModels(stats, days, options);
  let totalTokens = 0;
  let totalCost = 0;
  for (const day of daily) {
    totalTokens += day.totalTokens;
    totalCost += day.costUsd;
  }
  return { daily, models, totalTokens, totalCost };
}

/** Public JSON shape served by `GET /api/v1/u/:user`. */
export function publicStatsJson(stats: UserStats, options: StatsOptions = {}): Record<string, unknown> {
  const windows: Record<string, Totals> = {
    '7d': windowTotals(stats, 7, options),
    '30d': windowTotals(stats, 30, options),
    '90d': windowTotals(stats, 90, options),
  };
  return {
    username: stats.username,
    displayName: stats.displayName,
    ...(stats.project ? { project: stats.project } : {}),
    createdAt: stats.createdAt,
    lastSyncAt: stats.lastSyncAt,
    firstDate: stats.firstDate,
    lastDate: stats.lastDate,
    totalDays: stats.totalDays,
    activeDays: stats.activeDays,
    today: stats.today,
    totals: stats.totals,
    streak: stats.streak,
    windows,
    daily: stats.daily,
    models: stats.models.map((row) => ({
      model: row.model,
      totalTokens: row.totalTokens,
      share: row.share,
      color: row.color,
    })),
    sources: stats.sources,
    projects: stats.projects,
  };
}

/** Average tokens per active day (whole history), safe for empty users. */
export function averagePerActiveDay(stats: UserStats): number {
  if (stats.activeDays <= 0) return 0;
  return stats.totals.totalTokens / stats.activeDays;
}
