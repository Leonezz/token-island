#!/usr/bin/env node

// apps/collector/src/collector.ts
import { promises as fsPromises } from "node:fs";

// packages/core/src/types.ts
var SOURCE_META = {
  claude: { label: "Claude Code", short: "Claude", color: "#D97757" },
  codex: { label: "OpenAI Codex", short: "Codex", color: "#10A37F" },
  opencode: { label: "OpenCode", short: "OpenCode", color: "#6C7BFF" },
  dsh: { label: "DeepSeek Harness", short: "DSH", color: "#4D6BFE" },
  antigravity: { label: "Antigravity", short: "AGY", color: "#22D3EE" },
  gemini: { label: "Gemini CLI", short: "Gemini", color: "#4285F4" },
  other: { label: "Other", short: "Other", color: "#8B8B8B" }
};
var SOURCE_IDS = ["claude", "codex", "opencode", "dsh", "antigravity", "gemini", "other"];
var RANGES = ["today", "7d", "30d", "90d", "all"];

// packages/core/src/pricing.ts
var DEFAULT_PRICE_RULES = [
  { id: "free", match: /(?:^|[-/._])(?:free|trial)(?:$|[-/._])/, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, note: "free tier" },
  // Anthropic
  { id: "claude-opus", match: /claude.*(?:opus|fable)/, input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, note: "list price" },
  { id: "claude-sonnet", match: /claude.*sonnet/, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, note: "list price" },
  { id: "claude-haiku", match: /claude.*haiku/, input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1, note: "list price" },
  { id: "claude-family", match: /claude/, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, note: "family estimate" },
  // OpenAI
  { id: "gpt-nano", match: /gpt-5(?:\.\d+)?-nano/, input: 0.05, output: 0.4, cacheRead: 5e-3, note: "list price" },
  { id: "gpt-mini", match: /gpt-5(?:\.\d+)?-mini/, input: 0.25, output: 2, cacheRead: 0.025, note: "list price" },
  { id: "gpt-codex", match: /(?:gpt-5(?:\.\d+)?-codex|codex-mini)/, input: 1.25, output: 10, cacheRead: 0.125, note: "list price" },
  { id: "gpt-5", match: /gpt-5/, input: 1.25, output: 10, cacheRead: 0.125, note: "list price" },
  { id: "gpt-6", match: /gpt-6/, input: 1.25, output: 10, cacheRead: 0.125, note: "unreleased assumption, override me" },
  { id: "gpt-4.1", match: /gpt-4\.1/, input: 2, output: 8, cacheRead: 0.5, note: "list price" },
  { id: "o4-mini", match: /^o4-mini/, input: 1.1, output: 4.4, cacheRead: 0.275 },
  { id: "o3", match: /^o3(?:-|$)/, input: 2, output: 8, cacheRead: 0.5 },
  { id: "gpt-4o", match: /gpt-4o/, input: 2.5, output: 10, cacheRead: 1.25 },
  { id: "gpt-4", match: /gpt-4/, input: 2, output: 8, cacheRead: 1 },
  // DeepSeek
  { id: "deepseek-chat", match: /deepseek-(?:chat|flash|v3)/, input: 0.28, output: 0.42, cacheRead: 0.028, note: "estimate" },
  { id: "deepseek-reasoner", match: /deepseek-(?:reasoner|r1)/, input: 0.28, output: 0.42, cacheRead: 0.028, note: "estimate" },
  { id: "deepseek", match: /deepseek/, input: 0.28, output: 0.42, cacheRead: 0.028, note: "estimate" },
  // Chinese OSS models commonly used through coding agents
  { id: "glm", match: /glm-?[45]/, input: 0.6, output: 2.2, note: "estimate" },
  { id: "kimi", match: /(?:kimi|moonshot)/, input: 0.6, output: 2.5, note: "estimate" },
  { id: "qwen", match: /qwen/, input: 0.4, output: 1.2, note: "estimate" },
  { id: "minimax", match: /minimax|abab/, input: 0.3, output: 1.2, note: "estimate" },
  // Google / Antigravity
  { id: "gemini-pro", match: /gemini.*(?:pro|argon|carbon)/, input: 1.25, output: 10, cacheRead: 0.125, note: "estimate" },
  { id: "gemini-flash-lite", match: /gemini.*flash-lite/, input: 0.1, output: 0.4, cacheRead: 0.01, note: "estimate" },
  { id: "gemini-flash", match: /gemini.*(?:flash|neon|hydrogen)/, input: 0.3, output: 2.5, cacheRead: 0.03, note: "estimate" },
  { id: "gemini", match: /gemini/, input: 0.3, output: 2.5, cacheRead: 0.03, note: "family estimate" },
  // Others
  { id: "gpt-oss", match: /gpt-oss/, input: 0.15, output: 0.6, cacheRead: 0.015, note: "estimate" },
  { id: "grok-code", match: /grok.*code/, input: 0.2, output: 1.5, cacheRead: 0.02, note: "estimate" },
  { id: "grok", match: /grok-?4/, input: 3, output: 15, note: "estimate" },
  { id: "grok-family", match: /grok/, input: 3, output: 15, note: "family estimate" },
  { id: "mistral", match: /(?:mistral|magistral|codestral)/, input: 0.4, output: 2, note: "estimate" }
];
function normalizeModelId(model) {
  return model.trim().toLowerCase().replace(/^[a-z0-9_-]+\//, "").replace(/[:@]latest$/, "").replace(/[-_](?:20\d{2})[-_]?\d{2}[-_]?\d{2}$/, "").replace(/[-_](?:20\d{6})$/, "");
}
function resolvePrice(model, provider, overrides = []) {
  const normalized = normalizeModelId(model);
  if (!normalized) return null;
  for (const override of overrides) {
    if (!override.match) continue;
    if (normalized.includes(override.match.trim().toLowerCase())) {
      return {
        id: `override:${override.match}`,
        match: new RegExp(escapeRegExp(override.match), "i"),
        input: override.input,
        output: override.output,
        ...override.cacheRead !== void 0 ? { cacheRead: override.cacheRead } : {},
        ...override.cacheWrite !== void 0 ? { cacheWrite: override.cacheWrite } : {},
        note: override.note ?? "config override"
      };
    }
  }
  const haystack = provider ? `${provider}/${normalized}` : normalized;
  for (const rule of DEFAULT_PRICE_RULES) {
    if (rule.match.test(normalized) || rule.match.test(haystack)) return rule;
  }
  return null;
}
function estimateCostUsd(counts, model, provider, overrides = []) {
  const rule = resolvePrice(model, provider, overrides);
  if (!rule) return null;
  const cacheReadPrice = rule.cacheRead ?? rule.input;
  const cacheWritePrice = rule.cacheWrite ?? rule.input * 1.25;
  const perMillion = counts.inputTokens * rule.input + (counts.outputTokens ?? 0) * rule.output + (counts.cacheReadTokens ?? 0) * cacheReadPrice + (counts.cacheWriteTokens ?? 0) * cacheWritePrice;
  if (!Number.isFinite(perMillion)) return null;
  return Math.round(perMillion / 1e6 * 1e6) / 1e6;
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// packages/core/src/format.ts
function trimZero(value) {
  return value.includes(".") ? value.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1") : value;
}
function formatTokens(n, opts = {}) {
  if (!Number.isFinite(n)) return "\u2014";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(Math.round(n));
  const space = opts.space ? " " : "";
  if (abs < 1e3) {
    if (n > 0 && n < 1) return "<1";
    return `${sign}${abs}`;
  }
  const [divisor, suffix] = abs >= 1e12 ? [1e12, "T"] : abs >= 1e9 ? [1e9, "B"] : abs >= 1e6 ? [1e6, "M"] : [1e3, "K"];
  const scaled = abs / divisor;
  let decimals;
  if (scaled < 10) decimals = 2;
  else if (scaled < 100) decimals = 1;
  else decimals = 0;
  if (opts.maxDecimals !== void 0) decimals = Math.min(decimals, opts.maxDecimals);
  return `${sign}${trimZero(scaled.toFixed(decimals))}${space}${suffix}`;
}
function formatCost(usd, opts = {}) {
  const prefix = opts.approx ? "~" : "";
  if (usd === null || usd === void 0 || !Number.isFinite(usd)) return "\u2014";
  const abs = Math.abs(usd);
  if (abs === 0) return `${prefix}$0`;
  if (abs >= 1e4) return `${prefix}$${formatTokens(abs)}`;
  if (abs >= 100) return `${prefix}$${Math.round(abs)}`;
  if (abs >= 10) return `${prefix}$${trimZero(abs.toFixed(2))}`;
  if (abs >= 1) return `${prefix}$${trimZero(abs.toFixed(2))}`;
  if (abs >= 0.01) return `${prefix}$${trimZero(abs.toFixed(2))}`;
  if (abs >= 1e-4) return `${prefix}<$0.01`;
  return `${prefix}<$0.0001`;
}
function formatPercent(ratio, decimals = 0) {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  const pct = ratio * 100;
  if (pct < 1) return "<1%";
  return `${trimZero(pct.toFixed(decimals === 0 && pct < 10 ? 1 : decimals))}%`;
}

// packages/core/src/aggregate.ts
var formatterCache = /* @__PURE__ */ new Map();
function resolveTimezone(timeZone) {
  const candidate = timeZone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}
function partsFormatter(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}
function localParts(ts, timeZone) {
  const parts = partsFormatter(resolveTimezone(timeZone)).formatToParts(new Date(ts));
  const out = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
  for (const part of parts) {
    const value = Number(part.value);
    switch (part.type) {
      case "year":
        out.year = value;
        break;
      case "month":
        out.month = value;
        break;
      case "day":
        out.day = value;
        break;
      case "hour":
        out.hour = value === 24 ? 0 : value;
        break;
      case "minute":
        out.minute = value;
        break;
      case "second":
        out.second = value;
        break;
      default:
        break;
    }
  }
  return out;
}
function dateKey(ts, timeZone) {
  const p = localParts(ts, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
function localHour(ts, timeZone) {
  return localParts(ts, timeZone).hour;
}
function tzOffsetMs(ts, timeZone) {
  const p = localParts(ts, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ts / 1e3) * 1e3;
}
function startOfLocalDay(ts, timeZone) {
  const p = localParts(ts, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day) - tzOffsetMs(ts, timeZone);
}
function addDays(date, delta) {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  const next = new Date(Date.UTC(y, m - 1, d) + delta * 864e5);
  return next.toISOString().slice(0, 10);
}
function dateRangeKeys(end, days) {
  const count = Math.max(1, Math.min(4e3, Math.floor(days)));
  const keys = [];
  for (let i = count - 1; i >= 0; i -= 1) keys.push(addDays(end, -i));
  return keys;
}
function rangeStartKey(range, today) {
  switch (range) {
    case "today":
      return today;
    case "7d":
      return addDays(today, -6);
    case "30d":
      return addDays(today, -29);
    case "90d":
      return addDays(today, -89);
    case "all":
    default:
      return "0000-01-01";
  }
}
function zeroTokenCounts() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0
  };
}
function zeroTotals() {
  return { ...zeroTokenCounts(), unpricedTokens: 0, costUsd: 0, messages: 0, sessions: 0 };
}
function zeroDailyPoint(date) {
  return { date, ...zeroTokenCounts(), unpricedTokens: 0, costUsd: 0, messages: 0 };
}
function zeroHourPoint(hour) {
  return { hour, totalTokens: 0, costUsd: 0, messages: 0 };
}
function emptyCollectorMeta() {
  return {
    version: "dev",
    uptimeSec: 0,
    dbPath: "",
    watchRoots: [],
    sources: SOURCE_IDS.map((source) => ({
      source,
      enabled: true,
      lastEventAt: null,
      events: 0,
      error: null
    })),
    cloud: {
      enabled: false,
      lastSyncAt: null,
      lastError: null,
      username: null,
      endpoint: null
    }
  };
}
function applyToDaily(point, event) {
  point.inputTokens += event.inputTokens;
  point.outputTokens += event.outputTokens;
  point.cacheReadTokens += event.cacheReadTokens;
  point.cacheWriteTokens += event.cacheWriteTokens;
  point.reasoningTokens += event.reasoningTokens;
  point.totalTokens += event.totalTokens;
  point.messages += 1;
  if (event.costUsd === null) point.unpricedTokens += event.totalTokens;
  else point.costUsd += event.costUsd;
}
function breakdownMap() {
  return /* @__PURE__ */ new Map();
}
function bumpBreakdown(map, key, label, color, event) {
  let row = map.get(key);
  if (!row) {
    row = { key, label, totalTokens: 0, costUsd: 0, messages: 0 };
    if (color) row.color = color;
    map.set(key, row);
  }
  row.totalTokens += event.totalTokens;
  row.messages += 1;
  if (event.costUsd !== null) row.costUsd += event.costUsd;
}
function modelColor(model) {
  const normalized = model.toLowerCase();
  if (normalized.includes("claude")) return "#D97757";
  if (normalized.includes("gpt") || normalized.includes("o3") || normalized.includes("codex")) return "#10A37F";
  if (normalized.includes("deepseek")) return "#4D6BFE";
  if (normalized.includes("glm") || normalized.includes("kimi") || normalized.includes("qwen")) return "#8B5CF6";
  if (normalized.includes("gemini")) return "#4285F4";
  return void 0;
}
function sourceColor(source) {
  return SOURCE_META[source]?.color;
}
function sourceLabel(source) {
  return SOURCE_META[source]?.label ?? source;
}
var DEFAULT_LIVE_WINDOW_MS = 10 * 60 * 1e3;
var DEFAULT_DAILY_DAYS = 14;
function bumpChild(map, key, label, color, cell) {
  let child = map.get(key);
  if (!child) {
    child = { key, label, totalTokens: 0, costUsd: 0, messages: 0 };
    if (color) child.color = color;
    map.set(key, child);
  }
  child.totalTokens += cell.totalTokens;
  child.costUsd += cell.costUsd;
  child.messages += cell.messages;
}
function finalizeChildren(map, parentTokens, limit = 6) {
  return [...map.values()].filter((row) => row.totalTokens > 0).sort((a, b) => b.totalTokens - a.totalTokens).slice(0, limit).map((row) => ({
    key: row.key,
    label: row.label,
    ...row.color ? { color: row.color } : {},
    totalTokens: row.totalTokens,
    costUsd: row.costUsd,
    messages: row.messages,
    share: parentTokens > 0 ? row.totalTokens / parentTokens : 0
  }));
}
function getOrCreateParent(map, key, label, color) {
  let acc = map.get(key);
  if (!acc) {
    acc = {
      key,
      label,
      ...color ? { color } : {},
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      messages: 0,
      models: /* @__PURE__ */ new Map(),
      sources: /* @__PURE__ */ new Map(),
      projects: /* @__PURE__ */ new Map()
    };
    map.set(key, acc);
  }
  return acc;
}
function addCellToParent(parent, cell) {
  parent.inputTokens += cell.inputTokens;
  parent.outputTokens += cell.outputTokens;
  parent.cacheReadTokens += cell.cacheReadTokens;
  parent.cacheWriteTokens += cell.cacheWriteTokens;
  parent.reasoningTokens += cell.reasoningTokens;
  parent.totalTokens += cell.totalTokens;
  parent.costUsd += cell.costUsd;
  parent.messages += cell.messages;
}
function parentToAgg(parent, include) {
  return {
    key: parent.key,
    label: parent.label,
    ...parent.color ? { color: parent.color } : {},
    inputTokens: parent.inputTokens,
    outputTokens: parent.outputTokens,
    cacheReadTokens: parent.cacheReadTokens,
    cacheWriteTokens: parent.cacheWriteTokens,
    reasoningTokens: parent.reasoningTokens,
    totalTokens: parent.totalTokens,
    costUsd: parent.costUsd,
    messages: parent.messages,
    ...include.models ? { models: finalizeChildren(parent.models, parent.totalTokens) } : {},
    ...include.sources ? { sources: finalizeChildren(parent.sources, parent.totalTokens) } : {},
    ...include.projects ? { projects: finalizeChildren(parent.projects, parent.totalTokens) } : {}
  };
}
var EventAggregator = class {
  timezone;
  daily = /* @__PURE__ */ new Map();
  hourlyByDate = /* @__PURE__ */ new Map();
  modelsByDate = /* @__PURE__ */ new Map();
  sourcesByDate = /* @__PURE__ */ new Map();
  projectsByDate = /* @__PURE__ */ new Map();
  cubesByDate = /* @__PURE__ */ new Map();
  sessionsByDate = /* @__PURE__ */ new Map();
  sessions = /* @__PURE__ */ new Map();
  unpricedModels = /* @__PURE__ */ new Map();
  lastEventAt = null;
  eventCount = 0;
  constructor(options = {}) {
    this.timezone = resolveTimezone(options.timezone);
  }
  get size() {
    return this.eventCount;
  }
  reset() {
    this.daily.clear();
    this.hourlyByDate.clear();
    this.modelsByDate.clear();
    this.sourcesByDate.clear();
    this.projectsByDate.clear();
    this.cubesByDate.clear();
    this.sessionsByDate.clear();
    this.sessions.clear();
    this.unpricedModels.clear();
    this.lastEventAt = null;
    this.eventCount = 0;
  }
  add(event) {
    const date = event.date || dateKey(event.ts, this.timezone);
    const hour = Number.isFinite(event.hour) ? Math.min(23, Math.max(0, Math.floor(event.hour))) : localHour(event.ts, this.timezone);
    let point = this.daily.get(date);
    if (!point) {
      point = zeroDailyPoint(date);
      this.daily.set(date, point);
    }
    applyToDaily(point, event);
    let hours = this.hourlyByDate.get(date);
    if (!hours) {
      hours = Array.from({ length: 24 }, (_, h) => zeroHourPoint(h));
      this.hourlyByDate.set(date, hours);
    }
    const bucket = hours[hour];
    if (bucket) {
      bucket.totalTokens += event.totalTokens;
      bucket.messages += 1;
      if (event.costUsd !== null) bucket.costUsd += event.costUsd;
    }
    const modelKey = event.model || "unknown";
    const projectKey = event.project || "unknown";
    this.bump(this.modelsByDate, date, modelKey, modelKey, modelColor(modelKey), event);
    this.bump(
      this.sourcesByDate,
      date,
      event.source,
      sourceLabel(event.source),
      sourceColor(event.source),
      event
    );
    this.bump(this.projectsByDate, date, projectKey, projectKey, void 0, event);
    this.bumpCube(date, modelKey, event.source, projectKey, event);
    let sessionSet = this.sessionsByDate.get(date);
    if (!sessionSet) {
      sessionSet = /* @__PURE__ */ new Set();
      this.sessionsByDate.set(date, sessionSet);
    }
    const sessionKey = `${event.source}:${event.sessionId}`;
    sessionSet.add(sessionKey);
    const existing = this.sessions.get(sessionKey);
    if (existing) {
      const previousUpdatedAt = existing.updatedAt;
      existing.updatedAt = Math.max(previousUpdatedAt, event.ts);
      existing.totalTokens += event.totalTokens;
      existing.messages += 1;
      if (event.ts >= previousUpdatedAt) existing.model = event.model || existing.model;
      if (event.project) existing.project = event.project;
    } else {
      this.sessions.set(sessionKey, {
        source: event.source,
        sessionId: event.sessionId,
        project: event.project || "unknown",
        model: event.model || "unknown",
        updatedAt: event.ts,
        totalTokens: event.totalTokens,
        messages: 1
      });
    }
    if (event.costUsd === null) {
      this.unpricedModels.set(modelKey, (this.unpricedModels.get(modelKey) ?? 0) + event.totalTokens);
    }
    this.lastEventAt = this.lastEventAt === null ? event.ts : Math.max(this.lastEventAt, event.ts);
    this.eventCount += 1;
  }
  addMany(events) {
    for (const event of events) this.add(event);
  }
  /**
   * Applies an in-place monotonic token upgrade for an already-counted event
   * (e.g. a live streaming assistant message whose final line settled with
   * higher `outputTokens`) without incrementing message or event counters.
   */
  update(previous, next) {
    const dInput = next.inputTokens - previous.inputTokens;
    const dOutput = next.outputTokens - previous.outputTokens;
    const dCacheRead = next.cacheReadTokens - previous.cacheReadTokens;
    const dCacheWrite = next.cacheWriteTokens - previous.cacheWriteTokens;
    const dReasoning = next.reasoningTokens - previous.reasoningTokens;
    const dTotal = next.totalTokens - previous.totalTokens;
    const prevCost = previous.costUsd ?? 0;
    const nextCost = next.costUsd ?? 0;
    const dCost = nextCost - prevCost;
    const prevUnpriced = previous.costUsd === null ? previous.totalTokens : 0;
    const nextUnpriced = next.costUsd === null ? next.totalTokens : 0;
    const dUnpriced = nextUnpriced - prevUnpriced;
    if (dInput === 0 && dOutput === 0 && dCacheRead === 0 && dCacheWrite === 0 && dReasoning === 0 && dTotal === 0 && dCost === 0 && dUnpriced === 0) {
      return;
    }
    const date = previous.date || dateKey(previous.ts, this.timezone);
    const hour = Number.isFinite(previous.hour) ? Math.min(23, Math.max(0, Math.floor(previous.hour))) : localHour(previous.ts, this.timezone);
    const modelKey = previous.model || "unknown";
    const projectKey = previous.project || "unknown";
    const point = this.daily.get(date);
    if (point) {
      point.inputTokens += dInput;
      point.outputTokens += dOutput;
      point.cacheReadTokens += dCacheRead;
      point.cacheWriteTokens += dCacheWrite;
      point.reasoningTokens += dReasoning;
      point.totalTokens += dTotal;
      point.unpricedTokens += dUnpriced;
      point.costUsd += dCost;
    }
    const bucket = this.hourlyByDate.get(date)?.[hour];
    if (bucket) {
      bucket.totalTokens += dTotal;
      bucket.costUsd += dCost;
    }
    const modelRow = this.modelsByDate.get(date)?.get(modelKey);
    if (modelRow) {
      modelRow.totalTokens += dTotal;
      modelRow.costUsd += dCost;
    }
    const sourceRow = this.sourcesByDate.get(date)?.get(previous.source);
    if (sourceRow) {
      sourceRow.totalTokens += dTotal;
      sourceRow.costUsd += dCost;
    }
    const projectRow = this.projectsByDate.get(date)?.get(projectKey);
    if (projectRow) {
      projectRow.totalTokens += dTotal;
      projectRow.costUsd += dCost;
    }
    const cellKey = `${modelKey}\0${previous.source}\0${projectKey}`;
    const cell = this.cubesByDate.get(date)?.get(cellKey);
    if (cell) {
      cell.inputTokens += dInput;
      cell.outputTokens += dOutput;
      cell.cacheReadTokens += dCacheRead;
      cell.cacheWriteTokens += dCacheWrite;
      cell.reasoningTokens += dReasoning;
      cell.totalTokens += dTotal;
      cell.costUsd += dCost;
    }
    const sessionKey = `${previous.source}:${previous.sessionId}`;
    const existingSession = this.sessions.get(sessionKey);
    if (existingSession) {
      existingSession.totalTokens += dTotal;
      existingSession.updatedAt = Math.max(existingSession.updatedAt, next.ts);
    }
    if (dUnpriced !== 0) {
      const updatedUnpriced = Math.max(0, (this.unpricedModels.get(modelKey) ?? 0) + dUnpriced);
      if (updatedUnpriced > 0) this.unpricedModels.set(modelKey, updatedUnpriced);
      else this.unpricedModels.delete(modelKey);
    }
  }
  bump(store, date, key, label, color, event) {
    let map = store.get(date);
    if (!map) {
      map = breakdownMap();
      store.set(date, map);
    }
    bumpBreakdown(map, key, label, color, event);
  }
  bumpCube(date, model, source, project, event) {
    let dayCube = this.cubesByDate.get(date);
    if (!dayCube) {
      dayCube = /* @__PURE__ */ new Map();
      this.cubesByDate.set(date, dayCube);
    }
    const cellKey = `${model}\0${source}\0${project}`;
    let cell = dayCube.get(cellKey);
    if (!cell) {
      cell = {
        model,
        source,
        project,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        messages: 0
      };
      dayCube.set(cellKey, cell);
    }
    cell.inputTokens += event.inputTokens;
    cell.outputTokens += event.outputTokens;
    cell.cacheReadTokens += event.cacheReadTokens;
    cell.cacheWriteTokens += event.cacheWriteTokens;
    cell.reasoningTokens += event.reasoningTokens;
    cell.totalTokens += event.totalTokens;
    cell.messages += 1;
    if (event.costUsd !== null) cell.costUsd += event.costUsd;
  }
  buildFacetBreakdowns(dates) {
    const modelMap = /* @__PURE__ */ new Map();
    const sourceMap = /* @__PURE__ */ new Map();
    const projectMap = /* @__PURE__ */ new Map();
    for (const date of dates) {
      const dayCube = this.cubesByDate.get(date);
      if (!dayCube) continue;
      for (const cell of dayCube.values()) {
        const mColor = modelColor(cell.model);
        const sLabel = sourceLabel(cell.source);
        const sColor = sourceColor(cell.source);
        const modelParent = getOrCreateParent(modelMap, cell.model, cell.model, mColor);
        addCellToParent(modelParent, cell);
        bumpChild(modelParent.sources, cell.source, sLabel, sColor, cell);
        bumpChild(modelParent.projects, cell.project, cell.project, void 0, cell);
        const sourceParent = getOrCreateParent(sourceMap, cell.source, sLabel, sColor);
        addCellToParent(sourceParent, cell);
        bumpChild(sourceParent.models, cell.model, cell.model, mColor, cell);
        bumpChild(sourceParent.projects, cell.project, cell.project, void 0, cell);
        const projectParent = getOrCreateParent(projectMap, cell.project, cell.project, void 0);
        addCellToParent(projectParent, cell);
        bumpChild(projectParent.models, cell.model, cell.model, mColor, cell);
        bumpChild(projectParent.sources, cell.source, sLabel, sColor, cell);
      }
    }
    return {
      models: [...modelMap.values()].map((p) => parentToAgg(p, { sources: true, projects: true })),
      sources: [...sourceMap.values()].map((p) => parentToAgg(p, { models: true, projects: true })),
      projects: [...projectMap.values()].map((p) => parentToAgg(p, { models: true, sources: true }))
    };
  }
  /** Dates with activity, ascending. */
  activeDates() {
    return [...this.daily.keys()].sort();
  }
  dailyPoints() {
    return this.activeDates().map((date) => this.daily.get(date));
  }
  finalize(options) {
    const now = options.now ?? Date.now();
    const today = dateKey(now, this.timezone);
    const start = rangeStartKey(options.range, today);
    const inRange = this.activeDates().filter((d) => d >= start);
    const rangeSet = new Set(inRange);
    const dailyDays = Math.max(1, Math.min(366, Math.floor(options.dailyDays ?? DEFAULT_DAILY_DAYS)));
    const windowDateSet = new Set(dateRangeKeys(today, dailyDays));
    const sessionUnion = /* @__PURE__ */ new Set();
    for (const date of inRange) {
      const set = this.sessionsByDate.get(date);
      if (set) for (const key of set) sessionUnion.add(key);
    }
    const { models, sources, projects } = this.buildFacetBreakdowns(rangeSet);
    const enrichedDaily = this.dailyPoints().map((point) => {
      if (!windowDateSet.has(point.date)) return point;
      const dayFacets = this.buildFacetBreakdowns([point.date]);
      return {
        ...point,
        models: toBreakdowns(dayFacets.models, point.totalTokens, 8),
        sources: toBreakdowns(dayFacets.sources, point.totalTokens, SOURCE_IDS.length),
        projects: toBreakdowns(dayFacets.projects, point.totalTokens, 8)
      };
    });
    const liveWindow = options.liveWindowMs ?? DEFAULT_LIVE_WINDOW_MS;
    const live = [...this.sessions.values()].filter((session) => now - session.updatedAt <= Math.max(liveWindow, 6 * 60 * 60 * 1e3)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, options.liveLimit ?? 6).map((session) => ({
      source: session.source,
      sessionId: session.sessionId,
      project: session.project,
      model: session.model,
      updatedAt: session.updatedAt,
      totalTokens: session.totalTokens,
      messages: session.messages,
      active: now - session.updatedAt <= liveWindow
    }));
    const unpricedModels = [...this.unpricedModels.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([model]) => model);
    const raw = {
      daily: enrichedDaily,
      models,
      sources,
      projects,
      hourly: this.hourlyByDate.get(today) ?? [],
      live,
      sessions: sessionUnion.size,
      lastEventAt: this.lastEventAt,
      unpricedModels,
      collector: options.collector,
      ...options.quotas && options.quotas.length > 0 ? { quotas: options.quotas } : {}
    };
    return assembleSummary(raw, {
      range: options.range,
      now,
      timezone: this.timezone,
      dailyDays
    });
  }
  /** Daily rollups for the cloud sync, ascending by date. */
  cloudDays(options = {}) {
    const includeModels = options.includeModels ?? true;
    const includeProjects = options.includeProjects ?? true;
    const dates = this.activeDates();
    const selected = options.maxDays ? dates.slice(-Math.max(1, options.maxDays)) : dates;
    return selected.map((date) => {
      const point = this.daily.get(date);
      const models = this.modelsByDate.get(date);
      const cubes = includeProjects ? this.cubesByDate.get(date) : void 0;
      const day = {
        date,
        inputTokens: point.inputTokens,
        outputTokens: point.outputTokens,
        cacheReadTokens: point.cacheReadTokens,
        cacheWriteTokens: point.cacheWriteTokens,
        reasoningTokens: point.reasoningTokens,
        totalTokens: point.totalTokens,
        unpricedTokens: point.unpricedTokens,
        costUsd: point.costUsd,
        messages: point.messages
      };
      if (includeModels && models && models.size > 0) {
        const modelMap = {};
        for (const [key, row] of models) modelMap[key] = row.totalTokens;
        day.models = modelMap;
      }
      if (includeProjects && cubes && cubes.size > 0) {
        const projectAcc = /* @__PURE__ */ new Map();
        for (const cell of cubes.values()) {
          const projectName = cell.project.trim();
          if (!projectName || cell.totalTokens <= 0) continue;
          let entry = projectAcc.get(projectName);
          if (!entry) {
            entry = { totalTokens: 0, costUsd: 0, messages: 0, models: /* @__PURE__ */ new Map() };
            projectAcc.set(projectName, entry);
          }
          entry.totalTokens += cell.totalTokens;
          entry.costUsd = Math.round((entry.costUsd + cell.costUsd) * 1e6) / 1e6;
          entry.messages += cell.messages;
          if (cell.model) {
            entry.models.set(cell.model, (entry.models.get(cell.model) ?? 0) + cell.totalTokens);
          }
        }
        if (projectAcc.size > 0) {
          const projects = {};
          const sortedProjects = [...projectAcc.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
          for (const [name, entry] of sortedProjects) {
            const pDay = {
              totalTokens: entry.totalTokens,
              costUsd: entry.costUsd,
              messages: entry.messages
            };
            if (includeModels && entry.models.size > 0) {
              const sortedModels = [...entry.models.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
              pDay.models = Object.fromEntries(sortedModels);
            }
            projects[name] = pDay;
          }
          day.projects = projects;
        }
      }
      return day;
    });
  }
};
function mergeCollectorMeta(partial) {
  const base = emptyCollectorMeta();
  if (!partial) return base;
  return {
    ...base,
    ...partial,
    sources: partial.sources ?? base.sources,
    cloud: { ...base.cloud, ...partial.cloud ?? {} },
    watchRoots: partial.watchRoots ?? base.watchRoots
  };
}
function totalsFromDaily(points, sessions) {
  const totals = zeroTotals();
  for (const point of points) {
    totals.inputTokens += point.inputTokens;
    totals.outputTokens += point.outputTokens;
    totals.cacheReadTokens += point.cacheReadTokens;
    totals.cacheWriteTokens += point.cacheWriteTokens;
    totals.reasoningTokens += point.reasoningTokens;
    totals.totalTokens += point.totalTokens;
    totals.unpricedTokens += point.unpricedTokens;
    totals.costUsd += point.costUsd;
    totals.messages += point.messages;
  }
  totals.sessions = sessions;
  return totals;
}
function computeStreak(daily, today) {
  const isActive = (date) => (daily.get(date)?.totalTokens ?? 0) > 0;
  const todayActive = isActive(today);
  const yesterday = addDays(today, -1);
  const anchor = todayActive ? today : isActive(yesterday) ? yesterday : null;
  let current = 0;
  if (anchor) {
    let cursor = anchor;
    while (isActive(cursor)) {
      current += 1;
      cursor = addDays(cursor, -1);
    }
  }
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const date of [...daily.keys()].sort()) {
    if (!isActive(date)) continue;
    run = previous && addDays(previous, 1) === date ? run + 1 : 1;
    previous = date;
    if (run > longest) longest = run;
  }
  longest = Math.max(longest, current);
  let lastActiveDate = null;
  for (const date of [...daily.keys()].sort()) if (isActive(date)) lastActiveDate = date;
  return { current, longest, todayActive, lastActiveDate };
}
function toBreakdowns(rows, totalTokens, limit) {
  return rows.slice().sort((a, b) => b.totalTokens - a.totalTokens).slice(0, Math.max(1, limit)).map((row) => ({
    key: row.key,
    label: row.label,
    ...row.color ? { color: row.color } : {},
    ...row.inputTokens !== void 0 ? { inputTokens: row.inputTokens } : {},
    ...row.outputTokens !== void 0 ? { outputTokens: row.outputTokens } : {},
    ...row.cacheReadTokens !== void 0 ? { cacheReadTokens: row.cacheReadTokens } : {},
    ...row.cacheWriteTokens !== void 0 ? { cacheWriteTokens: row.cacheWriteTokens } : {},
    ...row.reasoningTokens !== void 0 ? { reasoningTokens: row.reasoningTokens } : {},
    totalTokens: row.totalTokens,
    costUsd: row.costUsd,
    messages: row.messages,
    share: totalTokens > 0 ? row.totalTokens / totalTokens : 0,
    ...row.models ? { models: row.models } : {},
    ...row.sources ? { sources: row.sources } : {},
    ...row.projects ? { projects: row.projects } : {}
  }));
}
function assembleSummary(raw, options) {
  const timezone = resolveTimezone(options.timezone);
  const now = options.now ?? Date.now();
  const today = dateKey(now, timezone);
  const start = rangeStartKey(options.range, today);
  const dailyDays = Math.max(1, Math.min(366, Math.floor(options.dailyDays ?? DEFAULT_DAILY_DAYS)));
  const dailyMap = /* @__PURE__ */ new Map();
  for (const point of raw.daily) dailyMap.set(point.date, point);
  const rangeDays = [...dailyMap.values()].filter((d) => d.date >= start);
  const totals = totalsFromDaily(rangeDays, raw.sessions);
  const todayPoint = dailyMap.get(today) ?? zeroDailyPoint(today);
  const todayTotals = {
    inputTokens: todayPoint.inputTokens,
    outputTokens: todayPoint.outputTokens,
    cacheReadTokens: todayPoint.cacheReadTokens,
    cacheWriteTokens: todayPoint.cacheWriteTokens,
    reasoningTokens: todayPoint.reasoningTokens,
    totalTokens: todayPoint.totalTokens,
    unpricedTokens: todayPoint.unpricedTokens,
    costUsd: todayPoint.costUsd,
    messages: todayPoint.messages,
    sessions: 0
  };
  const daily = dateRangeKeys(today, dailyDays).map(
    (date) => dailyMap.get(date) ?? zeroDailyPoint(date)
  );
  const hourly = Array.from({ length: 24 }, (_, hour) => {
    const found = raw.hourly.find((h) => h.hour === hour);
    return found ?? zeroHourPoint(hour);
  });
  const quotas = raw.quotas && raw.quotas.length > 0 ? raw.quotas : void 0;
  return {
    version: 1,
    generatedAt: now,
    range: options.range,
    timezone,
    totals,
    today: todayTotals,
    streak: computeStreak(dailyMap, today),
    daily,
    hourly,
    models: toBreakdowns(raw.models, totals.totalTokens, 8),
    sources: toBreakdowns(raw.sources, totals.totalTokens, SOURCE_IDS.length),
    projects: toBreakdowns(raw.projects, totals.totalTokens, 8),
    live: raw.live.slice(0, options.liveLimit ?? 6),
    lastEventAt: raw.lastEventAt,
    unpricedModels: raw.unpricedModels.slice(0, 5),
    collector: mergeCollectorMeta(raw.collector),
    ...quotas ? { quotas } : {}
  };
}
var EMPTY_COLLECTOR = mergeCollectorMeta({ version: "core" });

// packages/core/src/demo.ts
var MODEL_SPECS = [
  {
    source: "claude",
    model: "claude-sonnet-4-6",
    provider: "anthropic",
    weight: 26,
    cacheRead: [1.2, 2.8],
    cacheWrite: [0.15, 0.9],
    output: [180, 1800],
    longOutputChance: 0.12
  },
  {
    source: "claude",
    model: "claude-opus-4-6",
    provider: "anthropic",
    weight: 12,
    cacheRead: [1.5, 3.2],
    cacheWrite: [0.2, 1.1],
    output: [220, 2400],
    longOutputChance: 0.16,
    reasoning: true
  },
  {
    source: "claude",
    model: "claude-haiku-4-6",
    provider: "anthropic",
    weight: 8,
    cacheRead: [0.8, 2],
    cacheWrite: [0.05, 0.4],
    output: [120, 900]
  },
  {
    source: "codex",
    model: "gpt-6.2-astra",
    provider: "openai",
    weight: 20,
    cacheRead: [0.8, 2.2],
    cacheWrite: [0, 0],
    output: [200, 2200],
    longOutputChance: 0.14,
    reasoning: true
  },
  {
    source: "codex",
    model: "gpt-5.2-codex",
    provider: "openai",
    weight: 10,
    cacheRead: [0.6, 1.8],
    cacheWrite: [0, 0],
    output: [160, 1600],
    longOutputChance: 0.1,
    reasoning: true
  },
  {
    source: "dsh",
    model: "deepseek-flash",
    provider: "deepseek-official",
    weight: 12,
    cacheRead: [0.5, 1.6],
    cacheWrite: [0, 0],
    output: [150, 1400],
    longOutputChance: 0.08
  },
  {
    source: "dsh",
    model: "deepseek-v4",
    provider: "deepseek-official",
    weight: 6,
    cacheRead: [0.4, 1.4],
    cacheWrite: [0, 0],
    output: [200, 2e3],
    longOutputChance: 0.12,
    reasoning: true
  },
  {
    source: "opencode",
    model: "glm-4.7-free",
    provider: "opencode",
    weight: 4,
    cacheRead: [0.2, 1],
    cacheWrite: [0, 0],
    output: [150, 1200]
  },
  {
    source: "opencode",
    model: "kimi-k2.5",
    provider: "moonshot",
    weight: 3,
    cacheRead: [0.3, 1.2],
    cacheWrite: [0, 0],
    output: [180, 1500]
  },
  {
    source: "antigravity",
    model: "gemini-3.8-flash",
    provider: "google",
    weight: 14,
    cacheRead: [1.2, 3],
    cacheWrite: [0, 0],
    output: [180, 1800],
    longOutputChance: 0.1,
    reasoning: true
  }
];
var PROJECTS = [
  "acme/desktop-app",
  "acme/api-gateway",
  "personal/notes",
  "oss/token-island",
  "work/data-pipeline",
  "scratch/experiments",
  "acme/design-system",
  "personal/dotfiles"
];
var CWD_BY_PROJECT = {
  "acme/desktop-app": "/Users/demo/code/acme/desktop-app",
  "acme/api-gateway": "/Users/demo/code/acme/api-gateway",
  "personal/notes": "/Users/demo/notes",
  "oss/token-island": "/Users/demo/code/token-island",
  "work/data-pipeline": "/Users/demo/work/data-pipeline",
  "scratch/experiments": "/Users/demo/scratch/experiments",
  "acme/design-system": "/Users/demo/code/acme/design-system",
  "personal/dotfiles": "/Users/demo/dotfiles"
};
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function pickWeighted(rand, items) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = rand() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1];
}
function between(rand, min, max) {
  return min + rand() * (max - min);
}
function round(value) {
  return Math.max(0, Math.round(value));
}
var HOUR_WEIGHTS = [
  1,
  0.6,
  0.4,
  0.2,
  0.2,
  0.4,
  1,
  2,
  3.5,
  5,
  6,
  6.5,
  4,
  4.5,
  6,
  6.5,
  6,
  5.5,
  4.5,
  4,
  3.5,
  3,
  2.4,
  1.6
];
function pickHour(rand) {
  const total = HOUR_WEIGHTS.reduce((sum, w) => sum + w, 0);
  let roll = rand() * total;
  for (let hour = 0; hour < 24; hour += 1) {
    roll -= HOUR_WEIGHTS[hour];
    if (roll <= 0) return hour;
  }
  return 22;
}
function buildEvent(rand, params) {
  const { spec } = params;
  const baseInput = 900 + Math.pow(rand(), 1.7) * 34e3;
  const inputTokens = round(baseInput);
  const cacheFactor = between(rand, spec.cacheRead[0], spec.cacheRead[1]);
  const cacheReadTokens = rand() < 0.08 ? 0 : round(inputTokens * cacheFactor);
  const cacheWriteTokens = spec.cacheWrite ? rand() < 0.35 ? round(inputTokens * between(rand, spec.cacheWrite[0], spec.cacheWrite[1])) : 0 : 0;
  const long = rand() < (spec.longOutputChance ?? 0);
  const outputTokens = round(
    long ? between(rand, 4200, 12e3) : between(rand, spec.output[0], spec.output[1])
  );
  const reasoningTokens = spec.reasoning ? round(outputTokens * between(rand, 0.15, 0.75)) : 0;
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const localDate = dateKey(params.ts, params.timezone);
  const hour = Number(new Intl.DateTimeFormat("en-CA", { timeZone: params.timezone, hour: "2-digit", hourCycle: "h23" }).format(new Date(params.ts)));
  return {
    id: `demo:${spec.source}:${params.sessionId}:${params.index}`,
    source: spec.source,
    sessionId: params.sessionId,
    messageId: `demo-msg-${params.sessionId}-${params.index}`,
    ts: params.ts,
    date: localDate,
    hour,
    model: spec.model,
    provider: spec.provider,
    agent: params.agent,
    project: params.project,
    cwd: CWD_BY_PROJECT[params.project] ?? `/Users/demo/code/${params.project}`,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    costUsd: estimateCostUsd(
      { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
      spec.model,
      spec.provider
    )
  };
}
function generateDemoEvents(options = {}) {
  const now = options.now ?? Date.now();
  const timezone = resolveTimezone(options.timezone);
  const days = Math.max(1, Math.min(365, Math.floor(options.days ?? 120)));
  const seed = options.seed ?? 42;
  const liveSessions = Math.max(0, Math.min(3, options.liveSessions ?? 2));
  const rand = mulberry32(seed);
  const events = [];
  const todayKey = dateKey(now, timezone);
  const todayStart = startOfLocalDay(now, timezone);
  const todayKeyFromNow = todayKey;
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const dayStart = startOfLocalDay(todayStart - offset * 864e5 + 12 * 36e5, timezone);
    const dayKey = dateKey(dayStart + 12 * 36e5, timezone);
    const isToday = dayKey === todayKeyFromNow;
    const weekday = new Date(dayStart + 12 * 36e5).getDay();
    const weekend = weekday === 0 || weekday === 6;
    const recent = offset <= 5;
    const activeProbability = isToday ? 1 : recent ? 1 : weekend ? 0.55 : 0.82;
    if (!isToday && offset > 5 && rand() > activeProbability) continue;
    const sessionCount = 2 + Math.floor(rand() * (weekend ? 3 : 5));
    for (let s = 0; s < sessionCount; s += 1) {
      const project = PROJECTS[Math.floor(rand() * PROJECTS.length)];
      const sessionId = `demo-${dayKey}-${s}-${Math.floor(rand() * 1e6).toString(36)}`;
      const eventCount = 3 + Math.floor(rand() * 13);
      for (let e = 0; e < eventCount; e += 1) {
        const spec = pickWeighted(rand, MODEL_SPECS);
        let ts;
        if (isToday) {
          const elapsed = Math.max(1, now - todayStart);
          const skew = Math.pow(rand(), 1.6);
          ts = todayStart + Math.floor(elapsed * skew);
        } else {
          const hour = pickHour(rand);
          const minute = Math.floor(rand() * 60);
          const second = Math.floor(rand() * 60);
          ts = dayStart + hour * 36e5 + minute * 6e4 + second * 1e3;
        }
        if (ts > now) ts = now - Math.floor(rand() * 6e4);
        events.push(
          buildEvent(rand, {
            ts,
            timezone,
            sessionId,
            project,
            spec,
            index: e,
            agent: rand() < 0.16 ? "subagent" : "main"
          })
        );
      }
    }
  }
  const recentPool = events.filter((event) => event.date === todayKey);
  if (liveSessions > 0 && recentPool.length > 0) {
    for (let i = 0; i < liveSessions; i += 1) {
      const candidate = recentPool[recentPool.length - 1 - i];
      if (!candidate) continue;
      candidate.ts = now - (2e4 + i * 45e3 + Math.floor(rand() * 2e4));
      candidate.date = dateKey(candidate.ts, timezone);
    }
    events.sort((a, b) => a.ts - b.ts);
  }
  return events;
}
function generateDemoQuotas(now = Date.now()) {
  return [
    {
      id: "codex:codex",
      source: "codex",
      label: "OpenAI Codex",
      plan: "pro",
      windows: [
        {
          id: "primary",
          label: "5h",
          usedPercent: 34,
          windowMinutes: 300,
          resetsAt: now + 2 * 36e5 + 42 * 6e4
        },
        {
          id: "secondary",
          label: "7d",
          usedPercent: 72,
          windowMinutes: 10080,
          resetsAt: now + 3 * 864e5 + 5 * 36e5
        }
      ],
      credits: {
        hasCredits: true,
        unlimited: false,
        balance: 128.5
      },
      limitReached: null,
      updatedAt: now - 45e3
    },
    {
      id: "claude:default",
      source: "claude",
      label: "Claude Code",
      plan: null,
      windows: [
        {
          id: "five_hour",
          label: "5h",
          usedPercent: 48,
          windowMinutes: 300,
          resetsAt: now + 1 * 36e5 + 18 * 6e4
        },
        {
          id: "seven_day",
          label: "7d",
          usedPercent: 26,
          windowMinutes: 10080,
          resetsAt: now + 4 * 864e5 + 11 * 36e5
        }
      ],
      credits: null,
      limitReached: null,
      updatedAt: now - 12e4
    }
  ];
}

// packages/core/src/pixel.ts
var PIXEL = {
  /** Page / wallpaper background. */
  bg: "#0b0b12",
  /** Slightly lifted background for striped sections. */
  bgRaised: "#10101b",
  /** Panel fill. */
  surface: "#14121d",
  /** Secondary panel / inset well. */
  surfaceAlt: "#1b1928",
  /** Deep inset (track background). */
  inset: "#090910",
  /** Default 2px border. */
  border: "#332d4a",
  /** Highlight border on the top/left edge of raised panels. */
  borderHi: "#57507a",
  /** Primary ink. */
  ink: "#f4f2ff",
  /** Secondary ink. */
  inkDim: "#a39fc4",
  /** Tertiary ink / axis labels. */
  inkFaint: "#6b6689",
  /** Brand / success / live. */
  teal: "#3be8b0",
  /** Cache / secondary data. */
  blue: "#5b9dff",
  /** Output / tertiary data. */
  purple: "#b388ff",
  /** Warning / streak. */
  amber: "#ffc857",
  /** Error. */
  red: "#ff6b6b",
  /** Positive trend. */
  green: "#7dff9b",
  /** Silkscreen accent for "today" highlights. */
  mint: "#8fffe0"
};
var PIXEL_SERIES = [
  PIXEL.teal,
  PIXEL.purple,
  PIXEL.blue,
  PIXEL.amber,
  PIXEL.green,
  PIXEL.red,
  PIXEL.mint,
  PIXEL.inkDim
];

// apps/collector/src/config.ts
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// apps/collector/src/sources/log-paths.mjs
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
function orcaDataDirs(home, env) {
  const override = env.ORCA_USER_DATA_PATH?.trim();
  if (override && isAbsolute(override)) return [override];
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const appData = env.APPDATA?.trim();
  return [
    join(home, "Library", "Application Support", "orca"),
    join(home, "Library", "Application Support", "Orca"),
    join(xdg && isAbsolute(xdg) ? xdg : join(home, ".config"), "orca"),
    join(home, ".local", "share", "orca"),
    // headless and WSL hosts
    join(appData && isAbsolute(appData) ? appData : join(home, "AppData", "Roaming"), "orca")
  ];
}
function existingLogPaths(paths, files = false) {
  const seen = /* @__PURE__ */ new Set();
  return paths.filter((candidate) => {
    try {
      const stat = statSync(candidate, { bigint: true, throwIfNoEntry: false });
      if (!stat || !(files ? stat.isFile() : stat.isDirectory())) return false;
      const key = `${stat.dev}:${stat.ino}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } catch {
      return false;
    }
  });
}
function children(parent) {
  try {
    return readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => join(parent, entry.name)).sort();
  } catch {
    return [];
  }
}
function latestCodexStateDb(home, entries) {
  let bestVersion = -1;
  let bestPath = null;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = /^state_(\d+)\.sqlite$/.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    if (Number.isFinite(version) && version > bestVersion) {
      bestVersion = version;
      bestPath = join(home, entry.name);
    }
  }
  return bestPath;
}
function orcaLogPaths(source, dirs, nativePaths = []) {
  const paths = [...nativePaths];
  for (const dir of existingLogPaths(dirs)) {
    switch (source) {
      case "codex": {
        const runtime = join(dir, "codex-runtime-home");
        const homes = [
          join(runtime, "home"),
          join(runtime, "active", "host", "home"),
          ...children(join(dir, "codex-accounts")).map((account) => join(account, "home"))
        ];
        for (const home of homes) {
          paths.push(join(home, "sessions"), join(home, "archived_sessions"));
        }
        break;
      }
      case "claude":
        for (const profile of children(join(dir, "claude-profiles"))) {
          paths.push(join(profile, "home", "projects"), join(profile, "home", "transcripts"));
        }
        break;
      case "opencode":
        for (const account of children(join(dir, "managed-data-accounts", "opencode"))) {
          paths.push(join(account, "data", "opencode", "opencode.db"));
        }
        break;
      case "antigravity":
        paths.push(
          join(dir, "antigravity-agy-chat", "antigravity-acp"),
          join(dir, "antigravity-chat", "antigravity-acp")
        );
        for (const profile of children(join(dir, "antigravity-profiles"))) {
          paths.push(join(profile, "antigravity-cli"));
        }
        for (const slot of children(join(dir, "agy-sessions"))) paths.push(slot);
        break;
    }
  }
  const existing = existingLogPaths(paths, source === "opencode");
  if (source === "codex") {
    const remaining = new Set(paths.map((dir) => dirname(dir)));
    for (const dir of existing) remaining.delete(dirname(dir));
    const indexes = [];
    for (const home of existingLogPaths([...remaining])) {
      try {
        const index = latestCodexStateDb(home, readdirSync(home, { withFileTypes: true }));
        if (index) indexes.push(index);
      } catch {
      }
    }
    return existing.concat(existingLogPaths(indexes, true));
  }
  if (source !== "antigravity") return existing;
  return existing.filter((root) => existsSync(join(root, "conversations")) || existsSync(join(root, "brain")));
}

// apps/collector/src/config.ts
var DEFAULT_PORT = 47118;
var DEMO_PORT = 47119;
var DEFAULT_BACKFILL_DAYS = 30;
var DEFAULT_SCAN_INTERVAL_MS = 2e3;
var DEFAULT_LIVE_WINDOW_MS2 = 6e5;
function clampInt(value, fallback, min, max) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}
function expandPath(value, homeDir) {
  const trimmed = value.trim();
  if (trimmed.length === 0) return homeDir;
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/")) return path.join(homeDir, trimmed.slice(2));
  if (path.isAbsolute(trimmed)) return path.normalize(trimmed);
  return path.resolve(homeDir, trimmed);
}
function resolveStateHome(env, homeDir) {
  const override = typeof env.TOKEN_ISLAND_HOME === "string" ? env.TOKEN_ISLAND_HOME.trim() : "";
  if (override.length > 0) return expandPath(override, homeDir);
  return path.join(homeDir, ".token-island");
}
function parsePort(value) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return null;
  return parsed;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizePrices(value) {
  if (!Array.isArray(value)) return [];
  const prices = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const match = typeof entry.match === "string" ? entry.match.trim() : "";
    const input = Number(entry.input);
    const output = Number(entry.output);
    if (!match || !Number.isFinite(input) || !Number.isFinite(output)) continue;
    const override = { match, input, output };
    const cacheRead = Number(entry.cacheRead);
    if (Number.isFinite(cacheRead)) override.cacheRead = cacheRead;
    const cacheWrite = Number(entry.cacheWrite);
    if (Number.isFinite(cacheWrite)) override.cacheWrite = cacheWrite;
    if (typeof entry.note === "string") override.note = entry.note;
    prices.push(override);
  }
  return prices;
}
function normalizeCloudConfig(value, env = {}) {
  const raw = isRecord(value) ? value : {};
  const envKey = typeof env.TOKEN_ISLAND_API_KEY === "string" ? env.TOKEN_ISLAND_API_KEY.trim() : "";
  const fileKey = typeof raw.apiKey === "string" ? raw.apiKey : "";
  const apiKey = envKey || fileKey;
  return {
    enabled: raw.enabled === true || envKey.length > 0 && typeof raw.url === "string" && raw.url.trim().length > 0,
    url: typeof raw.url === "string" ? raw.url.trim() : "",
    username: typeof raw.username === "string" ? raw.username : "",
    apiKey,
    autoSync: raw.autoSync !== false,
    intervalMinutes: clampInt(raw.intervalMinutes, 15, 1, 1440)
  };
}
function readCloudSettings(configPath, env = process.env) {
  const { raw, error } = readRawConfigFile(configPath);
  return { cloud: normalizeCloudConfig(raw.cloud, env), error };
}
function readRawConfigFile(configPath) {
  let text;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    const code = error.code;
    if (code === "ENOENT") return { raw: {}, error: null };
    return { raw: {}, error: `cannot read config: ${error.message}` };
  }
  try {
    const parsed = JSON.parse(text);
    if (!isRecord(parsed)) return { raw: {}, error: "config is not a JSON object" };
    return { raw: parsed, error: null };
  } catch (error) {
    return { raw: {}, error: `invalid config JSON: ${error.message}` };
  }
}
function loadConfig(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const home = resolveStateHome(env, homeDir);
  const configPath = path.join(home, "config.json");
  const { raw, error } = readRawConfigFile(configPath);
  const envPort = parsePort(env.TOKEN_ISLAND_PORT);
  const filePort = parsePort(raw.port);
  const port = envPort ?? filePort ?? DEFAULT_PORT;
  const demoPort = parsePort(env.TOKEN_ISLAND_DEMO_PORT) ?? parsePort(raw.demoPort) ?? DEMO_PORT;
  const timezoneSetting = typeof raw.timezone === "string" && raw.timezone.trim().length > 0 ? raw.timezone.trim() : "auto";
  const timezone = resolveTimezone(timezoneSetting === "auto" ? void 0 : timezoneSetting);
  const defaultPaths = {
    claude: path.join(homeDir, ".claude"),
    codex: path.join(homeDir, ".codex"),
    opencode: path.join(homeDir, ".local", "share", "opencode"),
    dsh: path.join(homeDir, ".dsh"),
    antigravity: path.join(homeDir, ".gemini", "antigravity")
  };
  const filePaths = isRecord(raw.paths) ? raw.paths : {};
  const paths = {
    claude: expandPath(filePaths.claude ?? defaultPaths.claude, homeDir),
    codex: expandPath(filePaths.codex ?? defaultPaths.codex, homeDir),
    opencode: expandPath(filePaths.opencode ?? defaultPaths.opencode, homeDir),
    dsh: expandPath(filePaths.dsh ?? defaultPaths.dsh, homeDir),
    antigravity: expandPath(filePaths.antigravity ?? defaultPaths.antigravity, homeDir)
  };
  const fileSources = isRecord(raw.sources) ? raw.sources : {};
  const sources = {
    claude: fileSources.claude !== false,
    codex: fileSources.codex !== false,
    opencode: fileSources.opencode !== false,
    dsh: fileSources.dsh !== false,
    antigravity: fileSources.antigravity !== false,
    gemini: fileSources.gemini === true
  };
  return {
    home,
    configPath,
    dbPath: path.join(home, "data.db"),
    demoDbPath: path.join(home, "demo.db"),
    port,
    demoPort,
    timezoneSetting,
    timezone,
    backfillDays: clampInt(raw.backfillDays, DEFAULT_BACKFILL_DAYS, 1, 3650),
    scanIntervalMs: clampInt(raw.scanIntervalMs, DEFAULT_SCAN_INTERVAL_MS, 250, 36e5),
    liveWindowMs: clampInt(raw.liveWindowMs, DEFAULT_LIVE_WINDOW_MS2, 6e4, 864e5),
    sources,
    paths,
    orcaDataDirs: orcaDataDirs(homeDir, env),
    prices: normalizePrices(raw.prices),
    cloud: normalizeCloudConfig(raw.cloud, env),
    raw,
    configError: error
  };
}

// apps/collector/src/db.ts
import { mkdirSync, rmSync } from "node:fs";
import path2 from "node:path";
import { DatabaseSync } from "node:sqlite";
var SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL,
  date TEXT NOT NULL,
  hour INTEGER NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  agent TEXT NOT NULL DEFAULT 'main',
  project TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  ingested_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_date ON events(date);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(source, session_id);
CREATE TABLE IF NOT EXISTS file_state (
  path TEXT PRIMARY KEY, offset INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quota_snapshots (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL
);
`;
var INSERT_EVENT = `
INSERT INTO events (
  id, source, session_id, message_id, ts, date, hour, model, provider, agent, project, cwd,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
  total_tokens, cost_usd, ingested_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO NOTHING
`;
var SELECT_EVENT_BY_ID = "SELECT * FROM events WHERE id = ?";
var UPDATE_EVENT_TOKENS = `
UPDATE events SET
  input_tokens = ?,
  output_tokens = ?,
  cache_read_tokens = ?,
  cache_write_tokens = ?,
  reasoning_tokens = ?,
  total_tokens = ?,
  cost_usd = ?,
  ingested_at = ?
WHERE id = ?
`;
function toNumber(value, fallback = 0) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function rowToEvent(row) {
  return {
    id: String(row.id),
    source: row.source,
    sessionId: String(row.session_id),
    messageId: String(row.message_id ?? ""),
    ts: toNumber(row.ts),
    date: String(row.date),
    hour: toNumber(row.hour),
    model: String(row.model ?? ""),
    provider: String(row.provider ?? ""),
    agent: String(row.agent ?? "main"),
    project: String(row.project ?? ""),
    cwd: String(row.cwd ?? ""),
    inputTokens: toNumber(row.input_tokens),
    outputTokens: toNumber(row.output_tokens),
    cacheReadTokens: toNumber(row.cache_read_tokens),
    cacheWriteTokens: toNumber(row.cache_write_tokens),
    reasoningTokens: toNumber(row.reasoning_tokens),
    totalTokens: toNumber(row.total_tokens),
    costUsd: row.cost_usd === null || row.cost_usd === void 0 ? null : toNumber(row.cost_usd)
  };
}
var Store = class {
  path;
  db;
  closed = false;
  constructor(dbPath) {
    this.path = dbPath;
    if (dbPath !== ":memory:") mkdirSync(path2.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA);
  }
  /**
   * Inserts a batch of events in a single transaction, upgrading any existing
   * row whose token counters grew monotonically (e.g. an in-flight streaming
   * message observed across two scan passes).
   */
  insertEvents(events, prices = []) {
    if (events.length === 0) return { inserted: [], updated: [], duplicates: 0 };
    const inserted = [];
    const updated = [];
    let duplicates = 0;
    const statement = this.db.prepare(INSERT_EVENT);
    const selectById = this.db.prepare(SELECT_EVENT_BY_ID);
    const updateTokens = this.db.prepare(UPDATE_EVENT_TOKENS);
    this.db.exec("BEGIN");
    try {
      const ingestedAt = Date.now();
      for (const event of events) {
        const result = statement.run(
          event.id,
          event.source,
          event.sessionId,
          event.messageId,
          event.ts,
          event.date,
          event.hour,
          event.model,
          event.provider,
          event.agent,
          event.project,
          event.cwd,
          event.inputTokens,
          event.outputTokens,
          event.cacheReadTokens,
          event.cacheWriteTokens,
          event.reasoningTokens,
          event.totalTokens,
          event.costUsd,
          ingestedAt
        );
        if (Number(result.changes) > 0) {
          inserted.push(event);
          continue;
        }
        const existingRow = selectById.get(event.id);
        if (!existingRow) {
          duplicates += 1;
          continue;
        }
        const previous = rowToEvent(existingRow);
        const inputTokens = Math.max(previous.inputTokens, event.inputTokens);
        const outputTokens = Math.max(previous.outputTokens, event.outputTokens);
        const cacheReadTokens = Math.max(previous.cacheReadTokens, event.cacheReadTokens);
        const cacheWriteTokens = Math.max(previous.cacheWriteTokens, event.cacheWriteTokens);
        const reasoningTokens = Math.min(outputTokens, Math.max(previous.reasoningTokens, event.reasoningTokens));
        if (inputTokens === previous.inputTokens && outputTokens === previous.outputTokens && cacheReadTokens === previous.cacheReadTokens && cacheWriteTokens === previous.cacheWriteTokens && reasoningTokens === previous.reasoningTokens) {
          duplicates += 1;
          continue;
        }
        const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
        const recomputedCost = estimateCostUsd(
          { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
          previous.model,
          previous.provider,
          prices
        );
        const costUsd = recomputedCost !== null ? recomputedCost : event.costUsd !== null ? Math.max(previous.costUsd ?? 0, event.costUsd) : previous.costUsd;
        updateTokens.run(
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          totalTokens,
          costUsd,
          ingestedAt,
          previous.id
        );
        const next = {
          ...previous,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          totalTokens,
          costUsd
        };
        updated.push({ previous, next });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
      }
      throw error;
    }
    return { inserted, updated, duplicates };
  }
  getFileState(filePath) {
    const row = this.db.prepare("SELECT offset, mtime_ms, size FROM file_state WHERE path = ?").get(filePath);
    if (!row) return null;
    return { offset: toNumber(row.offset), mtimeMs: toNumber(row.mtime_ms), size: toNumber(row.size) };
  }
  setFileState(filePath, state) {
    this.db.prepare(
      `INSERT INTO file_state (path, offset, mtime_ms, size, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           offset = excluded.offset, mtime_ms = excluded.mtime_ms,
           size = excluded.size, updated_at = excluded.updated_at`
    ).run(
      filePath,
      Math.max(0, Math.floor(state.offset)),
      Math.max(0, Math.floor(state.mtimeMs)),
      Math.max(0, Math.floor(state.size)),
      Date.now()
    );
  }
  getKv(key) {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
    return row && row.value !== void 0 && row.value !== null ? String(row.value) : null;
  }
  setKv(key, value) {
    this.db.prepare(
      `INSERT INTO kv (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, value);
  }
  deleteKv(key) {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
  }
  /** Upserts a quota snapshot monotonically by `updatedAt` (latest observation wins). */
  upsertQuota(snapshot) {
    const existing = this.db.prepare("SELECT updated_at FROM quota_snapshots WHERE id = ?").get(snapshot.id);
    const incomingTs = Math.max(0, Math.floor(snapshot.updatedAt));
    if (existing && toNumber(existing.updated_at) > incomingTs) {
      return false;
    }
    this.db.prepare(
      `INSERT INTO quota_snapshots (id, source, updated_at, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           source = excluded.source,
           updated_at = excluded.updated_at,
           payload = excluded.payload`
    ).run(snapshot.id, snapshot.source, incomingTs, JSON.stringify(snapshot));
    return true;
  }
  /** Batch monotonic upsert for quota snapshots. */
  upsertQuotas(snapshots) {
    if (snapshots.length === 0) return 0;
    let written = 0;
    this.db.exec("BEGIN");
    try {
      for (const snapshot of snapshots) {
        if (this.upsertQuota(snapshot)) written += 1;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
      }
      throw error;
    }
    return written;
  }
  /** Lists persisted quota snapshots ordered by source and id. */
  listQuotas() {
    const rows = this.db.prepare("SELECT payload FROM quota_snapshots ORDER BY source ASC, id ASC").all();
    const out = [];
    for (const row of rows) {
      if (typeof row.payload !== "string") continue;
      try {
        const parsed = JSON.parse(row.payload);
        if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.windows)) {
          out.push(parsed);
        }
      } catch {
      }
    }
    return out;
  }
  /** Streams all persisted events in time order (used to warm the aggregator on boot). */
  *iterateEvents() {
    const statement = this.db.prepare("SELECT * FROM events ORDER BY ts");
    for (const row of statement.iterate()) {
      yield rowToEvent(row);
    }
  }
  countEvents() {
    const row = this.db.prepare("SELECT COUNT(*) AS events FROM events").get();
    return toNumber(row?.events);
  }
  lastEventAt() {
    const row = this.db.prepare("SELECT MAX(ts) AS last_event_at FROM events").get();
    const value = row?.last_event_at;
    return value === null || value === void 0 ? null : toNumber(value);
  }
  sourceEventStats() {
    const rows = this.db.prepare("SELECT source, COUNT(*) AS events, MAX(ts) AS last_event_at FROM events GROUP BY source").all();
    const stats = /* @__PURE__ */ new Map();
    for (const row of rows) {
      if (typeof row.source !== "string") continue;
      stats.set(row.source, {
        events: toNumber(row.events),
        lastEventAt: row.last_event_at === null || row.last_event_at === void 0 ? null : toNumber(row.last_event_at)
      });
    }
    return stats;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
  /** Best-effort deletion of the SQLite database and its WAL side files (`--reset`). */
  static removeDatabaseFiles(dbPath) {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
      }
    }
  }
};

// apps/collector/src/scanner.ts
import { existsSync as existsSync5, promises as fs5 } from "node:fs";
import path10 from "node:path";

// apps/collector/src/quotas.ts
import { promises as fs2 } from "node:fs";
import path4 from "node:path";

// apps/collector/src/sources/util.ts
import fs from "node:fs";
import path3 from "node:path";
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonNegativeInt(value) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}
function stringValue(value) {
  return typeof value === "string" ? value : "";
}
function parseTimestamp(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function sumTokens(counts) {
  return nonNegativeInt(counts.inputTokens) + nonNegativeInt(counts.outputTokens) + nonNegativeInt(counts.cacheReadTokens) + nonNegativeInt(counts.cacheWriteTokens);
}
var MAX_PROJECT_CACHE_SIZE = 2048;
var projectCache = /* @__PURE__ */ new Map();
function parseGitRemoteSlug(remoteUrl) {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return null;
  let repoPath = "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      repoPath = parsed.pathname;
    } catch {
      return null;
    }
  } else {
    const scpMatch = /^[^@\s/]+@[^:\s/]+:(.+)$/.exec(trimmed);
    if (!scpMatch) return null;
    repoPath = scpMatch[1] ?? "";
  }
  const cleaned = repoPath.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
  if (cleaned.length === 0 || !cleaned.includes("/")) return null;
  return cleaned.toLowerCase();
}
function extractRemoteUrlFromGitConfig(configText) {
  let currentRemote = null;
  let originUrl = null;
  let firstRemoteUrl = null;
  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const remoteMatch = /^\[remote\s+"([^"]+)"\]/i.exec(line);
      currentRemote = remoteMatch ? remoteMatch[1] ?? null : null;
      continue;
    }
    if (currentRemote !== null) {
      const urlMatch = /^url\s*=\s*(.+)$/i.exec(line);
      if (urlMatch && urlMatch[1]) {
        const url = urlMatch[1].trim();
        if (currentRemote === "origin") {
          originUrl = url;
          break;
        }
        if (firstRemoteUrl === null) {
          firstRemoteUrl = url;
        }
      }
    }
  }
  return originUrl ?? firstRemoteUrl;
}
function findGitConfigPath(startDir) {
  let dir = path3.resolve(startDir);
  for (let depth = 0; depth < 16; depth += 1) {
    const dotGit = path3.join(dir, ".git");
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        const cfg = path3.join(dotGit, "config");
        if (fs.existsSync(cfg)) return cfg;
      } else if (stat.isFile()) {
        const pointer = fs.readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)$/im.exec(pointer);
        if (match && match[1]) {
          const worktreeGitDir = path3.resolve(dir, match[1].trim());
          const commonDirFile = path3.join(worktreeGitDir, "commondir");
          if (fs.existsSync(commonDirFile)) {
            const relCommon = fs.readFileSync(commonDirFile, "utf8").trim();
            if (relCommon.length > 0) {
              const commonCfg = path3.join(path3.resolve(worktreeGitDir, relCommon), "config");
              if (fs.existsSync(commonCfg)) return commonCfg;
            }
          }
          const localCfg = path3.join(worktreeGitDir, "config");
          if (fs.existsSync(localCfg)) return localCfg;
        }
      }
    } catch {
    }
    const parent = path3.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function projectFromCwd(cwd) {
  const trimmed = cwd.trim();
  if (trimmed.length === 0) return "unknown";
  const cached = projectCache.get(trimmed);
  if (cached !== void 0) return cached;
  let resolved = null;
  if (path3.isAbsolute(trimmed)) {
    const cfgPath = findGitConfigPath(trimmed);
    if (cfgPath) {
      try {
        const remoteUrl = extractRemoteUrlFromGitConfig(fs.readFileSync(cfgPath, "utf8"));
        if (remoteUrl) {
          resolved = parseGitRemoteSlug(remoteUrl);
        }
      } catch {
      }
    }
  }
  if (!resolved) {
    const base = path3.basename(trimmed);
    resolved = base.length > 0 && base !== "." ? base : "unknown";
  }
  if (projectCache.size >= MAX_PROJECT_CACHE_SIZE) {
    projectCache.clear();
  }
  projectCache.set(trimmed, resolved);
  return resolved;
}
function buildUsageEvent(input, ctx) {
  const inputTokens = nonNegativeInt(input.counts.inputTokens);
  const outputTokens = nonNegativeInt(input.counts.outputTokens);
  const cacheReadTokens = nonNegativeInt(input.counts.cacheReadTokens);
  const cacheWriteTokens = nonNegativeInt(input.counts.cacheWriteTokens);
  const reasoningTokens = nonNegativeInt(input.counts.reasoningTokens);
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const cwd = stringValue(input.cwd).trim();
  const model = input.model.length > 0 ? input.model : "unknown";
  const provider = input.provider ?? "";
  const costUsd = estimateCostUsd(
    { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
    model,
    provider,
    ctx.prices
  );
  return {
    id: input.id,
    source: input.source,
    sessionId: input.sessionId,
    messageId: input.messageId ?? "",
    ts: input.ts,
    date: dateKey(input.ts, ctx.timezone),
    hour: localHour(input.ts, ctx.timezone),
    model,
    provider,
    agent: input.agent && input.agent.length > 0 ? input.agent : "main",
    project: projectFromCwd(cwd),
    cwd,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    costUsd
  };
}
function startOffsetFor(file, prior) {
  if (!prior) return 0;
  if (file.size < prior.offset) return 0;
  return Math.max(0, prior.offset);
}

// apps/collector/src/quotas.ts
var VALID_SOURCE_SET = new Set(SOURCE_IDS);
function roundPercent(value) {
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 10) / 10;
}
function parseFiniteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function normalizeEpochMs(value) {
  const numeric = parseFiniteNumber(value);
  if (numeric !== null) {
    if (numeric <= 0) return null;
    return numeric < 1e12 ? Math.round(numeric * 1e3) : Math.round(numeric);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}
function formatQuotaWindowLabel(windowMinutes, fallback) {
  if (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return fallback;
  }
  const mins = Math.round(windowMinutes);
  if (mins >= 1440 && mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}
function parseCodexWindow(raw, id) {
  if (!isRecord2(raw)) return null;
  const pct = parseFiniteNumber(raw.used_percent ?? raw.used_percentage ?? raw.usedPercent);
  if (pct === null) return null;
  const rawMinutes = parseFiniteNumber(raw.window_minutes ?? raw.windowMinutes);
  const windowMinutes = rawMinutes !== null && rawMinutes > 0 ? Math.round(rawMinutes) : null;
  const resetsAt = normalizeEpochMs(raw.resets_at ?? raw.resetsAt);
  return {
    id,
    label: formatQuotaWindowLabel(windowMinutes, id),
    usedPercent: roundPercent(pct),
    windowMinutes,
    resetsAt
  };
}
function parseCredits(raw) {
  if (!isRecord2(raw)) return null;
  const hasCredits = raw.has_credits === true || raw.hasCredits === true;
  const unlimited = raw.unlimited === true;
  const balance = parseFiniteNumber(raw.balance);
  if (!hasCredits && !unlimited && balance === null) return null;
  return {
    hasCredits,
    unlimited,
    balance
  };
}
function parseCodexRateLimits(raw, updatedAt) {
  if (!isRecord2(raw)) return null;
  const limitId = stringValue(raw.limit_id).trim() || "codex";
  const limitName = stringValue(raw.limit_name).trim();
  const windows = [];
  const primary = parseCodexWindow(raw.primary, "primary");
  if (primary) windows.push(primary);
  const secondary = parseCodexWindow(raw.secondary, "secondary");
  if (secondary) windows.push(secondary);
  windows.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  const credits = parseCredits(raw.credits);
  if (windows.length === 0 && credits === null) return null;
  const planRaw = stringValue(raw.plan_type).trim();
  const limitReachedRaw = stringValue(raw.rate_limit_reached_type).trim();
  const defaultLabel = limitId === "codex" ? SOURCE_META.codex.label : `Codex (${limitId})`;
  return {
    id: `codex:${limitId}`,
    source: "codex",
    label: limitName || defaultLabel,
    plan: planRaw || null,
    windows,
    credits,
    limitReached: limitReachedRaw || null,
    updatedAt: Math.max(0, Math.floor(updatedAt))
  };
}
function claudeWindowMeta(key) {
  if (key === "five_hour") return { label: "5h", windowMinutes: 300 };
  if (key === "seven_day") return { label: "7d", windowMinutes: 10080 };
  if (key === "seven_day_opus") return { label: "7d Opus", windowMinutes: 10080 };
  if (key === "seven_day_sonnet") return { label: "7d Sonnet", windowMinutes: 10080 };
  return { label: key.replace(/_/g, " "), windowMinutes: null };
}
function parseClaudeRateLimits(raw, updatedAt) {
  const rl = isRecord2(raw.rate_limits) ? raw.rate_limits : null;
  if (!rl) return null;
  if ("primary" in rl || "secondary" in rl || "limit_id" in rl) {
    return parseCodexRateLimits(rl, updatedAt);
  }
  const windows = [];
  for (const [key, value] of Object.entries(rl)) {
    if (!isRecord2(value)) continue;
    const pct = parseFiniteNumber(value.used_percentage ?? value.used_percent ?? value.usedPercent);
    if (pct === null) continue;
    const meta = claudeWindowMeta(key);
    const explicitMinutes = parseFiniteNumber(value.window_minutes ?? value.windowMinutes);
    const windowMinutes = explicitMinutes !== null && explicitMinutes > 0 ? Math.round(explicitMinutes) : meta.windowMinutes;
    const label2 = stringValue(value.label).trim() || formatQuotaWindowLabel(windowMinutes, meta.label);
    windows.push({
      id: key,
      label: label2,
      usedPercent: roundPercent(pct),
      windowMinutes,
      resetsAt: normalizeEpochMs(value.resets_at ?? value.resetsAt)
    });
  }
  if (windows.length === 0) return null;
  windows.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  const rawSource = stringValue(raw.source).trim();
  const source = VALID_SOURCE_SET.has(rawSource) ? rawSource : "claude";
  const id = stringValue(raw.id).trim() || `${source}:default`;
  const label = stringValue(raw.label).trim() || SOURCE_META[source].label;
  const plan = stringValue(raw.plan).trim() || null;
  return {
    id,
    source,
    label,
    plan,
    windows,
    credits: parseCredits(raw.credits),
    limitReached: stringValue(raw.limitReached ?? raw.limit_reached).trim() || null,
    updatedAt: Math.max(0, Math.floor(updatedAt))
  };
}
function parseCanonicalQuota(raw, updatedAt) {
  const rawSource = stringValue(raw.source).trim();
  if (!VALID_SOURCE_SET.has(rawSource)) return null;
  const source = rawSource;
  if (!Array.isArray(raw.windows)) return null;
  const windows = [];
  for (const item of raw.windows) {
    if (!isRecord2(item)) continue;
    const used = parseFiniteNumber(item.usedPercent ?? item.used_percent ?? item.used_percentage);
    if (used === null) continue;
    const id2 = stringValue(item.id).trim() || `w${windows.length + 1}`;
    const rawMinutes = parseFiniteNumber(item.windowMinutes ?? item.window_minutes);
    const windowMinutes = rawMinutes !== null && rawMinutes > 0 ? Math.round(rawMinutes) : null;
    const label2 = stringValue(item.label).trim() || formatQuotaWindowLabel(windowMinutes, id2);
    windows.push({
      id: id2,
      label: label2,
      usedPercent: roundPercent(used),
      windowMinutes,
      resetsAt: normalizeEpochMs(item.resetsAt ?? item.resets_at)
    });
  }
  const credits = parseCredits(raw.credits);
  if (windows.length === 0 && credits === null) return null;
  const id = stringValue(raw.id).trim() || `${source}:default`;
  const label = stringValue(raw.label).trim() || SOURCE_META[source].label;
  const plan = stringValue(raw.plan).trim() || null;
  const limitReached = stringValue(raw.limitReached ?? raw.limit_reached).trim() || null;
  return {
    id,
    source,
    label,
    plan,
    windows,
    credits,
    limitReached,
    updatedAt: Math.max(0, Math.floor(updatedAt))
  };
}
function normalizeQuotaInput(raw, defaultNow = Date.now()) {
  if (!isRecord2(raw)) return null;
  const updatedAt = normalizeEpochMs(raw.updatedAt ?? raw.updated_at) ?? Math.max(0, Math.floor(defaultNow));
  if (isRecord2(raw.rate_limits)) {
    return parseClaudeRateLimits(raw, updatedAt);
  }
  if (Array.isArray(raw.windows)) {
    return parseCanonicalQuota(raw, updatedAt);
  }
  if ("primary" in raw || "secondary" in raw || "limit_id" in raw) {
    return parseCodexRateLimits(raw, updatedAt);
  }
  return null;
}
async function scanQuotaDropDir(quotasDir, store) {
  let entries;
  try {
    entries = await fs2.readdir(quotasDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
  let updated = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
    const filePath = path4.join(quotasDir, entry.name);
    try {
      const [stat, text] = await Promise.all([fs2.stat(filePath), fs2.readFile(filePath, "utf8")]);
      const parsed = JSON.parse(text);
      const snapshot = normalizeQuotaInput(parsed, stat.mtimeMs);
      if (snapshot && store.upsertQuota(snapshot)) updated += 1;
    } catch {
    }
  }
  return updated;
}

// apps/collector/src/sources/index.ts
import path9 from "node:path";

// apps/collector/src/sources/antigravity.ts
import { existsSync as existsSync2, promises as fs3, readdirSync as readdirSync2, realpathSync, statSync as statSync2 } from "node:fs";
import path5 from "node:path";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";

// apps/collector/src/stream.ts
import { createReadStream } from "node:fs";
var NEWLINE = 10;
var DEFAULT_CHUNK_SIZE = 1 << 20;
async function readLinesFromOffset(filePath, options) {
  const start = Math.max(0, Math.floor(options.start));
  const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
  let offset = start;
  let stopped = false;
  const pending = [];
  const stream = createReadStream(filePath, { start, highWaterMark: DEFAULT_CHUNK_SIZE });
  try {
    for await (const chunk of stream) {
      const data = chunk;
      let cursor = 0;
      while (true) {
        const newline = data.indexOf(NEWLINE, cursor);
        if (newline === -1) {
          if (cursor < data.length) pending.push(data.subarray(cursor));
          break;
        }
        let line;
        if (pending.length > 0) {
          pending.push(data.subarray(cursor, newline));
          line = Buffer.concat(pending);
          pending.length = 0;
        } else {
          line = data.subarray(cursor, newline);
        }
        offset += line.length + 1;
        options.onLine(line, offset);
        cursor = newline + 1;
        if (offset - start >= maxBytes) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
  } finally {
    stream.destroy();
  }
  const size = options.sizeHint;
  const more = stopped && (size === void 0 ? true : offset < size);
  return { nextOffset: offset, more, bytesRead: offset - start };
}

// apps/collector/src/sources/antigravity.ts
var MAX_WALK_DEPTH = 8;
var MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
var MIN_EPOCH_SEC = 1e9;
var MAX_EPOCH_SEC = 1e10;
var DEFAULT_GEMINI_SURFACES = [
  "antigravity",
  "antigravity-cli",
  "antigravity-ide",
  "antigravity-backup",
  "antigravity-acp"
];
var API_PROVIDER_GOOGLE_VERTEX = 3;
var API_PROVIDER_GOOGLE_GEMINI = 24;
var API_PROVIDER_GOOGLE_EVERGREEN = 30;
var UNRESOLVED_PLACEHOLDER_PREFIX = "model_placeholder_m";
var UNRESOLVED_ID_PREFIX = "antigravity-model-";
var DEFAULT_MODEL = "unknown";
var MODEL_SLUG_RE = /\b(?:gemini|claude|gpt)-[a-z0-9][a-z0-9._-]{1,63}\b/gi;
var FILE_URI_RE = /file:\/\/\/([^\x00-\x20\x7f"'<>\\]+)/i;
function readVarint(buf, startPos) {
  let value = 0n;
  let shift = 0n;
  let pos = startPos;
  for (let i = 0; i < 10; i += 1) {
    const byte = buf[pos];
    if (byte === void 0) return null;
    pos += 1;
    const payload = BigInt(byte & 127);
    if (shift === 63n && payload > 1n) return null;
    value |= payload << shift;
    if ((byte & 128) === 0) return [value, pos];
    shift += 7n;
  }
  return null;
}
function decodeProtoFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tagPair = readVarint(buf, pos);
    if (!tagPair) return null;
    const [tag, afterTag] = tagPair;
    pos = afterTag;
    const wire = Number(tag & 7n);
    const numBig = tag >> 3n;
    if (numBig <= 0n || numBig > 536870911n) return null;
    const number = Number(numBig);
    if (wire === 0) {
      const valPair = readVarint(buf, pos);
      if (!valPair) return null;
      fields.push({ number, wire, varint: valPair[0] });
      pos = valPair[1];
    } else if (wire === 1) {
      if (pos + 8 > buf.length) return null;
      pos += 8;
      fields.push({ number, wire });
    } else if (wire === 2) {
      const lenPair = readVarint(buf, pos);
      if (!lenPair) return null;
      const [lenBig, afterLen] = lenPair;
      if (lenBig < 0n || lenBig > BigInt(buf.length - afterLen)) return null;
      const len = Number(lenBig);
      fields.push({ number, wire, bytes: buf.subarray(afterLen, afterLen + len) });
      pos = afterLen + len;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) return null;
      pos += 4;
      fields.push({ number, wire });
    } else {
      return null;
    }
  }
  return fields;
}
function safeNonNegVarint(value) {
  if (value === void 0 || value <= 0n || value > MAX_SAFE_BIGINT) return 0;
  return Number(value);
}
function fieldVarint(fields, number) {
  for (let i = fields.length - 1; i >= 0; i -= 1) {
    const field = fields[i];
    if (field && field.number === number && field.wire === 0 && field.varint !== void 0) {
      return field.varint;
    }
  }
  return void 0;
}
function fieldBytes(fields, number) {
  for (const field of fields) {
    if (field.number === number && field.wire === 2 && field.bytes !== void 0) {
      return field.bytes;
    }
  }
  return void 0;
}
function fieldBytesAll(fields, number) {
  const out = [];
  for (const field of fields) {
    if (field.number === number && field.wire === 2 && field.bytes !== void 0) {
      out.push(field.bytes);
    }
  }
  return out;
}
function fieldText(fields, number) {
  for (let i = fields.length - 1; i >= 0; i -= 1) {
    const field = fields[i];
    if (field && field.number === number && field.wire === 2 && field.bytes !== void 0) {
      const text = Buffer.from(field.bytes.buffer, field.bytes.byteOffset, field.bytes.byteLength).toString("utf8").trim();
      if (text.length > 0 && !text.includes("\uFFFD")) return text;
    }
  }
  return null;
}
function parseTimestampMessage(blob) {
  const fields = decodeProtoFields(blob);
  if (!fields) return null;
  const seconds = safeNonNegVarint(fieldVarint(fields, 1));
  if (seconds < MIN_EPOCH_SEC || seconds > MAX_EPOCH_SEC) return null;
  const nanos = Math.min(999999999, safeNonNegVarint(fieldVarint(fields, 2)));
  return seconds * 1e3 + Math.floor(nanos / 1e6);
}
function parseStepIndices(fields) {
  const indices = [];
  for (const field of fields) {
    if (field.number !== 2) continue;
    if (field.wire === 0 && field.varint !== void 0 && field.varint <= MAX_SAFE_BIGINT) {
      indices.push(Number(field.varint));
    } else if (field.wire === 2 && field.bytes) {
      let pos = 0;
      while (pos < field.bytes.length) {
        const pair = readVarint(field.bytes, pos);
        if (!pair) break;
        const [val, next] = pair;
        pos = next;
        if (val <= MAX_SAFE_BIGINT) indices.push(Number(val));
      }
    }
  }
  return indices;
}
var GEMINI_FLASH_EFFORT_FAMILIES = /* @__PURE__ */ new Set([
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash"
]);
var GEMINI_FLASH_EFFORTS = /* @__PURE__ */ new Set(["high", "medium", "low"]);
function geminiFlashEffortVariant(lowerDisplay) {
  const openIdx = lowerDisplay.indexOf(" (");
  if (openIdx === -1 || !lowerDisplay.endsWith(")")) return null;
  const base = lowerDisplay.slice(0, openIdx).trim();
  const effort = lowerDisplay.slice(openIdx + 2, -1).trim();
  if (base.includes("-") || !GEMINI_FLASH_EFFORTS.has(effort)) return null;
  const family = base.replace(/\s+/g, "-");
  if (!GEMINI_FLASH_EFFORT_FAMILIES.has(family)) return null;
  return `${family}-${effort}`;
}
var STATIC_MODEL_ALIASES = {
  "gemini 3.8 flash": "gemini-3.8-flash",
  "gemini 3.8 flash thinking": "gemini-3.8-flash",
  "gemini 3.7 flash": "gemini-3.7-flash",
  "gemini 3.7 flash thinking": "gemini-3.7-flash",
  "gemini 3.7 pro": "gemini-3.7-pro",
  "gemini 3.7 pro thinking": "gemini-3.7-pro",
  "gemini 3.6 flash": "gemini-3.6-flash",
  "gemini 3 flash": "gemini-3.6-flash",
  "gemini 3.6 pro": "gemini-3.6-pro",
  "gemini 3.5 flash": "gemini-3.5-flash",
  "gemini 3.1 pro": "gemini-3.1-pro",
  "gemini 3 pro": "gemini-3-pro",
  "gemini 3 pro thinking": "gemini-3-pro",
  "gemini 2.5 flash": "gemini-2.5-flash",
  "gemini 2.5 pro": "gemini-2.5-pro",
  "gemini 2.0 flash": "gemini-2.0-flash",
  "gemini 2 flash": "gemini-2.0-flash",
  "gemini 2.0 pro": "gemini-2.0-pro",
  "gemini 1.5 flash": "gemini-1.5-flash",
  "gemini 1.5 pro": "gemini-1.5-pro",
  model_placeholder_m318: "gemini-3.8-flash-high",
  model_placeholder_m319: "gemini-3.8-flash-medium",
  model_placeholder_m320: "gemini-3.8-flash-low",
  model_placeholder_m298: "gemini-3.7-flash-high",
  model_placeholder_m299: "gemini-3.7-flash-medium",
  model_placeholder_m300: "gemini-3.7-flash-low",
  model_placeholder_m71: "gemini-3.6-flash-high",
  model_placeholder_m72: "gemini-3.6-flash-medium",
  model_placeholder_m73: "gemini-3.6-flash-low",
  model_placeholder_m417: "gemini-4-argon",
  model_placeholder_m418: "gemini-4-argon",
  model_placeholder_m419: "gemini-4-argon",
  model_placeholder_m402: "claude-opus-5-5",
  model_placeholder_m50: "gemini-3.1-flash-lite",
  model_placeholder_m26: "claude-opus-4-6",
  model_placeholder_m35: "claude-sonnet-4-6",
  model_placeholder_m36: "gemini-3.1-pro",
  model_placeholder_m37: "gemini-3.1-pro",
  model_placeholder_m16: "gemini-3.1-pro",
  model_placeholder_m18: "gemini-3-flash-preview",
  model_placeholder_m84: "gemini-3-flash-preview",
  model_placeholder_m47: "gemini-3-flash-preview",
  model_placeholder_m132: "gemini-3.5-flash-high",
  model_placeholder_m133: "gemini-3.5-flash-high",
  model_placeholder_m187: "gemini-3.5-flash-extra-low",
  model_placeholder_m20: "gemini-3.5-flash-medium",
  model_openai_gpt_oss_120b_medium: "gpt-oss-120b-medium",
  "gemini-pro-default": "gemini-3.1-pro",
  "gemini-pro-agent": "gemini-3.1-pro",
  "gemini-3-flash-agent": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-a": "gemini-3.5-flash-high",
  "gemini-3-flash-agent-b": "gemini-3.5-flash-high",
  "gemini-3-flash-a": "gemini-3.5-flash-high",
  "gemini-3-flash-b": "gemini-3.5-flash-high",
  "gemini-3-flash-c": "gemini-3-flash-preview",
  "gemini-3-flash": "gemini-3-flash-preview",
  "gemini-3.5-flash-low": "gemini-3.5-flash-medium",
  "gemini-3.1-pro-high": "gemini-3.1-pro",
  "gemini-3.1-pro-low": "gemini-3.1-pro",
  "gemini-3-pro-high": "gemini-3-pro",
  "gemini-3-pro-low": "gemini-3-pro",
  "claude sonnet 4.6": "claude-sonnet-4-6",
  "claude opus 4.6": "claude-opus-4-6",
  "claude haiku 4.5": "claude-haiku-4-5",
  "claude sonnet 5.5": "claude-sonnet-5-5",
  "claude opus 5.5": "claude-opus-5-5",
  "claude 3.7 sonnet": "claude-3-7-sonnet",
  "claude 3.7 sonnet thinking": "claude-3-7-sonnet",
  "claude 3.5 sonnet": "claude-3-5-sonnet",
  "claude 3.5 haiku": "claude-3-5-haiku",
  "claude 3 opus": "claude-3-opus"
};
function normalizeAntigravityModel(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const lower = trimmed.toLowerCase();
  const effortVariant = geminiFlashEffortVariant(lower);
  if (effortVariant) return effortVariant;
  const parenIdx = lower.indexOf("(");
  const base = (parenIdx === -1 ? lower : lower.slice(0, parenIdx)).trim();
  const alias = STATIC_MODEL_ALIASES[base];
  if (alias) return alias;
  const hyphenated = base.replace(/\s+/g, "-");
  if (hyphenated.startsWith("gemini-") || hyphenated.startsWith("claude-") || hyphenated.startsWith("gpt-")) {
    return hyphenated.replace(/\./g, (dot, offset, str) => {
      return str.startsWith("claude-") && /\d/.test(str[offset - 1] ?? "") && /\d/.test(str[offset + 1] ?? "") ? "-" : dot;
    });
  }
  return trimmed;
}
function modelNameFromEnum(modelId) {
  switch (modelId) {
    case 246:
      return "gemini-2.5-pro";
    case 312:
      return "gemini-2.5-flash";
    case 313:
    case 329:
      return "gemini-2.5-flash-thinking";
    case 330:
      return "gemini-2.5-flash-lite";
    case 281:
    case 282:
      return "claude-sonnet-4";
    case 290:
    case 291:
      return "claude-opus-4";
    case 333:
    case 334:
      return "claude-4.5-sonnet";
    case 340:
    case 341:
      return "claude-4.5-haiku";
    case 342:
      return "model_openai_gpt_oss_120b_medium";
    default:
      if (modelId >= 1e3) return `${UNRESOLVED_PLACEHOLDER_PREFIX}${modelId - 1e3}`;
      return `${UNRESOLVED_ID_PREFIX}${modelId}`;
  }
}
function modelFromEnumId(modelId) {
  if (!modelId || modelId <= 0) return null;
  return normalizeAntigravityModel(modelNameFromEnum(modelId));
}
function modelResolutionRank(model) {
  if (!model || model === DEFAULT_MODEL) return 0;
  const lower = model.toLowerCase();
  if (lower.startsWith(UNRESOLVED_PLACEHOLDER_PREFIX) || lower.startsWith(UNRESOLVED_ID_PREFIX)) {
    return 1;
  }
  return 2;
}
function resolveProviderName(providerId, model) {
  if (providerId === API_PROVIDER_GOOGLE_VERTEX) return "vertex";
  if (providerId === API_PROVIDER_GOOGLE_GEMINI || providerId === API_PROVIDER_GOOGLE_EVERGREEN) {
    return "google";
  }
  const lower = model.toLowerCase();
  if (lower.includes("claude")) return "anthropic";
  if (lower.includes("gpt")) return "openai";
  if (lower.includes("gemini")) return "google";
  return "google";
}
function hasTokenUsage(u) {
  return u.inputTokens > 0 || u.totalOutputTokens > 0 || u.cacheCreationTokens > 0 || u.cacheReadTokens > 0 || u.reasoningTokens > 0 || u.visibleOutputTokens > 0;
}
function usageIdentityKeys(u) {
  const keys = [];
  if (u.responseId) keys.push(`response:${u.responseId}`);
  if (u.providerAssignedMessageId) keys.push(`provider:${u.providerAssignedMessageId}`);
  if (u.messageId) keys.push(`message:${u.messageId}`);
  return keys;
}
function preferredMessageId(u) {
  if (u.responseId) return { id: u.responseId, rank: 3 };
  if (u.providerAssignedMessageId) return { id: u.providerAssignedMessageId, rank: 2 };
  if (u.messageId) return { id: u.messageId, rank: 1 };
  return { id: "", rank: 0 };
}
function isMirrorUsage(candidate, primary) {
  if (candidate.modelId !== primary.modelId || candidate.inputTokens !== primary.inputTokens || candidate.totalOutputTokens !== primary.totalOutputTokens || candidate.cacheCreationTokens !== primary.cacheCreationTokens || candidate.cacheReadTokens !== primary.cacheReadTokens || candidate.reasoningTokens !== primary.reasoningTokens || candidate.visibleOutputTokens !== primary.visibleOutputTokens) {
    return false;
  }
  const primaryIds = usageIdentityKeys(primary);
  return usageIdentityKeys(candidate).every((id) => primaryIds.includes(id));
}
function dropPrimaryMirror(primary, retries) {
  if (!primary || retries.length === 0) return;
  const idx = retries.findIndex((retry) => isMirrorUsage(retry, primary));
  if (idx !== -1) retries.splice(idx, 1);
}
function parseModelUsage(blob) {
  const fields = decodeProtoFields(blob);
  if (!fields) return null;
  const modelId = safeNonNegVarint(fieldVarint(fields, 1));
  const providerId = safeNonNegVarint(fieldVarint(fields, 6));
  return {
    modelId: modelId > 0 ? modelId : null,
    inputTokens: safeNonNegVarint(fieldVarint(fields, 2)),
    totalOutputTokens: safeNonNegVarint(fieldVarint(fields, 3)),
    cacheCreationTokens: safeNonNegVarint(fieldVarint(fields, 4)),
    cacheReadTokens: safeNonNegVarint(fieldVarint(fields, 5)),
    reasoningTokens: safeNonNegVarint(fieldVarint(fields, 9)),
    visibleOutputTokens: safeNonNegVarint(fieldVarint(fields, 10)),
    providerId: providerId > 0 ? providerId : null,
    messageId: fieldText(fields, 7),
    responseId: fieldText(fields, 11),
    providerAssignedMessageId: fieldText(fields, 12)
  };
}
function parseRetryInfo(blob) {
  const fields = decodeProtoFields(blob);
  if (!fields) return null;
  const usageBytes = fieldBytes(fields, 2);
  return usageBytes ? parseModelUsage(usageBytes) : null;
}
function parseGeneratorMetadataBlob(blob) {
  const root = decodeProtoFields(blob);
  if (!root) return null;
  const chatModelBytes = fieldBytes(root, 1);
  if (!chatModelBytes) return null;
  const cm = decodeProtoFields(chatModelBytes);
  if (!cm) return null;
  const usageBytes = fieldBytes(cm, 4);
  const usage = usageBytes ? parseModelUsage(usageBytes) : null;
  const retryUsages = [];
  for (const retryBytes of fieldBytesAll(cm, 17)) {
    const parsed = parseRetryInfo(retryBytes);
    if (parsed) retryUsages.push(parsed);
  }
  dropPrimaryMirror(usage, retryUsages);
  let timestamp = null;
  const genInfoBytes = fieldBytes(cm, 9);
  if (genInfoBytes) {
    const genInfo = decodeProtoFields(genInfoBytes);
    const tsBytes = genInfo ? fieldBytes(genInfo, 4) : void 0;
    if (tsBytes) timestamp = parseTimestampMessage(tsBytes);
  }
  const model = fieldText(cm, 19) ?? fieldText(cm, 21);
  const modelIdRaw = safeNonNegVarint(fieldVarint(cm, 3));
  return {
    model,
    modelId: modelIdRaw > 0 ? modelIdRaw : null,
    usage,
    retryUsages,
    timestamp,
    stepIndices: parseStepIndices(root),
    executionId: fieldText(root, 4)
  };
}
function parseStepMetadataBlob(blob) {
  const fields = decodeProtoFields(blob);
  if (!fields) return null;
  const usageBytes = fieldBytes(fields, 9);
  const usage = usageBytes ? parseModelUsage(usageBytes) : null;
  const retryUsages = [];
  for (const retryBytes of fieldBytesAll(fields, 28)) {
    const parsed = parseRetryInfo(retryBytes);
    if (parsed) retryUsages.push(parsed);
  }
  dropPrimaryMirror(usage, retryUsages);
  let model = null;
  let modelId = null;
  let providerId = null;
  const modelInfoBytes = fieldBytes(fields, 24);
  if (modelInfoBytes) {
    const info = decodeProtoFields(modelInfoBytes);
    if (info) {
      model = fieldText(info, 12) ?? fieldText(info, 8);
      const mid = safeNonNegVarint(fieldVarint(info, 1));
      const pid = safeNonNegVarint(fieldVarint(info, 7));
      if (mid > 0) modelId = mid;
      if (pid > 0) providerId = pid;
    }
  }
  const tsBytes = fieldBytes(fields, 8) ?? fieldBytes(fields, 1);
  const timestamp = tsBytes ? parseTimestampMessage(tsBytes) : null;
  return { model, modelId, providerId, usage, retryUsages, timestamp };
}
function parseTrajectoryBlob(blob) {
  let timestamp = null;
  const fields = decodeProtoFields(blob);
  if (fields) {
    const tsBytes = fieldBytes(fields, 2);
    if (tsBytes) timestamp = parseTimestampMessage(tsBytes);
  }
  let cwd = "";
  const text = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength).toString("utf8");
  const match = FILE_URI_RE.exec(text);
  if (match && match[1]) {
    try {
      let decoded = decodeURIComponent(match[1]).replace(/\/+$/, "");
      if (!/^[a-zA-Z]:\//.test(decoded)) decoded = `/${decoded}`;
      cwd = decoded;
    } catch {
      cwd = `/${match[1].replace(/\/+$/, "")}`;
    }
  }
  return { timestamp, cwd };
}
function tableExists(db, tableName) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(tableName);
  return Boolean(row?.ok);
}
function toUint8Array(value) {
  if (value instanceof Uint8Array && value.byteLength > 0) return value;
  return null;
}
function extractModelSlugFromBytes(blob) {
  const text = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength).toString("latin1");
  MODEL_SLUG_RE.lastIndex = 0;
  let match;
  while ((match = MODEL_SLUG_RE.exec(text)) !== null) {
    const normalized = normalizeAntigravityModel(match[0]);
    if (normalized && modelResolutionRank(normalized) >= 2) return normalized;
  }
  return null;
}
function resolveCandidateModel(usageModelId, rowModelRaw, rowModelId, fallbackModel) {
  const idModel = modelFromEnumId(usageModelId);
  const rowModel = normalizeAntigravityModel(rowModelRaw) ?? modelFromEnumId(rowModelId);
  const sameId = rowModelId === usageModelId || usageModelId === null || rowModelId === null;
  if (idModel && modelResolutionRank(idModel) >= 2) return idModel;
  if (rowModel && sameId && modelResolutionRank(rowModel) >= 2) return rowModel;
  if (fallbackModel && modelResolutionRank(fallbackModel) >= 2) return fallbackModel;
  return idModel ?? rowModel ?? fallbackModel ?? DEFAULT_MODEL;
}
function canMergeCandidates(a, b) {
  if (a.strongIdentities.length > 0 && b.strongIdentities.length > 0) {
    return a.strongIdentities.some((id) => b.strongIdentities.includes(id));
  }
  return true;
}
function mergeCandidateInto(target, incoming) {
  target.inputTokens = Math.max(target.inputTokens, incoming.inputTokens);
  target.outputTokens = Math.max(target.outputTokens, incoming.outputTokens);
  target.cacheReadTokens = Math.max(target.cacheReadTokens, incoming.cacheReadTokens);
  target.cacheWriteTokens = Math.max(target.cacheWriteTokens, incoming.cacheWriteTokens);
  target.reasoningTokens = Math.min(
    target.outputTokens,
    Math.max(target.reasoningTokens, incoming.reasoningTokens)
  );
  if (modelResolutionRank(incoming.model) > modelResolutionRank(target.model)) {
    target.model = incoming.model;
  }
  if (target.providerId === null && incoming.providerId !== null) {
    target.providerId = incoming.providerId;
  }
  if (incoming.tsRank > target.tsRank || incoming.tsRank === target.tsRank && incoming.ts < target.ts) {
    target.ts = incoming.ts;
    target.tsRank = incoming.tsRank;
  }
  if (incoming.messageIdRank > target.messageIdRank) {
    target.messageId = incoming.messageId;
    target.messageIdRank = incoming.messageIdRank;
  }
  for (const id of incoming.identities) {
    if (!target.identities.includes(id)) target.identities.push(id);
  }
  for (const id of incoming.strongIdentities) {
    if (!target.strongIdentities.includes(id)) target.strongIdentities.push(id);
  }
}
function scanAntigravityDbFile(dbPath, sessionId, ctx) {
  const db = new DatabaseSync2(dbPath, { readOnly: true });
  try {
    try {
      db.exec("PRAGMA busy_timeout = 1000;");
      db.exec("PRAGMA query_only = ON;");
    } catch {
    }
    if (!tableExists(db, "gen_metadata")) {
      return { events: [], hasGenTable: false };
    }
    let trajectoryTs = null;
    let cwd = "";
    if (tableExists(db, "trajectory_metadata_blob")) {
      try {
        const rows = db.prepare("SELECT data FROM trajectory_metadata_blob ORDER BY rowid ASC").all();
        for (const row of rows) {
          const blob = toUint8Array(row.data);
          if (!blob) continue;
          const parsed = parseTrajectoryBlob(blob);
          if (trajectoryTs === null && parsed.timestamp !== null) trajectoryTs = parsed.timestamp;
          if (!cwd && parsed.cwd) cwd = parsed.cwd;
        }
      } catch {
      }
    }
    let agent = "main";
    if (tableExists(db, "parent_references")) {
      try {
        const parentRow = db.prepare("SELECT 1 AS sub FROM parent_references LIMIT 1").get();
        if (parentRow?.sub) agent = "subagent";
      } catch {
      }
    }
    const executorStepModels = /* @__PURE__ */ new Map();
    let executorFallbackModel = null;
    if (tableExists(db, "executor_metadata")) {
      try {
        const rows = db.prepare("SELECT idx, data FROM executor_metadata ORDER BY idx ASC").all();
        for (const row of rows) {
          const blob = toUint8Array(row.data);
          if (!blob) continue;
          const slug = extractModelSlugFromBytes(blob);
          if (!slug) continue;
          const idx = typeof row.idx === "number" ? row.idx : Number(row.idx);
          if (Number.isFinite(idx)) executorStepModels.set(idx, slug);
          executorFallbackModel = slug;
        }
      } catch {
      }
    }
    const stepRows = [];
    if (tableExists(db, "steps")) {
      try {
        const rows = db.prepare("SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC").all();
        for (const row of rows) {
          const blob = toUint8Array(row.metadata);
          const idx = typeof row.idx === "number" ? row.idx : Number(row.idx);
          if (!blob || !Number.isFinite(idx)) continue;
          const meta = parseStepMetadataBlob(blob);
          if (meta) stepRows.push({ idx, meta });
        }
      } catch {
      }
    }
    const genRows = [];
    const rawGenRows = db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx ASC").all();
    for (const row of rawGenRows) {
      const blob = toUint8Array(row.data);
      const idx = typeof row.idx === "number" ? row.idx : Number(row.idx);
      if (!blob || !Number.isFinite(idx)) continue;
      const meta = parseGeneratorMetadataBlob(blob);
      if (meta) genRows.push({ idx, meta });
    }
    const identityTimestamps = /* @__PURE__ */ new Map();
    const rememberTs = (keys, ts, rank) => {
      if (ts === null || ts <= 0) return;
      for (const key of keys) {
        const prev = identityTimestamps.get(key);
        if (!prev || rank > prev.rank || rank === prev.rank && ts < prev.ts) {
          identityTimestamps.set(key, { ts, rank });
        }
      }
    };
    for (const { idx, meta } of stepRows) {
      const keys = [`step:${sessionId}:${idx}`];
      if (meta.usage) keys.push(...usageIdentityKeys(meta.usage));
      for (const retry of meta.retryUsages) keys.push(...usageIdentityKeys(retry));
      rememberTs(keys, meta.timestamp, 3);
    }
    for (const { idx, meta } of genRows) {
      const stepKeys = meta.stepIndices.length > 0 ? meta.stepIndices.map((s) => `step:${sessionId}:${s}`) : [`gen:${sessionId}:${idx}`];
      const keys = [...stepKeys];
      if (meta.usage) keys.push(...usageIdentityKeys(meta.usage));
      for (const retry of meta.retryUsages) keys.push(...usageIdentityKeys(retry));
      rememberTs(keys, meta.timestamp, 3);
    }
    let latestGenModel = null;
    for (let i = genRows.length - 1; i >= 0; i -= 1) {
      const row = genRows[i];
      if (!row) continue;
      const m = normalizeAntigravityModel(row.meta.model) ?? modelFromEnumId(row.meta.modelId);
      if (m) {
        latestGenModel = m;
        break;
      }
    }
    const candidates = [];
    const pushUsage = (usage, opts) => {
      if (!hasTokenUsage(usage)) return;
      const ownKeys = usageIdentityKeys(usage);
      const identities = ownKeys.length > 0 ? [...ownKeys, ...opts.fallbackIdentities] : [...opts.fallbackIdentities];
      let resolvedTs = opts.directTs !== null && opts.directTs > 0 ? { ts: opts.directTs, rank: 3 } : null;
      if (!resolvedTs) {
        for (const key of identities) {
          const found = identityTimestamps.get(key);
          if (found) {
            resolvedTs = found;
            break;
          }
        }
      }
      if (!resolvedTs && trajectoryTs !== null && trajectoryTs > 0) {
        resolvedTs = { ts: trajectoryTs, rank: 1 };
      }
      if (!resolvedTs) return;
      rememberTs(identities, resolvedTs.ts, resolvedTs.rank);
      const outputTokens = Math.max(
        usage.totalOutputTokens,
        usage.visibleOutputTokens + usage.reasoningTokens
      );
      const reasoningTokens = usage.reasoningTokens > 0 ? Math.min(outputTokens, usage.reasoningTokens) : 0;
      const model = resolveCandidateModel(
        usage.modelId,
        opts.rowModel,
        opts.rowModelId,
        opts.fallbackModel
      );
      const msg = preferredMessageId(usage);
      candidates.push({
        identities,
        strongIdentities: ownKeys,
        fallbackKey: opts.fallbackKey,
        messageId: msg.id,
        messageIdRank: msg.rank,
        ts: resolvedTs.ts,
        tsRank: resolvedTs.rank,
        model,
        providerId: usage.providerId ?? opts.providerId,
        inputTokens: usage.inputTokens,
        outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheCreationTokens,
        reasoningTokens
      });
    };
    for (const { idx, meta } of stepRows) {
      const execModel = executorStepModels.get(idx) ?? latestGenModel ?? executorFallbackModel;
      const stepIdentity = `step:${sessionId}:${idx}`;
      if (meta.usage) {
        pushUsage(meta.usage, {
          rowModel: meta.model,
          rowModelId: meta.modelId,
          fallbackModel: execModel,
          providerId: meta.providerId,
          directTs: meta.timestamp,
          fallbackIdentities: [stepIdentity],
          fallbackKey: `step:${idx}`
        });
      }
      meta.retryUsages.forEach((retry, retryIdx) => {
        pushUsage(retry, {
          rowModel: meta.model,
          rowModelId: meta.modelId,
          fallbackModel: execModel,
          providerId: meta.providerId,
          directTs: meta.timestamp,
          fallbackIdentities: [`step-retry:${sessionId}:${idx}:${retryIdx}`],
          fallbackKey: `step:${idx}:retry:${retryIdx}`
        });
      });
    }
    let runningGenModel = executorFallbackModel;
    for (const { idx, meta } of genRows) {
      const explicitGenModel = normalizeAntigravityModel(meta.model) ?? modelFromEnumId(meta.modelId) ?? modelFromEnumId(meta.usage?.modelId ?? null);
      if (explicitGenModel) runningGenModel = explicitGenModel;
      const stepModel = meta.stepIndices.map((s) => executorStepModels.get(s)).find((m) => Boolean(m)) ?? runningGenModel;
      const genIdentities = meta.stepIndices.length > 0 ? meta.stepIndices.map((s) => `step:${sessionId}:${s}`) : [`gen:${sessionId}:${idx}`];
      const primaryFallbackKey = meta.stepIndices[0] !== void 0 ? `step:${meta.stepIndices[0]}` : `gen:${idx}`;
      if (meta.usage) {
        pushUsage(meta.usage, {
          rowModel: meta.model,
          rowModelId: meta.modelId,
          fallbackModel: stepModel,
          providerId: null,
          directTs: meta.timestamp,
          fallbackIdentities: genIdentities,
          fallbackKey: primaryFallbackKey
        });
      }
      meta.retryUsages.forEach((retry, retryIdx) => {
        pushUsage(retry, {
          rowModel: meta.model,
          rowModelId: meta.modelId,
          fallbackModel: stepModel,
          providerId: null,
          directTs: meta.timestamp,
          fallbackIdentities: [`gen-retry:${sessionId}:${idx}:${retryIdx}`],
          fallbackKey: `gen:${idx}:retry:${retryIdx}`
        });
      });
    }
    const slots = [];
    const keyToSlot = /* @__PURE__ */ new Map();
    for (const item of candidates) {
      const matched = /* @__PURE__ */ new Set();
      for (const id of item.identities) {
        const existing = keyToSlot.get(id);
        if (existing !== void 0) {
          const slot = slots[existing];
          if (slot && canMergeCandidates(slot, item)) {
            matched.add(existing);
          }
        }
      }
      if (matched.size === 0) {
        const slotIdx = slots.length;
        slots.push(item);
        for (const id of item.identities) keyToSlot.set(id, slotIdx);
        continue;
      }
      const ordered = [...matched].sort((a, b) => a - b);
      const targetIdx = ordered[0];
      const target = slots[targetIdx];
      for (let i = 1; i < ordered.length; i += 1) {
        const dupIdx = ordered[i];
        const dup = slots[dupIdx];
        if (dup && canMergeCandidates(target, dup)) {
          mergeCandidateInto(target, dup);
          slots[dupIdx] = null;
        }
      }
      mergeCandidateInto(target, item);
      for (const id of target.identities) keyToSlot.set(id, targetIdx);
    }
    const events = [];
    const seenIds = /* @__PURE__ */ new Set();
    for (const merged of slots) {
      if (!merged) continue;
      const id = merged.messageId ? `antigravity:${merged.messageId}` : `antigravity:${sessionId}:${merged.fallbackKey}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      events.push(
        buildUsageEvent(
          {
            id,
            source: "antigravity",
            sessionId,
            messageId: merged.messageId,
            ts: merged.ts,
            model: merged.model,
            provider: resolveProviderName(merged.providerId, merged.model),
            agent,
            cwd,
            counts: {
              inputTokens: merged.inputTokens,
              outputTokens: merged.outputTokens,
              cacheReadTokens: merged.cacheReadTokens,
              cacheWriteTokens: merged.cacheWriteTokens,
              reasoningTokens: merged.reasoningTokens
            }
          },
          ctx
        )
      );
    }
    events.sort((a, b) => a.ts - b.ts);
    return { events, hasGenTable: true };
  } finally {
    db.close();
  }
}
function loadTranscriptState(raw) {
  if (!raw) return { model: "", cwd: "" };
  try {
    const parsed = JSON.parse(raw);
    if (!isRecord2(parsed)) return { model: "", cwd: "" };
    return {
      model: stringValue(parsed.model),
      cwd: stringValue(parsed.cwd)
    };
  } catch {
    return { model: "", cwd: "" };
  }
}
function pickFirstInt(obj, keys) {
  for (const key of keys) {
    const val = nonNegativeInt(obj[key]);
    if (val > 0) return val;
  }
  return 0;
}
function pickFirstString(obj, keys) {
  for (const key of keys) {
    const val = stringValue(obj[key]).trim();
    if (val.length > 0) return val;
  }
  return "";
}
function extractUsageRecord(obj) {
  for (const key of ["usage", "usageMetadata", "tokenUsage", "modelUsage"]) {
    if (isRecord2(obj[key])) return obj[key];
  }
  if (isRecord2(obj.generatorMetadata) && isRecord2(obj.generatorMetadata.chatModel)) {
    const cm = obj.generatorMetadata.chatModel;
    if (isRecord2(cm.usage)) return cm.usage;
  }
  if (isRecord2(obj.metadata)) {
    const nested = extractUsageRecord(obj.metadata);
    if (nested) return nested;
  }
  if (obj.type === "PLANNER_RESPONSE" || obj.input_tokens !== void 0 || obj.inputTokens !== void 0 || obj.output_tokens !== void 0 || obj.outputTokens !== void 0 || obj.cache_read_tokens !== void 0 || obj.cacheReadTokens !== void 0) {
    return obj;
  }
  return null;
}
function parseAntigravityTranscriptLine(line, sessionId, offsetAfter, state, ctx) {
  const text = line.toString("utf8").trim();
  if (!text.startsWith("{")) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord2(parsed)) return null;
  const cwdCandidate = pickFirstString(parsed, ["cwd", "workspacePath", "workspace_path"]);
  if (cwdCandidate) state.cwd = cwdCandidate;
  if (!state.cwd && typeof parsed.content === "string") {
    const uriMatch = FILE_URI_RE.exec(parsed.content);
    if (uriMatch && uriMatch[1]) {
      try {
        state.cwd = `/${decodeURIComponent(uriMatch[1]).replace(/\/+$/, "")}`;
      } catch {
      }
    }
  }
  const gm = isRecord2(parsed.generatorMetadata) ? parsed.generatorMetadata : null;
  const cm = gm && isRecord2(gm.chatModel) ? gm.chatModel : null;
  const explicitModel = pickFirstString(parsed, ["responseModel", "response_model", "model", "modelDisplayName"]) || (cm ? pickFirstString(cm, ["responseModel", "modelDisplayName", "model"]) : "");
  const normalizedExplicit = normalizeAntigravityModel(explicitModel);
  if (normalizedExplicit) state.model = normalizedExplicit;
  const usage = extractUsageRecord(parsed);
  if (!usage) return null;
  const inputTokens = pickFirstInt(usage, [
    "input_tokens",
    "inputTokens",
    "promptTokenCount",
    "prompt_tokens"
  ]);
  const rawOutput = pickFirstInt(usage, [
    "output_tokens",
    "outputTokens",
    "candidatesTokenCount",
    "completion_tokens"
  ]);
  const cacheReadTokens = pickFirstInt(usage, [
    "cache_read_tokens",
    "cacheReadTokens",
    "cachedContentTokenCount",
    "cache_read_input_tokens"
  ]);
  const cacheWriteTokens = pickFirstInt(usage, [
    "cache_creation_tokens",
    "cacheCreationTokens",
    "cache_write_tokens",
    "cache_creation_input_tokens"
  ]);
  const reasoningTokens = pickFirstInt(usage, [
    "thinking_tokens",
    "thinkingTokens",
    "reasoning_tokens",
    "reasoningTokens",
    "thinkingOutputTokens",
    "thoughtsTokenCount"
  ]);
  const outputTokens = Math.max(rawOutput, reasoningTokens);
  const counts = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: Math.min(outputTokens, reasoningTokens)
  };
  if (sumTokens(counts) <= 0) return null;
  const ts = parseTimestamp(parsed.created_at) ?? parseTimestamp(parsed.createdAt) ?? parseTimestamp(parsed.timestamp) ?? parseTimestamp(parsed.time);
  if (ts === null) return null;
  const usageModel = normalizeAntigravityModel(pickFirstString(usage, ["responseModel", "model"]));
  const model = normalizedExplicit ?? usageModel ?? (state.model || DEFAULT_MODEL);
  const messageId = pickFirstString(parsed, [
    "responseId",
    "response_id",
    "executionId",
    "execution_id",
    "messageId",
    "message_id",
    "callId",
    "id"
  ]);
  const stepIdxRaw = parsed.step_index ?? parsed.stepIndex ?? parsed.idx;
  const stepIdx = typeof stepIdxRaw === "number" ? stepIdxRaw : Number(stepIdxRaw);
  const id = messageId ? `antigravity:${messageId}` : Number.isFinite(stepIdx) && stepIdx >= 0 ? `antigravity:${sessionId}:step:${Math.floor(stepIdx)}` : `antigravity:${sessionId}:offset:${offsetAfter}`;
  return buildUsageEvent(
    {
      id,
      source: "antigravity",
      sessionId,
      messageId,
      ts,
      model,
      provider: resolveProviderName(null, model),
      agent: parsed.source === "subagent" || parsed.isSubagent === true ? "subagent" : "main",
      cwd: state.cwd,
      counts
    },
    ctx
  );
}
async function scanAntigravityTranscriptFile(input, sessionId) {
  const { file, ctx } = input;
  const state = loadTranscriptState(input.priorParserState);
  const events = [];
  const seen = /* @__PURE__ */ new Set();
  const read = await readLinesFromOffset(file.path, {
    start: startOffsetFor(file, input.prior),
    maxBytes: input.maxBytes,
    sizeHint: file.size,
    onLine: (line, nextOffset) => {
      const event = parseAntigravityTranscriptLine(line, sessionId, nextOffset, state, ctx);
      if (!event || seen.has(event.id)) return;
      seen.add(event.id);
      events.push(event);
    }
  });
  return {
    events,
    offset: read.nextOffset,
    size: file.size,
    mtimeMs: file.mtimeMs,
    more: read.more,
    parserState: JSON.stringify(state)
  };
}
function canonicalKey(target) {
  try {
    return realpathSync(target);
  } catch {
    return path5.resolve(target);
  }
}
function hasAntigravityDataDirs(dir) {
  return existsSync2(path5.join(dir, "conversations")) || existsSync2(path5.join(dir, "brain"));
}
function discoverIsolatedAntigravityRoots(baseDir) {
  let entries;
  try {
    entries = readdirSync2(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const roots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const instanceDir = path5.join(baseDir, entry.name);
    try {
      if (!statSync2(instanceDir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (hasAntigravityDataDirs(instanceDir)) {
      roots.push(instanceDir);
      continue;
    }
    for (const surface of DEFAULT_GEMINI_SURFACES) {
      roots.push(path5.join(instanceDir, surface));
    }
  }
  return roots;
}
function resolveAntigravityRoots(configuredRoot, explicitOverride, orcaDirs) {
  const candidates = [];
  if (explicitOverride) {
    candidates.push(configuredRoot);
    if (existsSync2(configuredRoot) && !hasAntigravityDataDirs(configuredRoot)) {
      for (const surface of DEFAULT_GEMINI_SURFACES) {
        candidates.push(path5.join(configuredRoot, surface));
      }
      if (path5.basename(configuredRoot) === "antigravity") {
        candidates.push(...discoverIsolatedAntigravityRoots(configuredRoot));
      }
    }
  } else {
    const geminiDir = path5.dirname(configuredRoot);
    const homeDir = path5.dirname(geminiDir);
    for (const surface of DEFAULT_GEMINI_SURFACES) {
      candidates.push(path5.join(geminiDir, surface));
    }
    candidates.push(path5.join(homeDir, ".config", "antigravity"));
    candidates.push(
      ...discoverIsolatedAntigravityRoots(path5.join(homeDir, ".t3", "userdata", "providers", "antigravity"))
    );
    candidates.push(...orcaLogPaths("antigravity", orcaDirs ?? orcaDataDirs(homeDir, {})));
  }
  const existing = [];
  const seen = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    try {
      if (!statSync2(candidate).isDirectory()) continue;
    } catch {
      continue;
    }
    const key = canonicalKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    existing.push(candidate);
  }
  return existing;
}
function sessionIdFromTranscriptPath(filePath) {
  const logsDir = path5.dirname(filePath);
  const sysGenDir = path5.dirname(logsDir);
  if (path5.basename(logsDir) === "logs" && path5.basename(sysGenDir) === ".system_generated") {
    return path5.basename(path5.dirname(sysGenDir)) || "unknown";
  }
  return path5.basename(logsDir) || "unknown";
}
async function discoverAntigravityFiles(roots) {
  const dbFiles = [];
  const transcriptFiles = [];
  const seenFiles = /* @__PURE__ */ new Set();
  for (const root of roots) {
    const convDir = existsSync2(path5.join(root, "conversations")) ? path5.join(root, "conversations") : root;
    const convStack = [{ dir: convDir, depth: 0 }];
    while (convStack.length > 0) {
      const current = convStack.pop();
      if (!current) continue;
      let entries;
      try {
        entries = await fs3.readdir(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const fullPath = path5.join(current.dir, entry.name);
        if (entry.isDirectory()) {
          if (convDir !== root && current.depth < 3) {
            convStack.push({ dir: fullPath, depth: current.depth + 1 });
          }
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".db") || entry.name === "conversation_summaries.db") {
          continue;
        }
        const key = canonicalKey(fullPath);
        if (seenFiles.has(key)) continue;
        try {
          const dbStat = await fs3.stat(fullPath);
          let walSize = 0;
          let walMtime = 0;
          try {
            const walStat = await fs3.stat(`${fullPath}-wal`);
            if (walStat.isFile() && walStat.size > 0) {
              walSize = walStat.size;
              walMtime = Math.floor(walStat.mtimeMs);
            }
          } catch {
          }
          seenFiles.add(key);
          dbFiles.push({
            path: fullPath,
            rawDbSize: dbStat.size,
            size: dbStat.size + walSize,
            mtimeMs: Math.max(Math.floor(dbStat.mtimeMs), walMtime),
            sessionId: path5.basename(entry.name, ".db")
          });
        } catch {
        }
      }
    }
    const brainDir = path5.join(root, "brain");
    if (!existsSync2(brainDir)) continue;
    const brainStack = [{ dir: brainDir, depth: 0 }];
    while (brainStack.length > 0) {
      const current = brainStack.pop();
      if (!current) continue;
      let entries;
      try {
        entries = await fs3.readdir(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      const names = new Set(entries.map((e) => e.name));
      for (const entry of entries) {
        const fullPath = path5.join(current.dir, entry.name);
        if (entry.isDirectory()) {
          if (current.depth < MAX_WALK_DEPTH) {
            brainStack.push({ dir: fullPath, depth: current.depth + 1 });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        const isCompact = entry.name === "transcript.jsonl";
        const isFullFallback = entry.name === "transcript_full.jsonl" && !names.has("transcript.jsonl");
        if (!isCompact && !isFullFallback) continue;
        const key = canonicalKey(fullPath);
        if (seenFiles.has(key)) continue;
        try {
          const stat = await fs3.stat(fullPath);
          seenFiles.add(key);
          transcriptFiles.push({
            path: fullPath,
            size: stat.size,
            mtimeMs: Math.floor(stat.mtimeMs),
            sessionId: sessionIdFromTranscriptPath(fullPath)
          });
        } catch {
        }
      }
    }
  }
  dbFiles.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  transcriptFiles.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { dbFiles, transcriptFiles };
}

// apps/collector/src/sources/claude.ts
import path6 from "node:path";
var ASSISTANT_MARKER = Buffer.from('"type":"assistant"');
var ASSISTANT_MARKER_PRETTY = Buffer.from('"type": "assistant"');
var SYNTHETIC_MODEL = "<synthetic>";
function looksLikeAssistantLine(line) {
  return line.indexOf(ASSISTANT_MARKER) !== -1 || line.indexOf(ASSISTANT_MARKER_PRETTY) !== -1;
}
function parseClaudeLine(line, filePath, offsetAfter, ctx) {
  let parsed;
  try {
    parsed = JSON.parse(line.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord2(parsed) || parsed.type !== "assistant") return null;
  const message = isRecord2(parsed.message) ? parsed.message : null;
  const usage = message && isRecord2(message.usage) ? message.usage : null;
  if (!message || !usage) return null;
  const model = stringValue(message.model).trim();
  if (model.length === 0 || model === SYNTHETIC_MODEL) return null;
  const counts = {
    inputTokens: nonNegativeInt(usage.input_tokens),
    outputTokens: nonNegativeInt(usage.output_tokens),
    cacheReadTokens: nonNegativeInt(usage.cache_read_input_tokens),
    cacheWriteTokens: nonNegativeInt(usage.cache_creation_input_tokens)
  };
  if (sumTokens(counts) <= 0) return null;
  const details = isRecord2(usage.output_tokens_details) ? usage.output_tokens_details : null;
  const ts = parseTimestamp(parsed.timestamp);
  if (ts === null) return null;
  const fileName = path6.basename(filePath);
  const sessionId = stringValue(parsed.sessionId).trim() || path6.basename(filePath, path6.extname(filePath));
  const messageId = stringValue(message.id).trim();
  const id = messageId.length > 0 ? `claude:${messageId}` : `claude:${fileName}:${offsetAfter}`;
  return buildUsageEvent(
    {
      id,
      source: "claude",
      sessionId,
      messageId,
      ts,
      model,
      provider: "anthropic",
      agent: parsed.isSidechain === true ? "subagent" : "main",
      cwd: stringValue(parsed.cwd),
      counts: {
        ...counts,
        reasoningTokens: details ? nonNegativeInt(details.thinking_tokens) : 0
      }
    },
    ctx
  );
}
function mergeClaudeEvents(existing, incoming, ctx) {
  const inputTokens = Math.max(existing.inputTokens, incoming.inputTokens);
  const outputTokens = Math.max(existing.outputTokens, incoming.outputTokens);
  const cacheReadTokens = Math.max(existing.cacheReadTokens, incoming.cacheReadTokens);
  const cacheWriteTokens = Math.max(existing.cacheWriteTokens, incoming.cacheWriteTokens);
  const reasoningTokens = Math.min(outputTokens, Math.max(existing.reasoningTokens, incoming.reasoningTokens));
  if (inputTokens === existing.inputTokens && outputTokens === existing.outputTokens && cacheReadTokens === existing.cacheReadTokens && cacheWriteTokens === existing.cacheWriteTokens && reasoningTokens === existing.reasoningTokens) {
    return existing;
  }
  return buildUsageEvent(
    {
      id: existing.id,
      source: "claude",
      sessionId: existing.sessionId,
      messageId: existing.messageId || incoming.messageId,
      ts: existing.ts,
      model: incoming.model || existing.model,
      provider: existing.provider || incoming.provider,
      agent: existing.agent,
      cwd: existing.cwd || incoming.cwd,
      counts: {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens
      }
    },
    ctx
  );
}
async function scanClaudeFile(input) {
  const { file, ctx } = input;
  const events = [];
  const indexById = /* @__PURE__ */ new Map();
  const read = await readLinesFromOffset(file.path, {
    start: startOffsetFor(file, input.prior),
    maxBytes: input.maxBytes,
    sizeHint: file.size,
    onLine: (line, nextOffset) => {
      if (!looksLikeAssistantLine(line)) return;
      const event = parseClaudeLine(line, file.path, nextOffset, ctx);
      if (!event) return;
      const existingIdx = indexById.get(event.id);
      if (existingIdx !== void 0) {
        const prev = events[existingIdx];
        if (prev) events[existingIdx] = mergeClaudeEvents(prev, event, ctx);
        return;
      }
      indexById.set(event.id, events.length);
      events.push(event);
    }
  });
  return {
    events,
    offset: read.nextOffset,
    size: file.size,
    mtimeMs: file.mtimeMs,
    more: read.more
  };
}
var claudeSource = {
  id: "claude",
  mode: "append",
  watchDir: (root) => path6.join(root, "projects"),
  match: (fileName) => fileName.endsWith(".jsonl"),
  parseFile: scanClaudeFile
};

// apps/collector/src/sources/codex.ts
import { existsSync as existsSync4, promises as fs4, realpathSync as realpathSync2 } from "node:fs";
import path7 from "node:path";
import { DatabaseSync as DatabaseSync3 } from "node:sqlite";

// apps/collector/src/zstd.ts
import { spawn } from "node:child_process";
import { existsSync as existsSync3, readFileSync as readFileSync2 } from "node:fs";
import * as zlib from "node:zlib";
var ZstdUnavailableError = class extends Error {
  constructor() {
    super("zstd binary not found");
    this.name = "ZstdUnavailableError";
  }
};
var DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
var DEFAULT_TIMEOUT_MS = 12e4;
function zstdCandidates() {
  const candidates = [];
  const override = process.env.TOKEN_ISLAND_ZSTD;
  if (typeof override === "string" && override.trim().length > 0) candidates.push(override.trim());
  for (const candidate of ["/opt/homebrew/bin/zstd", "/usr/local/bin/zstd", "/usr/bin/zstd"]) {
    if (existsSync3(candidate)) candidates.push(candidate);
  }
  candidates.push("zstd");
  return candidates;
}
var resolvedBinary = null;
function runZstd(binary, filePath, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    const stderr = [];
    let total = 0;
    const child = spawn(binary, ["-dc", "--quiet", filePath], { stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`zstd timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
    function finish(error, data) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(data ?? Buffer.alloc(0));
    }
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        child.kill("SIGKILL");
        finish(new Error(`decompressed output exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16) stderr.push(chunk.toString("utf8"));
    });
    child.on("error", (error) => {
      if (error.code === "ENOENT") finish(new ZstdUnavailableError());
      else finish(error);
    });
    child.on("close", (code) => {
      const data = Buffer.concat(chunks);
      if (code === 0 || data.length > 0) {
        finish(null, data);
        return;
      }
      finish(new Error(`zstd exited with code ${code}: ${stderr.join("").trim().slice(0, 300)}`));
    });
  });
}
async function spawnZstd(filePath, maxBytes, timeoutMs) {
  const candidates = resolvedBinary ? [resolvedBinary] : zstdCandidates();
  let unavailable = null;
  for (const candidate of candidates) {
    try {
      const data = await runZstd(candidate, filePath, maxBytes, timeoutMs);
      resolvedBinary = candidate;
      return data;
    } catch (error) {
      if (error instanceof ZstdUnavailableError) {
        unavailable = error;
        continue;
      }
      throw error;
    }
  }
  throw unavailable ?? new ZstdUnavailableError();
}
function fallbackDecompress(filePath) {
  const decompress = zlib.zstdDecompressSync;
  if (typeof decompress !== "function") {
    throw new Error(
      "zstd binary not found and current Node.js lacks zlib.zstdDecompressSync (install zstd or upgrade to Node.js 22.15+)"
    );
  }
  return decompress(readFileSync2(filePath));
}
async function decompressZstdFile(filePath, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const data = await spawnZstd(filePath, maxBytes, timeoutMs);
    return { data, fallback: false };
  } catch (error) {
    if (error instanceof ZstdUnavailableError) {
      return { data: fallbackDecompress(filePath), fallback: true };
    }
    throw error;
  }
}

// apps/collector/src/sources/codex.ts
var SESSION_META_MARKER = Buffer.from('"session_meta"');
var TURN_CONTEXT_MARKER = Buffer.from('"turn_context"');
var TOKEN_COUNT_MARKER = Buffer.from('"token_count"');
var UUID_FILE_PATTERN = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;
var YEAR_DIR_RE = /^\d{4}$/;
var TWO_DIGIT_DIR_RE = /^\d{2}$/;
function emptyState() {
  return {
    version: 1,
    sessionId: "",
    cwd: "",
    model: "",
    provider: "",
    agent: "main",
    hasSessionMeta: false,
    lastTotal: null
  };
}
function readRawUsage(value) {
  return {
    input_tokens: nonNegativeInt(value.input_tokens),
    cached_input_tokens: nonNegativeInt(value.cached_input_tokens),
    cache_write_input_tokens: nonNegativeInt(value.cache_write_input_tokens),
    output_tokens: nonNegativeInt(value.output_tokens),
    reasoning_output_tokens: nonNegativeInt(value.reasoning_output_tokens),
    total_tokens: nonNegativeInt(value.total_tokens)
  };
}
function subtractUsage(total, previous) {
  return {
    input_tokens: Math.max(0, total.input_tokens - previous.input_tokens),
    cached_input_tokens: Math.max(0, total.cached_input_tokens - previous.cached_input_tokens),
    cache_write_input_tokens: Math.max(0, total.cache_write_input_tokens - previous.cache_write_input_tokens),
    output_tokens: Math.max(0, total.output_tokens - previous.output_tokens),
    reasoning_output_tokens: Math.max(0, total.reasoning_output_tokens - previous.reasoning_output_tokens),
    total_tokens: Math.max(0, total.total_tokens - previous.total_tokens)
  };
}
function isSameUsage(a, b) {
  return a.input_tokens === b.input_tokens && a.cached_input_tokens === b.cached_input_tokens && a.cache_write_input_tokens === b.cache_write_input_tokens && a.output_tokens === b.output_tokens && a.reasoning_output_tokens === b.reasoning_output_tokens && a.total_tokens === b.total_tokens;
}
function normalizeUsage(raw) {
  return {
    inputTokens: Math.max(0, raw.input_tokens - raw.cached_input_tokens),
    outputTokens: raw.output_tokens,
    cacheReadTokens: raw.cached_input_tokens,
    cacheWriteTokens: raw.cache_write_input_tokens,
    reasoningTokens: raw.reasoning_output_tokens
  };
}
function fileUuid(filePath) {
  const base = path7.basename(filePath);
  const match = UUID_FILE_PATTERN.exec(base);
  if (match && match[1]) return match[1];
  if (base.toLowerCase().endsWith(".jsonl.zst")) return base.slice(0, -".jsonl.zst".length);
  return path7.basename(filePath, ".jsonl");
}
function isCodexRolloutFile(fileName) {
  if (!fileName.startsWith("rollout-")) return false;
  return fileName.endsWith(".jsonl") || fileName.endsWith(".jsonl.zst");
}
function isCompressedCodexFile(filePath) {
  return filePath.toLowerCase().endsWith(".jsonl.zst");
}
function loadParserState(raw) {
  if (!raw) return emptyState();
  try {
    const parsed = JSON.parse(raw);
    if (!isRecord2(parsed)) return emptyState();
    const state = emptyState();
    state.sessionId = stringValue(parsed.sessionId);
    state.cwd = stringValue(parsed.cwd);
    state.model = stringValue(parsed.model);
    state.provider = stringValue(parsed.provider);
    state.agent = stringValue(parsed.agent) || "main";
    state.hasSessionMeta = parsed.hasSessionMeta === true;
    if (isRecord2(parsed.lastTotal)) state.lastTotal = readRawUsage(parsed.lastTotal);
    return state;
  } catch {
    return emptyState();
  }
}
function isSubagentSource(payload) {
  const source = payload.source;
  if (isRecord2(source)) {
    if (source.subagent !== void 0 && source.subagent !== null) {
      return source.subagent !== false;
    }
    return false;
  }
  if (typeof source === "string") return source === "subagent";
  return stringValue(payload.thread_source) === "subagent";
}
function applySessionMeta(state, payload, filePath) {
  if (state.hasSessionMeta) return;
  state.hasSessionMeta = true;
  const sessionId = stringValue(payload.session_id).trim();
  const ownId = stringValue(payload.id).trim();
  const subagent = isSubagentSource(payload);
  state.sessionId = subagent ? ownId || sessionId || fileUuid(filePath) : sessionId || ownId || fileUuid(filePath);
  const agentRole = stringValue(payload.agent_role).trim();
  state.agent = subagent ? agentRole || "subagent" : "main";
  const cwd = stringValue(payload.cwd);
  if (cwd) state.cwd = cwd;
  const provider = stringValue(payload.model_provider);
  if (provider) state.provider = provider;
  const model = stringValue(payload.model);
  if (model) state.model = model;
}
function applyTurnContext(state, payload) {
  const model = stringValue(payload.model).trim();
  if (model) state.model = model;
  const cwd = stringValue(payload.cwd);
  if (cwd) state.cwd = cwd;
  const agentRole = stringValue(payload.agent_role).trim();
  if (agentRole) state.agent = agentRole;
}
function recordQuotaSnapshot(quotas, snapshot) {
  if (!snapshot) return;
  const existing = quotas.get(snapshot.id);
  if (!existing || snapshot.updatedAt >= existing.updatedAt) {
    quotas.set(snapshot.id, snapshot);
  }
}
function handleLine(line, state, filePath, offsetAfter, fallbackTs, ctx, events, quotas) {
  const hasMeta = line.indexOf(SESSION_META_MARKER) !== -1;
  const hasTurn = !hasMeta && line.indexOf(TURN_CONTEXT_MARKER) !== -1;
  const hasTokenCount = !hasMeta && !hasTurn && line.indexOf(TOKEN_COUNT_MARKER) !== -1;
  if (!hasMeta && !hasTurn && !hasTokenCount) return;
  let parsed;
  try {
    parsed = JSON.parse(line.toString("utf8"));
  } catch {
    return;
  }
  if (!isRecord2(parsed)) return;
  const payload = isRecord2(parsed.payload) ? parsed.payload : null;
  if (!payload) return;
  const type = stringValue(parsed.type);
  if (hasMeta && type === "session_meta") {
    applySessionMeta(state, payload, filePath);
    return;
  }
  if (hasTurn && type === "turn_context") {
    applyTurnContext(state, payload);
    return;
  }
  if (!hasTokenCount || type !== "event_msg" || payload.type !== "token_count") return;
  const eventTs = parseTimestamp(parsed.timestamp);
  if (payload.rate_limits !== void 0) {
    recordQuotaSnapshot(quotas, parseCodexRateLimits(payload.rate_limits, eventTs ?? fallbackTs));
  }
  const info = isRecord2(payload.info) ? payload.info : null;
  if (!info) return;
  const lastUsage = isRecord2(info.last_token_usage) ? info.last_token_usage : null;
  const totalUsage = isRecord2(info.total_token_usage) ? info.total_token_usage : null;
  const totalRaw = totalUsage ? readRawUsage(totalUsage) : null;
  if (totalRaw && state.lastTotal && isSameUsage(totalRaw, state.lastTotal)) {
    return;
  }
  let raw = lastUsage ? readRawUsage(lastUsage) : null;
  if (!raw && totalRaw) {
    raw = state.lastTotal ? subtractUsage(totalRaw, state.lastTotal) : totalRaw;
  }
  if (totalRaw) state.lastTotal = totalRaw;
  if (!raw) return;
  const counts = normalizeUsage(raw);
  if (sumTokens(counts) <= 0) return;
  const ts = eventTs;
  if (ts === null) return;
  const ordinal = Number(parsed.ordinal);
  const ordinalKey = Number.isFinite(ordinal) ? String(Math.floor(ordinal)) : `offset${offsetAfter}`;
  const sessionId = state.sessionId || fileUuid(filePath);
  events.push(
    buildUsageEvent(
      {
        id: `codex:${sessionId}:${ordinalKey}`,
        source: "codex",
        sessionId,
        ts,
        model: state.model || "unknown",
        provider: state.provider,
        agent: state.agent,
        cwd: state.cwd,
        counts
      },
      ctx
    )
  );
}
function parseLinesFromBuffer(data, onLine) {
  let cursor = 0;
  while (cursor < data.length) {
    const newline = data.indexOf(10, cursor);
    if (newline === -1) {
      const tail = data.subarray(cursor);
      if (tail.length > 0) onLine(tail, data.length);
      break;
    }
    const line = data.subarray(cursor, newline);
    const nextOffset = newline + 1;
    onLine(line, nextOffset);
    cursor = nextOffset;
  }
}
async function scanCodexFile(input) {
  const { file, ctx } = input;
  if (isCompressedCodexFile(file.path)) {
    const state2 = emptyState();
    const events2 = [];
    const quotas2 = /* @__PURE__ */ new Map();
    const seen2 = /* @__PURE__ */ new Set();
    const decompressed = await decompressZstdFile(file.path);
    parseLinesFromBuffer(decompressed.data, (line, nextOffset) => {
      const before = events2.length;
      handleLine(line, state2, file.path, nextOffset, file.mtimeMs, ctx, events2, quotas2);
      if (events2.length === before) return;
      const event = events2[events2.length - 1];
      if (!event) return;
      if (seen2.has(event.id)) events2.pop();
      else seen2.add(event.id);
    });
    return {
      events: events2,
      offset: file.size,
      size: file.size,
      mtimeMs: file.mtimeMs,
      more: false,
      ...quotas2.size > 0 ? { quotas: [...quotas2.values()] } : {}
    };
  }
  const state = loadParserState(input.priorParserState);
  const events = [];
  const quotas = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new Set();
  const read = await readLinesFromOffset(file.path, {
    start: startOffsetFor(file, input.prior),
    maxBytes: input.maxBytes,
    sizeHint: file.size,
    onLine: (line, nextOffset) => {
      const before = events.length;
      handleLine(line, state, file.path, nextOffset, file.mtimeMs, ctx, events, quotas);
      if (events.length === before) return;
      const event = events[events.length - 1];
      if (!event) return;
      if (seen.has(event.id)) events.pop();
      else seen.add(event.id);
    }
  });
  return {
    events,
    offset: read.nextOffset,
    size: file.size,
    mtimeMs: file.mtimeMs,
    more: read.more,
    parserState: JSON.stringify(state),
    ...quotas.size > 0 ? { quotas: [...quotas.values()] } : {}
  };
}
function canonicalKey2(target) {
  try {
    return realpathSync2(target);
  } catch {
    return path7.resolve(target);
  }
}
async function locateLatestStateDb(codexRoot) {
  try {
    return latestCodexStateDb(codexRoot, await fs4.readdir(codexRoot, { withFileTypes: true }));
  } catch {
    return null;
  }
}
function resolveRolloutOnDisk(rawRolloutPath, codexRoot) {
  const candidates = [rawRolloutPath];
  if (rawRolloutPath.endsWith(".jsonl")) {
    candidates.push(`${rawRolloutPath}.zst`);
  }
  const base = path7.basename(rawRolloutPath);
  const archivedPath = path7.join(codexRoot, "archived_sessions", base);
  candidates.push(archivedPath);
  if (base.endsWith(".jsonl")) {
    candidates.push(`${archivedPath}.zst`);
  }
  for (const candidate of candidates) {
    if (existsSync4(candidate)) return candidate;
  }
  return null;
}
function queryStateDbRolloutPaths(stateDbPath, codexRoot, cutoffMs) {
  let db = null;
  try {
    db = new DatabaseSync3(stateDbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 500;");
      db.exec("PRAGMA query_only = ON;");
    } catch {
    }
    const hasThreads = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'threads' LIMIT 1").get();
    if (!hasThreads?.ok) return null;
    const cutoffSec = Math.floor(Math.max(0, cutoffMs) / 1e3);
    const rows = db.prepare(
      `SELECT rollout_path FROM threads
         WHERE tokens_used > 0
           AND rollout_path IS NOT NULL
           AND rollout_path != ''
           AND (
             (updated_at_ms IS NOT NULL AND updated_at_ms >= ?)
             OR (updated_at_ms IS NULL AND updated_at >= ?)
           )`
    ).all(Math.max(0, Math.floor(cutoffMs)), cutoffSec);
    const paths = [];
    for (const row of rows) {
      if (typeof row.rollout_path !== "string" || row.rollout_path.length === 0) continue;
      const resolved = resolveRolloutOnDisk(row.rollout_path, codexRoot);
      if (resolved) paths.push(resolved);
    }
    return paths;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
async function walkCodexDir(rootDir, minCalendarDate, addCandidate) {
  const stack = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries;
    try {
      entries = await fs4.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path7.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth >= 8) continue;
        if (minCalendarDate !== null) {
          if (current.depth === 0 && YEAR_DIR_RE.test(entry.name)) {
            if (`${entry.name}-12-31` < minCalendarDate) continue;
            stack.push({ dir: fullPath, depth: 1, year: entry.name });
            continue;
          }
          if (current.depth === 1 && current.year && TWO_DIGIT_DIR_RE.test(entry.name)) {
            if (`${current.year}-${entry.name}-31` < minCalendarDate) continue;
            stack.push({ dir: fullPath, depth: 2, year: current.year, month: entry.name });
            continue;
          }
          if (current.depth === 2 && current.year && current.month && TWO_DIGIT_DIR_RE.test(entry.name)) {
            if (`${current.year}-${current.month}-${entry.name}` < minCalendarDate) continue;
          }
        }
        stack.push({ dir: fullPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !isCodexRolloutFile(entry.name)) continue;
      await addCandidate(fullPath);
    }
  }
}
async function discoverCodexFiles(roots, cutoffMs) {
  const discovered = /* @__PURE__ */ new Map();
  const walked = /* @__PURE__ */ new Set();
  const addCandidate = async (filePath) => {
    const key = canonicalKey2(filePath);
    if (discovered.has(key)) return;
    try {
      const stat = await fs4.stat(filePath);
      if (!stat.isFile()) return;
      discovered.set(key, { path: filePath, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
    } catch {
    }
  };
  for (const codexRoot of typeof roots === "string" ? [roots] : roots) {
    const stateDbPath = await locateLatestStateDb(codexRoot);
    const indexedPaths = stateDbPath ? queryStateDbRolloutPaths(stateDbPath, codexRoot, cutoffMs) : null;
    if (indexedPaths !== null) {
      for (const filePath of indexedPaths) {
        await addCandidate(filePath);
      }
    }
    const minCalendarDate = indexedPaths !== null && cutoffMs > 0 ? new Date(Math.max(0, cutoffMs - 2 * 864e5)).toISOString().slice(0, 10) : null;
    for (const name of ["sessions", "archived_sessions"]) {
      const dir = path7.join(codexRoot, name);
      if (!existsSync4(dir)) continue;
      const key = canonicalKey2(dir);
      if (walked.has(key)) continue;
      walked.add(key);
      await walkCodexDir(dir, name === "sessions" ? minCalendarDate : null, addCandidate);
    }
  }
  const out = [...discovered.values()];
  out.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return out;
}
async function bootstrapCodexQuotas(codexRoot, maxFiles = 3) {
  const sessionsDir = path7.join(codexRoot, "sessions");
  if (!existsSync4(sessionsDir)) return [];
  const recentCutoff = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const candidates = [];
  await walkCodexDir(sessionsDir, recentCutoff, async (filePath) => {
    if (!filePath.endsWith(".jsonl")) return;
    try {
      const stat = await fs4.stat(filePath);
      if (stat.isFile()) candidates.push({ path: filePath, mtimeMs: Math.floor(stat.mtimeMs) });
    } catch {
    }
  });
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const quotas = /* @__PURE__ */ new Map();
  for (const candidate of candidates.slice(0, Math.max(1, maxFiles))) {
    let text;
    try {
      text = await fs4.readFile(candidate.path, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const rawLine = lines[i];
      if (!rawLine || !rawLine.includes('"rate_limits"')) continue;
      let parsed;
      try {
        parsed = JSON.parse(rawLine);
      } catch {
        continue;
      }
      if (!isRecord2(parsed) || parsed.type !== "event_msg") continue;
      const payload = isRecord2(parsed.payload) ? parsed.payload : null;
      if (!payload || payload.type !== "token_count" || payload.rate_limits === void 0) continue;
      const ts = parseTimestamp(parsed.timestamp) ?? candidate.mtimeMs;
      recordQuotaSnapshot(quotas, parseCodexRateLimits(payload.rate_limits, ts));
      break;
    }
  }
  return [...quotas.values()];
}
var codexSource = {
  id: "codex",
  mode: "append",
  watchDir: (root) => path7.join(root, "sessions"),
  match: isCodexRolloutFile,
  parseFile: scanCodexFile
};

// apps/collector/src/sources/dsh.ts
import path8 from "node:path";
var DSH_SESSION_FILE = "session.v4.jsonl.zstd";
function parseDshLines(text, fallbackSessionId, ctx) {
  const events = [];
  const seen = /* @__PURE__ */ new Set();
  const header = { sessionId: fallbackSessionId, cwd: "", agentPreset: "" };
  let model = "";
  let provider = "";
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord2(parsed)) continue;
    const type = stringValue(parsed.type);
    if (type === "session") {
      const id = stringValue(parsed.id).trim();
      if (id.length > 0) header.sessionId = id;
      const cwd = stringValue(parsed.cwd);
      if (cwd.length > 0) header.cwd = cwd;
      const preset = stringValue(parsed.agentPreset);
      if (preset.length > 0) header.agentPreset = preset;
      continue;
    }
    if (type === "model/selection") {
      const data2 = isRecord2(parsed.data) ? parsed.data : null;
      if (!data2) continue;
      const dataProvider = stringValue(data2.provider).trim();
      const dataModel = stringValue(data2.model).trim();
      if (dataProvider.length > 0) provider = dataProvider;
      if (dataModel.length > 0) model = dataModel;
      continue;
    }
    if (type === "request/header") {
      const data2 = isRecord2(parsed.data) ? parsed.data : null;
      const headerData = data2 && isRecord2(data2.header) ? data2.header : null;
      const config = headerData && isRecord2(headerData.config) ? headerData.config : null;
      if (!config) continue;
      if (provider.length === 0) provider = stringValue(config.provider).trim();
      if (model.length === 0) model = stringValue(config.model).trim();
      continue;
    }
    if (type !== "assistant/message") continue;
    const data = isRecord2(parsed.data) ? parsed.data : null;
    const usage = data && isRecord2(data.usage) ? data.usage : null;
    if (!usage) continue;
    const counts = {
      inputTokens: nonNegativeInt(usage.inputTokens),
      outputTokens: nonNegativeInt(usage.outputTokens),
      cacheReadTokens: nonNegativeInt(usage.cacheReadTokens),
      cacheWriteTokens: nonNegativeInt(usage.cacheWriteTokens),
      reasoningTokens: nonNegativeInt(usage.reasoningTokens)
    };
    if (sumTokens(counts) <= 0) continue;
    const seq = Number(parsed.seq);
    if (!Number.isFinite(seq)) continue;
    const ts = parseTimestamp(parsed.time);
    if (ts === null) continue;
    const event = buildUsageEvent(
      {
        id: `dsh:${header.sessionId}:${Math.floor(seq)}`,
        source: "dsh",
        sessionId: header.sessionId,
        ts,
        model: model || "unknown",
        provider,
        cwd: header.cwd,
        counts
      },
      ctx
    );
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    events.push(event);
  }
  return { events, header, model, provider };
}
async function scanDshFile(input) {
  const { file, ctx } = input;
  const fallbackSessionId = path8.basename(path8.dirname(file.path));
  const decompressed = await decompressZstdFile(file.path);
  const { events } = parseDshLines(decompressed.data.toString("utf8"), fallbackSessionId, ctx);
  return {
    events,
    offset: file.size,
    size: file.size,
    mtimeMs: file.mtimeMs,
    more: false,
    warning: decompressed.fallback ? "zstd binary not found; DSH log truncated to first frame (install zstd for full data)" : null
  };
}
var dshSource = {
  id: "dsh",
  mode: "whole",
  watchDir: (root) => path8.join(root, "sessions"),
  match: (fileName) => fileName === DSH_SESSION_FILE,
  parseFile: scanDshFile
};

// apps/collector/src/sources/opencode.ts
import { DatabaseSync as DatabaseSync4 } from "node:sqlite";
var OPENCODE_OVERLAP_MS = 10 * 60 * 1e3;
var MESSAGE_SELECT = "SELECT id, session_id, time_created, time_updated, data FROM message";
function queryMessages(db, since) {
  try {
    return db.prepare(
      `${MESSAGE_SELECT}
         WHERE time_updated >= ?
           AND json_extract(data, '$.role') = 'assistant'
           AND json_extract(data, '$.tokens') IS NOT NULL
         ORDER BY time_updated ASC`
    ).all(since);
  } catch {
    const rows = db.prepare(`${MESSAGE_SELECT} WHERE time_updated >= ? ORDER BY time_updated ASC`).all(since);
    return rows.filter((row) => {
      const data = parseData(row.data);
      return data.role === "assistant" && isRecord2(data.tokens);
    });
  }
}
function parseData(value) {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return isRecord2(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function nestedRecord(value) {
  return isRecord2(value) ? value : null;
}
function parseMessageRow(row, ctx) {
  const id = stringValue(row.id);
  const sessionId = stringValue(row.session_id);
  const timeUpdated = nonNegativeInt(row.time_updated);
  const data = parseData(row.data);
  const tokens = nestedRecord(data.tokens);
  if (id.length === 0 || !tokens) return { event: null, timeUpdated };
  const cache = nestedRecord(tokens.cache) ?? {};
  const reasoning = nonNegativeInt(tokens.reasoning);
  const counts = {
    inputTokens: nonNegativeInt(tokens.input),
    outputTokens: nonNegativeInt(tokens.output) + reasoning,
    cacheReadTokens: nonNegativeInt(cache.read),
    cacheWriteTokens: nonNegativeInt(cache.write),
    reasoningTokens: reasoning
  };
  if (sumTokens(counts) <= 0) return { event: null, timeUpdated };
  const time = nestedRecord(data.time);
  const ts = parseTimestamp(time?.created) ?? parseTimestamp(row.time_created) ?? (timeUpdated > 0 ? timeUpdated : null);
  if (ts === null) return { event: null, timeUpdated };
  const pathInfo = nestedRecord(data.path);
  const model = stringValue(data.modelID).trim() || "unknown";
  const event = buildUsageEvent(
    {
      id: `opencode:${id}`,
      source: "opencode",
      sessionId,
      messageId: id,
      ts,
      model,
      provider: stringValue(data.providerID),
      agent: stringValue(data.agent) || stringValue(data.mode) || "main",
      cwd: stringValue(pathInfo?.cwd),
      counts
    },
    ctx
  );
  const reportedCost = Number(data.cost);
  if (Number.isFinite(reportedCost) && reportedCost > 0) {
    event.costUsd = reportedCost;
  }
  return { event, timeUpdated };
}
var scanOpencodeDatabase = async (ctx, watermark) => {
  const since = Math.max(0, Math.floor(watermark) - OPENCODE_OVERLAP_MS);
  const db = new DatabaseSync4(ctx.dbPath, { readOnly: true });
  try {
    const rows = queryMessages(db, since);
    const events = [];
    const seen = /* @__PURE__ */ new Set();
    let nextWatermark = Math.max(0, Math.floor(watermark));
    for (const row of rows) {
      const { event, timeUpdated } = parseMessageRow(row, ctx);
      if (timeUpdated > nextWatermark) nextWatermark = timeUpdated;
      if (!event || seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
    }
    return { events, watermark: nextWatermark };
  } finally {
    db.close();
  }
};

// apps/collector/src/sources/index.ts
var JSONL_SOURCES = [claudeSource, codexSource, dshSource];
var JSONL_BY_ID = new Map(
  JSONL_SOURCES.map((spec) => [spec.id, spec])
);
function jsonlSource(id) {
  return JSONL_BY_ID.get(id);
}
var opencodeDatabaseParser = scanOpencodeDatabase;
function sourceTargets(paths) {
  return [
    { id: "claude", root: paths.claude, watchPath: path9.join(paths.claude, "projects") },
    { id: "codex", root: paths.codex, watchPath: path9.join(paths.codex, "sessions") },
    { id: "opencode", root: paths.opencode, watchPath: path9.join(paths.opencode, "opencode.db") },
    { id: "dsh", root: paths.dsh, watchPath: path9.join(paths.dsh, "sessions") },
    { id: "antigravity", root: paths.antigravity, watchPath: paths.antigravity }
  ];
}
function sourceLogPaths(config, source) {
  if (!config.sources[source]) return [];
  const root = config.paths[source];
  const override = config.raw.paths?.[source];
  const explicit = typeof override === "string" && override.trim().length > 0;
  if (source === "antigravity") {
    return resolveAntigravityRoots(root, explicit, config.orcaDataDirs);
  }
  const native = [jsonlSource(source)?.watchDir(root) ?? path9.join(root, "opencode.db")];
  if (source === "codex") native.push(path9.join(root, "archived_sessions"));
  return orcaLogPaths(source, explicit || source === "dsh" ? [] : config.orcaDataDirs, native);
}

// apps/collector/src/scanner.ts
var MAX_ERROR_LENGTH = 300;
var MAX_WALK_DEPTH2 = 8;
var IMPLEMENTED_SOURCES = ["claude", "codex", "opencode", "dsh", "antigravity"];
function truncateError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}\u2026` : message;
}
async function discoverFiles(dirs, match) {
  const files = [];
  const stack = dirs.map((dir) => ({ dir, depth: 0 }));
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries;
    try {
      entries = await fs5.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path10.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < MAX_WALK_DEPTH2) stack.push({ dir: fullPath, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !match(entry.name)) continue;
      try {
        const stat = await fs5.stat(fullPath);
        files.push({ path: fullPath, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
      } catch {
      }
    }
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return files;
}
async function runPool(items, limit, worker) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === void 0) continue;
      results[index] = await worker(item);
    }
  });
  await Promise.all(runners);
  return results;
}
var Scanner = class {
  constructor(store, aggregator, config, options = {}) {
    this.store = store;
    this.aggregator = aggregator;
    this.config = config;
    this.options = options;
    for (const source of SOURCE_IDS) {
      this.statuses.set(source, {
        source,
        // Seed from configuration so /api/health is meaningful before the first
        // scan pass reaches this source (the pass then refines it to "root
        // exists and is enabled").
        enabled: this.config.sources[source] === true,
        lastEventAt: null,
        events: 0,
        error: null
      });
    }
  }
  store;
  aggregator;
  config;
  options;
  statuses = /* @__PURE__ */ new Map();
  scannedPaths = /* @__PURE__ */ new Map();
  running = false;
  codexQuotaBootstrapped = false;
  /** Seeds per-source counters from SQLite so health is correct before the first scan. */
  init() {
    const stats = this.store.sourceEventStats();
    for (const [source, sourceStats] of stats) {
      const status = this.statuses.get(source);
      if (!status) continue;
      status.events = sourceStats.events;
      status.lastEventAt = sourceStats.lastEventAt;
    }
  }
  getStatuses() {
    return SOURCE_IDS.map((source) => ({ ...this.statuses.get(source) }));
  }
  scanPaths(source) {
    const paths = sourceLogPaths(this.config, source);
    const watched = source === "antigravity" ? paths.filter(
      (root) => existsSync5(path10.join(root, "conversations")) || existsSync5(path10.join(root, "brain")) || path10.basename(root) === "conversations"
    ) : paths;
    this.scannedPaths.set(source, watched);
    return paths;
  }
  /** Report the latest scan without re-enumerating Orca's per-chat directories on every HTTP request. */
  watchRoots() {
    return IMPLEMENTED_SOURCES.flatMap((source) => {
      if (!this.scannedPaths.has(source)) this.scanPaths(source);
      return this.scannedPaths.get(source) ?? [];
    });
  }
  stats() {
    let events = 0;
    let lastEventAt = null;
    for (const status of this.statuses.values()) {
      events += status.events;
      if (status.lastEventAt !== null && (lastEventAt === null || status.lastEventAt > lastEventAt)) {
        lastEventAt = status.lastEventAt;
      }
    }
    return { events, lastEventAt };
  }
  get isRunning() {
    return this.running;
  }
  /** Repeated scan passes until the bounded backlog is fully consumed (`--once`). */
  async drain(maxPasses = 50) {
    const passes = [];
    for (let pass = 0; pass < maxPasses; pass += 1) {
      const result = await this.scanAll();
      passes.push(result);
      if (!result.pending || result.bytesRead <= 0) break;
    }
    return passes;
  }
  async scanAll(only) {
    const startedAt = Date.now();
    if (this.running) {
      return {
        startedAt,
        durationMs: 0,
        newEvents: 0,
        pending: false,
        bytesRead: 0,
        sources: [],
        busy: true
      };
    }
    this.running = true;
    try {
      const ctx = {
        timezone: this.config.timezone,
        prices: this.config.prices,
        now: startedAt
      };
      const cutoff = startedAt - this.config.backfillDays * 864e5;
      const sources = [];
      for (const spec of JSONL_SOURCES) {
        if (only && spec.id !== only) continue;
        sources.push(await this.scanJsonlSource(spec, ctx, cutoff));
      }
      if ((!only || only === "opencode") && this.config.sources.opencode) {
        sources.push(await this.scanOpencode(ctx));
      } else if (!only || only === "opencode") {
        const status = this.statusFor("opencode");
        status.enabled = false;
        sources.push(this.emptyStats("opencode"));
      }
      if (!only || only === "antigravity") {
        sources.push(await this.scanAntigravity(ctx, cutoff));
      }
      if ((!only || only === "codex") && this.config.sources.codex && !this.codexQuotaBootstrapped) {
        this.codexQuotaBootstrapped = true;
        const hasCodexQuota = this.store.listQuotas().some((q) => q.source === "codex");
        if (!hasCodexQuota) {
          for (const dir of this.scannedPaths.get("codex") ?? []) {
            if (path10.basename(dir) !== "sessions") continue;
            const seeded = await bootstrapCodexQuotas(path10.dirname(dir));
            if (seeded.length > 0) this.store.upsertQuotas(seeded);
          }
        }
      }
      await scanQuotaDropDir(path10.join(this.config.home, "quotas"), this.store);
      const newEvents = sources.reduce((sum, source) => sum + source.newEvents, 0);
      const updatedEvents = sources.reduce((sum, source) => sum + (source.updatedEvents ?? 0), 0);
      const pending = sources.some((source) => source.filesPending > 0);
      const bytesRead = sources.reduce((sum, source) => sum + source.bytesRead, 0);
      return {
        startedAt,
        durationMs: Date.now() - startedAt,
        newEvents,
        updatedEvents,
        pending,
        bytesRead,
        sources,
        busy: false
      };
    } finally {
      this.running = false;
    }
  }
  statusFor(source) {
    const status = this.statuses.get(source);
    if (!status) throw new Error(`unknown source ${source}`);
    return status;
  }
  emptyStats(source) {
    const status = this.statusFor(source);
    return {
      source,
      enabled: status.enabled,
      newEvents: 0,
      filesScanned: 0,
      filesPending: 0,
      bytesRead: 0,
      error: status.error,
      durationMs: 0
    };
  }
  async scanAntigravity(ctx, cutoff) {
    const startedAt = Date.now();
    const status = this.statusFor("antigravity");
    if (!this.config.sources.antigravity) {
      status.enabled = false;
      status.error = null;
      return this.emptyStats("antigravity");
    }
    const candidateRoots = this.scanPaths("antigravity");
    const { dbFiles, transcriptFiles } = await discoverAntigravityFiles(candidateRoots);
    const hasActiveSurface = dbFiles.length > 0 || transcriptFiles.length > 0 || candidateRoots.some(
      (root) => existsSync5(path10.join(root, "conversations")) || existsSync5(path10.join(root, "brain"))
    );
    if (!hasActiveSurface) {
      status.enabled = false;
      status.error = null;
      return this.emptyStats("antigravity");
    }
    status.enabled = true;
    const concurrency = this.options.concurrency ?? 4;
    const fileBudgetBytes = this.options.fileBudgetBytes ?? 64 * 1024 * 1024;
    let newEvents = 0;
    let updatedEvents = 0;
    let filesScanned = 0;
    let filesPending = 0;
    let bytesRead = 0;
    let lastError = null;
    const recordEvents = (events) => {
      const inserted = this.store.insertEvents(events, ctx.prices);
      if (inserted.inserted.length > 0) {
        this.aggregator.addMany(inserted.inserted);
        newEvents += inserted.inserted.length;
        const latest = inserted.inserted.reduce((max, event) => Math.max(max, event.ts), 0);
        status.events += inserted.inserted.length;
        status.lastEventAt = status.lastEventAt === null ? latest : Math.max(status.lastEventAt, latest);
      }
      if (inserted.updated.length > 0) {
        for (const pair of inserted.updated) {
          this.aggregator.update(pair.previous, pair.next);
        }
        updatedEvents += inserted.updated.length;
      }
    };
    const dbSessionsWithEvents = /* @__PURE__ */ new Set();
    const dbJobs = dbFiles.filter((file) => {
      if (file.rawDbSize <= 0) return false;
      const prior = this.store.getFileState(file.path);
      if (prior) {
        if (prior.mtimeMs === file.mtimeMs && prior.size === file.size) {
          if (prior.offset > 0) dbSessionsWithEvents.add(file.sessionId);
          return false;
        }
        return true;
      }
      if (file.mtimeMs < cutoff) {
        dbSessionsWithEvents.add(file.sessionId);
        return false;
      }
      return true;
    });
    await runPool(dbJobs, concurrency, async (file) => {
      try {
        const result = scanAntigravityDbFile(file.path, file.sessionId, ctx);
        bytesRead += file.size;
        recordEvents(result.events);
        const hasEvents = result.events.length > 0;
        if (hasEvents) dbSessionsWithEvents.add(file.sessionId);
        this.store.setFileState(file.path, {
          offset: hasEvents ? file.size : 0,
          mtimeMs: file.mtimeMs,
          size: file.size
        });
        filesScanned += 1;
      } catch (caught) {
        lastError = truncateError(caught);
        filesScanned += 1;
      }
    });
    const transcriptJobs = [];
    for (const file of transcriptFiles) {
      if (dbSessionsWithEvents.has(file.sessionId)) continue;
      const prior = this.store.getFileState(file.path);
      if (prior) {
        const fullyConsumed = prior.offset >= file.size;
        if (fullyConsumed && prior.mtimeMs === file.mtimeMs && prior.size === file.size) continue;
      } else if (file.mtimeMs < cutoff) {
        continue;
      }
      transcriptJobs.push({ file, prior });
    }
    await runPool(transcriptJobs, concurrency, async (job) => {
      const truncated = job.prior !== null && job.file.size < job.prior.offset;
      const effectivePrior = truncated ? null : job.prior;
      const parserStateKey = `parser:antigravity:${job.file.path}`;
      const priorParserState = truncated ? null : this.store.getKv(parserStateKey);
      try {
        const result = await scanAntigravityTranscriptFile(
          {
            file: job.file,
            prior: effectivePrior,
            priorParserState,
            ctx,
            maxBytes: fileBudgetBytes
          },
          job.file.sessionId
        );
        const startOffset = effectivePrior?.offset ?? 0;
        bytesRead += Math.max(0, result.offset - startOffset);
        recordEvents(result.events);
        this.store.setFileState(job.file.path, {
          offset: result.offset,
          mtimeMs: result.mtimeMs,
          size: result.size
        });
        if (result.parserState !== void 0 && result.parserState !== null) {
          this.store.setKv(parserStateKey, result.parserState);
        }
        if (result.quotas && result.quotas.length > 0) {
          this.store.upsertQuotas(result.quotas);
        }
        if (result.more) filesPending += 1;
        filesScanned += 1;
      } catch (caught) {
        lastError = truncateError(caught);
        filesScanned += 1;
      }
    });
    status.error = lastError;
    return {
      source: "antigravity",
      enabled: true,
      newEvents,
      updatedEvents,
      filesScanned,
      filesPending,
      bytesRead,
      error: lastError,
      durationMs: Date.now() - startedAt
    };
  }
  async scanOpencode(ctx) {
    const startedAt = Date.now();
    const status = this.statusFor("opencode");
    const databases = this.scanPaths("opencode");
    if (databases.length === 0) {
      status.enabled = false;
      status.error = null;
      return this.emptyStats("opencode");
    }
    status.enabled = true;
    const primary = path10.join(this.config.paths.opencode, "opencode.db");
    let newEvents = 0;
    let updatedEvents = 0;
    let error = null;
    for (const dbPath of databases) {
      const key = dbPath === primary ? "opencode.watermark" : `opencode.watermark:${dbPath}`;
      const watermark = Number.parseInt(this.store.getKv(key) ?? "0", 10);
      try {
        const result = await opencodeDatabaseParser({ ...ctx, dbPath }, Number.isFinite(watermark) ? watermark : 0);
        const inserted = this.store.insertEvents(result.events, ctx.prices);
        if (inserted.inserted.length > 0) {
          this.aggregator.addMany(inserted.inserted);
          newEvents += inserted.inserted.length;
          const latest = inserted.inserted.reduce((max, event) => Math.max(max, event.ts), 0);
          status.events += inserted.inserted.length;
          status.lastEventAt = status.lastEventAt === null ? latest : Math.max(status.lastEventAt, latest);
        }
        for (const pair of inserted.updated) {
          this.aggregator.update(pair.previous, pair.next);
        }
        updatedEvents += inserted.updated.length;
        this.store.setKv(key, String(result.watermark));
      } catch (caught) {
        error = truncateError(caught);
      }
    }
    status.error = error;
    return {
      source: "opencode",
      enabled: true,
      newEvents,
      updatedEvents,
      filesScanned: databases.length,
      filesPending: 0,
      bytesRead: 0,
      error,
      durationMs: Date.now() - startedAt
    };
  }
  async scanJsonlSource(spec, ctx, cutoff) {
    const startedAt = Date.now();
    const status = this.statusFor(spec.id);
    const paths = this.scanPaths(spec.id);
    if (paths.length === 0) {
      status.enabled = false;
      status.error = null;
      return this.emptyStats(spec.id);
    }
    status.enabled = true;
    let files;
    if (spec.id === "codex") {
      const homes = new Set(paths.map((dir) => path10.dirname(dir)));
      files = await discoverCodexFiles([...homes], cutoff);
    } else {
      files = await discoverFiles(paths, spec.match);
    }
    const jobs = [];
    for (const file of files) {
      const prior = this.store.getFileState(file.path);
      if (prior) {
        const wholeFile = spec.mode !== "append" || spec.id === "codex" && isCompressedCodexFile(file.path);
        const fullyConsumed = wholeFile ? true : prior.offset >= file.size;
        if (fullyConsumed && prior.mtimeMs === file.mtimeMs && prior.size === file.size) continue;
      } else if (file.mtimeMs < cutoff) {
        continue;
      }
      jobs.push({ file, prior });
    }
    const concurrency = this.options.concurrency ?? 4;
    const fileBudgetBytes = this.options.fileBudgetBytes ?? 64 * 1024 * 1024;
    let newEvents = 0;
    let updatedEvents = 0;
    let filesScanned = 0;
    let filesPending = 0;
    let bytesRead = 0;
    let lastError = null;
    await runPool(jobs, concurrency, async (job) => {
      const truncated = job.prior !== null && job.file.size < job.prior.offset;
      const effectivePrior = truncated ? null : job.prior;
      const parserStateKey = `parser:${spec.id}:${job.file.path}`;
      const priorParserState = truncated ? null : this.store.getKv(parserStateKey);
      try {
        const result = await spec.parseFile({
          file: job.file,
          prior: effectivePrior,
          priorParserState,
          ctx,
          maxBytes: fileBudgetBytes
        });
        const startOffset = effectivePrior?.offset ?? 0;
        const wholeFile = spec.mode !== "append" || spec.id === "codex" && isCompressedCodexFile(job.file.path);
        if (!wholeFile) bytesRead += Math.max(0, result.offset - startOffset);
        else bytesRead += job.file.size;
        const inserted = this.store.insertEvents(result.events, ctx.prices);
        if (inserted.inserted.length > 0) {
          this.aggregator.addMany(inserted.inserted);
          newEvents += inserted.inserted.length;
          const latest = inserted.inserted.reduce((max, event) => Math.max(max, event.ts), 0);
          status.events += inserted.inserted.length;
          status.lastEventAt = status.lastEventAt === null ? latest : Math.max(status.lastEventAt, latest);
        }
        if (inserted.updated.length > 0) {
          for (const pair of inserted.updated) {
            this.aggregator.update(pair.previous, pair.next);
          }
          updatedEvents += inserted.updated.length;
        }
        this.store.setFileState(job.file.path, {
          offset: result.offset,
          mtimeMs: result.mtimeMs,
          size: result.size
        });
        if (result.parserState !== void 0 && result.parserState !== null) {
          this.store.setKv(parserStateKey, result.parserState);
        }
        if (result.quotas && result.quotas.length > 0) {
          this.store.upsertQuotas(result.quotas);
        }
        if (result.more) filesPending += 1;
        if (result.warning) lastError = result.warning;
        filesScanned += 1;
      } catch (caught) {
        lastError = truncateError(caught);
        filesScanned += 1;
      }
    });
    status.error = lastError;
    return {
      source: spec.id,
      enabled: true,
      newEvents,
      updatedEvents,
      filesScanned,
      filesPending,
      bytesRead,
      error: lastError,
      durationMs: Date.now() - startedAt
    };
  }
};

// apps/collector/src/server.ts
import { createServer } from "node:http";

// apps/collector/src/dashboard.ts
function renderCollectorDashboardHtml(options) {
  const titleSuffix = options.demo ? " \xB7 Demo" : "";
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Token Island \xB7 Local Telemetry${titleSuffix}</title>
  <style>
    :root, [data-theme="dark"] {
      --bg: #090b0e;
      --surface: #10141c;
      --surface-alt: #171c27;
      --inset: #0b0e14;
      --border: #242c3b;
      --border-hi: #343f54;
      --ink: #f4f6f9;
      --ink-dim: #a0aab8;
      --ink-faint: #737e91;
      --teal: #10b981;
      --blue: #38bdf8;
      --amber: #f59e0b;
      --red: #f43f5e;
      --green: #34d399;
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    }
    [data-theme="light"] {
      --bg: #f4f6f9;
      --surface: #ffffff;
      --surface-alt: #f1f5f9;
      --inset: #e8edf4;
      --border: #dbe2ec;
      --border-hi: #cbd5e1;
      --ink: #0f172a;
      --ink-dim: #475569;
      --ink-faint: #64748b;
      --teal: #047857;
      --blue: #0369a1;
      --amber: #b45309;
      --red: #be123c;
      --green: #15803d;
      --shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", system-ui, sans-serif;
      font-size: 14px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    .mono {
      font-family: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace;
      font-variant-numeric: tabular-nums;
    }
    .wrap {
      max-width: 1120px;
      margin: 0 auto;
      padding: 24px 24px 48px;
    }
    header.topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 20px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand h1 {
      margin: 0;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--ink-dim);
    }
    .pill.live {
      color: var(--teal);
      border-color: color-mix(in srgb, var(--teal) 45%, var(--border));
      background: color-mix(in srgb, var(--teal) 12%, transparent);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .seg {
      display: inline-flex;
      background: var(--inset);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 2px;
      gap: 2px;
    }
    .seg button {
      border: 0;
      background: transparent;
      color: var(--ink-dim);
      font-size: 12px;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
    }
    .seg button.active {
      background: var(--surface);
      color: var(--ink);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
    }
    .btn {
      border: 1px solid var(--border-hi);
      background: var(--surface);
      color: var(--ink);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 11px;
      border-radius: 7px;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .btn:hover { background: var(--surface-alt); }
    .btn.accent {
      border-color: var(--teal);
      color: var(--teal);
      background: color-mix(in srgb, var(--teal) 10%, transparent);
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(235px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .card-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      color: var(--ink-dim);
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 8px;
    }
    .kpi-val {
      font-size: 28px;
      font-weight: 700;
      letter-spacing: -0.02em;
      line-height: 1.15;
    }
    .kpi-sub {
      margin-top: 6px;
      font-size: 12px;
      color: var(--ink-faint);
    }
    .split-track {
      display: flex;
      gap: 3px;
      height: 9px;
      border-radius: 5px;
      overflow: hidden;
      background: var(--inset);
      margin: 10px 0 8px;
    }
    .split-legend {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: var(--ink-dim);
    }
    .main-grid {
      display: grid;
      grid-template-columns: 1.25fr 1fr;
      gap: 16px;
      margin-bottom: 16px;
    }
    @media (max-width: 900px) {
      .main-grid { grid-template-columns: 1fr; }
    }
    .bars-wrap {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      height: 136px;
      padding-top: 12px;
      border-bottom: 1px solid var(--border);
    }
    .bar-col {
      flex: 1;
      height: 100%;
      display: flex;
      align-items: flex-end;
      background: color-mix(in srgb, var(--inset) 70%, transparent);
      border-radius: 4px 4px 0 0;
      cursor: pointer;
      position: relative;
      border: 1px solid transparent;
    }
    .bar-col:hover { border-color: var(--border-hi); }
    .bar-col.selected { border-color: var(--amber); }
    .bar-fill {
      width: 100%;
      border-radius: 3px 3px 0 0;
      background: var(--blue);
      min-height: 2px;
      transition: opacity 0.12s ease;
    }
    .bar-col.today .bar-fill { background: var(--teal); }
    .bar-col.selected .bar-fill { background: var(--amber); }
    .bar-col.dimmed .bar-fill { opacity: 0.32; }
    .chart-foot {
      display: flex;
      justify-content: space-between;
      margin-top: 8px;
      font-size: 11.5px;
      color: var(--ink-faint);
    }
    .heatmap {
      display: grid;
      grid-template-columns: repeat(15, 1fr);
      gap: 4px;
      margin-top: 12px;
    }
    .heat-cell {
      aspect-ratio: 1;
      border-radius: 3px;
      background: var(--inset);
      cursor: pointer;
      border: 1px solid transparent;
    }
    .heat-cell:hover { border-color: var(--ink-dim); }
    .heat-cell.selected { border-color: var(--amber); }
    .b-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 10px;
    }
    .b-item {
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
    }
    .b-item.open {
      background: var(--surface-alt);
      border-color: var(--border-hi);
    }
    .b-head {
      display: grid;
      grid-template-columns: 16px 10px minmax(0, 1fr) 96px 68px 46px;
      align-items: center;
      gap: 8px;
      padding: 7px 9px;
      cursor: pointer;
      border-radius: 8px;
    }
    .b-head:hover { background: var(--surface-alt); }
    .b-bar {
      height: 6px;
      background: var(--inset);
      border-radius: 999px;
      overflow: hidden;
    }
    .b-bar > div { height: 100%; border-radius: 999px; }
    .b-drawer {
      padding: 8px 12px 10px 28px;
      border-top: 1px solid var(--border);
      font-size: 12px;
    }
    .sub-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--ink-faint);
      margin: 8px 0 4px;
    }
    .sub-row {
      display: grid;
      grid-template-columns: 8px minmax(0, 1fr) 64px 44px;
      align-items: center;
      gap: 8px;
      padding: 2px 0;
      color: var(--ink-dim);
    }
    .sessions-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
    @media (max-width: 900px) {
      .sessions-grid { grid-template-columns: 1fr; }
    }
    .session-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 0;
      border-bottom: 1px solid var(--border);
      font-size: 12.5px;
    }
    .session-row:last-child { border-bottom: 0; }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 24px;
      padding: 8px 14px;
      border-radius: 8px;
      background: var(--surface-alt);
      border: 1px solid var(--border-hi);
      box-shadow: var(--shadow);
      font-size: 12.5px;
      font-weight: 600;
      display: none;
    }
    .reset-link {
      border: 0;
      background: color-mix(in srgb, var(--amber) 16%, transparent);
      color: var(--amber);
      border-radius: 5px;
      padding: 2px 7px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .quota-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 12px;
      margin-top: 10px;
    }
    .quota-card {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .quota-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
    }
    .quota-win {
      margin-top: 8px;
    }
    .quota-win-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      margin-bottom: 4px;
    }
    .quota-track {
      height: 7px;
      background: var(--inset);
      border-radius: 999px;
      overflow: hidden;
    }
    .quota-fill {
      height: 100%;
      border-radius: 999px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <h1>Token Island</h1>
        <span id="statusPill" class="pill"><span class="dot"></span><span id="statusText">LOADING</span></span>
        <span id="metaPort" class="mono" style="font-size:12px;color:var(--ink-faint)"></span>
      </div>
      <div class="controls">
        <div class="seg" id="rangeSeg">
          <button data-range="today" class="active">Today</button>
          <button data-range="7d">7D</button>
          <button data-range="30d">30D</button>
          <button data-range="90d">90D</button>
          <button data-range="all">All</button>
        </div>
        <button class="btn" id="rescanBtn">Rescan</button>
        <button class="btn" id="syncBtn">Sync Cloud</button>
        <a class="btn accent" id="cloudProfileLink" href="#" target="_blank" rel="noopener" style="display:none">Cloud Profile \u2197</a>
        <button class="btn" id="themeBtn" title="Toggle theme">Theme</button>
      </div>
    </header>

    <section class="kpi-grid">
      <div class="card">
        <div class="card-label">
          <span id="kpiTokensTitle">Today\u2019s Tokens</span>
          <button id="resetDayBtn" class="reset-link" style="display:none">Reset Focus \u21A9</button>
        </div>
        <div class="kpi-val mono" id="kpiTokens">\u2014</div>
        <div class="kpi-sub mono" id="kpiTokensFull">0 tokens</div>
      </div>

      <div class="card">
        <div class="card-label">
          <span>Input / Cache / Output</span>
          <span class="mono" id="kpiCacheHit">0% cache</span>
        </div>
        <div class="split-track" id="splitTrack"></div>
        <div class="split-legend mono">
          <span style="color:var(--teal)" id="splitIn">In 0</span>
          <span style="color:var(--blue)" id="splitCache">Cache 0</span>
          <span style="color:var(--amber)" id="splitOut">Out 0</span>
        </div>
      </div>

      <div class="card">
        <div class="card-label">
          <span>Estimated Spend</span>
          <span class="mono" id="kpiTurns">0 turns</span>
        </div>
        <div class="kpi-val mono" style="color:var(--amber)" id="kpiCost">$0</div>
        <div class="kpi-sub" id="kpiSessions">Local API pricing table</div>
      </div>

      <div class="card">
        <div class="card-label">
          <span>Coding Streak</span>
          <span class="mono" id="kpiLongest">Best 0d</span>
        </div>
        <div class="kpi-val mono" id="kpiStreak">0d</div>
        <div class="kpi-sub" id="kpiLastActive">Local SQLite telemetry</div>
      </div>
    </section>

    <section class="card" id="quotasSection" style="display:none;margin-bottom:16px">
      <div class="card-label" style="margin-bottom:2px">
        <span>Official Agent Quotas <span style="font-weight:400;color:var(--ink-faint)">(remaining \xB7 local-only)</span></span>
        <span class="mono" id="quotasUpdated" style="color:var(--ink-faint)"></span>
      </div>
      <div class="quota-grid" id="quotasGrid"></div>
    </section>

    <section class="main-grid">
      <div class="card">
        <div class="card-label">
          <span>30-Day Daily Activity <span style="font-weight:400;color:var(--ink-faint)">(click bar to focus day)</span></span>
          <span class="mono" id="chartHoverLabel" style="color:var(--teal)"></span>
        </div>
        <div class="bars-wrap" id="dailyBars"></div>
        <div class="chart-foot mono">
          <span id="chartStart"></span>
          <span id="chartPeak"></span>
          <span>Today</span>
        </div>

        <div class="card-label" style="margin-top:18px;margin-bottom:4px">
          <span>90-Day Consistency Matrix</span>
          <span class="mono" style="color:var(--ink-faint)">90d</span>
        </div>
        <div class="heatmap" id="heatmapGrid"></div>
      </div>

      <div class="card">
        <div class="card-label" style="margin-bottom:10px">
          <div class="seg" id="dimSeg">
            <button data-dim="models" class="active">Models</button>
            <button data-dim="sources">Agent Apps</button>
            <button data-dim="projects">Projects</button>
          </div>
          <span style="font-weight:400;color:var(--ink-faint);font-size:11.5px">Click row to expand</span>
        </div>
        <div class="b-list" id="breakdownList"></div>
      </div>
    </section>

    <section class="sessions-grid">
      <div class="card">
        <div class="card-label">
          <span>Recent Agent Sessions</span>
          <span class="mono" id="liveCount">0 active</span>
        </div>
        <div id="sessionsList"></div>
      </div>

      <div class="card">
        <div class="card-label">
          <span>Local Collector & Agent Sources</span>
          <span class="mono" id="collectorVer"></span>
        </div>
        <div id="sourcesList"></div>
      </div>
    </section>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const state = {
      range: 'today',
      dim: 'models',
      selectedDate: null,
      expandedKey: null,
      summary: null,
      theme: localStorage.getItem('ti-theme') || 'dark',
    };
    document.documentElement.setAttribute('data-theme', state.theme);

    const SERIES = ['#10b981', '#38bdf8', '#f59e0b', '#fb7185', '#34d399', '#22d3ee'];
    const SOURCE_COLOR = {
      claude: '#D97757',
      codex: '#10A37F',
      opencode: '#6C7BFF',
      dsh: '#4D6BFE',
      antigravity: '#22D3EE',
      gemini: '#4285F4',
    };
    function fmtQuotaPct(v) {
      const n = Math.max(0, Math.min(100, Number(v || 0)));
      return (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1)) + '%';
    }
    function fmtCountdown(ts, now) {
      if (!Number.isFinite(ts) || ts <= 0) return '';
      const diff = ts - now;
      if (diff <= 0) return 'now';
      const mins = Math.floor(diff / 60000);
      if (mins < 60) return 'in ' + Math.max(1, mins) + 'm';
      const hrs = Math.floor(mins / 60);
      if (hrs < 48) return 'in ' + hrs + 'h ' + (mins % 60) + 'm';
      const days = Math.floor(hrs / 24);
      return 'in ' + days + 'd ' + (hrs % 24) + 'h';
    }
    function fmtRelPast(ts, now) {
      if (!Number.isFinite(ts) || ts <= 0) return '';
      const diff = Math.max(0, now - ts);
      if (diff < 60000) return 'just now';
      if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
      if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
      return Math.floor(diff / 86400000) + 'd ago';
    }

    function fmtTokens(n) {
      if (!Number.isFinite(n)) return '\u2014';
      const v = Math.abs(Math.round(n));
      if (v < 1000) return String(v);
      if (v >= 1e9) return (v / 1e9).toFixed(v >= 1e10 ? 1 : 2).replace(/\\.?0+$/, '') + 'B';
      if (v >= 1e6) return (v / 1e6).toFixed(v >= 1e7 ? 1 : 2).replace(/\\.?0+$/, '') + 'M';
      return (v / 1e3).toFixed(v >= 1e4 ? 1 : 2).replace(/\\.?0+$/, '') + 'K';
    }
    function fmtCost(v) {
      if (!Number.isFinite(v) || v <= 0) return '~$0';
      if (v >= 100) return '~$' + Math.round(v);
      if (v >= 0.01) return '~$' + v.toFixed(2);
      return '<$0.01';
    }
    function fmtPct(r) {
      if (!Number.isFinite(r) || r <= 0) return '0%';
      const p = r * 100;
      if (p < 1) return '<1%';
      return (p < 10 ? p.toFixed(1) : Math.round(p)) + '%';
    }
    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(showToast._t);
      showToast._t = setTimeout(() => { el.style.display = 'none'; }, 2600);
    }

    async function loadSummary() {
      try {
        const res = await fetch('/api/summary?range=' + encodeURIComponent(state.range) + '&days=90', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        state.summary = await res.json();
        render();
      } catch (err) {
        document.getElementById('statusText').textContent = 'OFFLINE';
      }
    }

    function activeData(s) {
      if (state.selectedDate) {
        const pt = (s.daily || []).find((d) => d.date === state.selectedDate);
        if (pt) {
          return {
            title: 'Focused \xB7 ' + pt.date,
            totals: pt,
            models: pt.models || [],
            sources: pt.sources || [],
            projects: pt.projects || [],
            focused: true,
          };
        }
      }
      const rangeLabels = { today: 'Today\u2019s Tokens', '7d': '7-Day Tokens', '30d': '30-Day Tokens', '90d': '90-Day Tokens', all: 'All-Time Tokens' };
      return {
        title: rangeLabels[state.range] || 'Total Tokens',
        totals: state.range === 'today' ? s.today : s.totals,
        models: s.models || [],
        sources: s.sources || [],
        projects: s.projects || [],
        focused: false,
      };
    }

    function render() {
      const s = state.summary;
      if (!s) return;
      const now = s.generatedAt || Date.now();
      const isLive = (s.live || []).some((x) => x.active) || (s.lastEventAt && now - s.lastEventAt < 600000);
      const pill = document.getElementById('statusPill');
      pill.className = 'pill' + (isLive ? ' live' : '');
      document.getElementById('statusText').textContent = isLive ? 'LIVE' : 'IDLE';
      document.getElementById('metaPort').textContent = location.host + ' \xB7 tz ' + (s.timezone || 'local');

      const cloud = s.collector && s.collector.cloud;
      const cloudLink = document.getElementById('cloudProfileLink');
      if (cloud && cloud.endpoint && cloud.username) {
        cloudLink.href = cloud.endpoint.replace(/\\/+$/, '') + '/u/' + encodeURIComponent(cloud.username);
        cloudLink.style.display = 'inline-flex';
      } else {
        cloudLink.style.display = 'none';
      }

      const view = activeData(s);
      const t = view.totals;
      document.getElementById('kpiTokensTitle').textContent = view.title;
      document.getElementById('resetDayBtn').style.display = view.focused ? 'inline-block' : 'none';
      document.getElementById('kpiTokens').textContent = fmtTokens(t.totalTokens);
      document.getElementById('kpiTokensFull').textContent = Number(t.totalTokens || 0).toLocaleString('en-US') + ' tokens';

      const sumSplit = Math.max(1, (t.inputTokens || 0) + (t.cacheReadTokens || 0) + (t.outputTokens || 0));
      const cachePct = fmtPct((t.cacheReadTokens || 0) / sumSplit);
      document.getElementById('kpiCacheHit').textContent = cachePct + ' cache';
      document.getElementById('splitTrack').innerHTML =
        '<div style="background:var(--teal);width:' + ((t.inputTokens || 0) / sumSplit * 100).toFixed(1) + '%"></div>' +
        '<div style="background:var(--blue);width:' + ((t.cacheReadTokens || 0) / sumSplit * 100).toFixed(1) + '%"></div>' +
        '<div style="background:var(--amber);flex:1"></div>';
      document.getElementById('splitIn').textContent = 'In ' + fmtTokens(t.inputTokens || 0);
      document.getElementById('splitCache').textContent = 'Cache ' + fmtTokens(t.cacheReadTokens || 0);
      document.getElementById('splitOut').textContent = 'Out ' + fmtTokens(t.outputTokens || 0);

      document.getElementById('kpiCost').textContent = fmtCost(t.costUsd || 0);
      document.getElementById('kpiTurns').textContent = (t.messages || 0) + ' turns';
      document.getElementById('kpiSessions').textContent = (s.totals.sessions || 0) + ' total sessions in range';

      document.getElementById('kpiStreak').textContent = '\u{1F525} ' + (s.streak.current || 0) + 'd';
      document.getElementById('kpiLongest').textContent = 'Best ' + (s.streak.longest || 0) + 'd';
      document.getElementById('kpiLastActive').textContent = s.streak.lastActiveDate ? ('Last active ' + s.streak.lastActiveDate) : 'No active days yet';

      // 30-Day Bars
      const daily30 = (s.daily || []).slice(-30);
      const peak30 = Math.max(1, ...daily30.map((d) => d.totalTokens || 0));
      document.getElementById('chartStart').textContent = daily30[0] ? daily30[0].date : '';
      document.getElementById('chartPeak').textContent = 'Peak ' + fmtTokens(peak30);
      const barsHtml = daily30.map((d, idx) => {
        const isToday = idx === daily30.length - 1;
        const isSel = state.selectedDate === d.date;
        const dimmed = state.selectedDate && !isSel;
        const h = d.totalTokens > 0 ? Math.max(4, Math.round((d.totalTokens / peak30) * 100)) : 0;
        const cls = 'bar-col' + (isToday ? ' today' : '') + (isSel ? ' selected' : '') + (dimmed ? ' dimmed' : '');
        return '<div class="' + cls + '" data-date="' + esc(d.date) + '" title="' + esc(d.date + ': ' + fmtTokens(d.totalTokens) + ' (' + fmtCost(d.costUsd) + ')') + '">' +
          (h > 0 ? '<div class="bar-fill" style="height:' + h + '%"></div>' : '') +
          '</div>';
      }).join('');
      document.getElementById('dailyBars').innerHTML = barsHtml;

      // 90-Day Heatmap
      const daily90 = s.daily || [];
      const peak90 = Math.max(1, ...daily90.map((d) => d.totalTokens || 0));
      document.getElementById('heatmapGrid').innerHTML = daily90.map((d) => {
        const ratio = (d.totalTokens || 0) / peak90;
        const alpha = d.totalTokens > 0 ? (0.22 + ratio * 0.78).toFixed(2) : 0;
        const bg = d.totalTokens > 0 ? 'color-mix(in srgb, var(--teal) ' + Math.round(Number(alpha) * 100) + '%, var(--inset))' : 'var(--inset)';
        const isSel = state.selectedDate === d.date;
        return '<div class="heat-cell' + (isSel ? ' selected' : '') + '" data-date="' + esc(d.date) + '" style="background:' + bg + '" title="' + esc(d.date + ': ' + fmtTokens(d.totalTokens)) + '"></div>';
      }).join('');

      // Breakdowns + Inline Drill-Down
      const rows = view[state.dim] || [];
      const bEl = document.getElementById('breakdownList');
      if (rows.length === 0) {
        bEl.innerHTML = '<div style="color:var(--ink-faint);padding:12px 4px">No activity recorded for this selection.</div>';
      } else {
        bEl.innerHTML = rows.map((item, i) => {
          const open = state.expandedKey === item.key;
          const color = item.color || SERIES[i % SERIES.length];
          const sub1 = state.dim === 'models' ? ['Agent Apps', item.sources] : ['Models', item.models];
          const sub2 = state.dim === 'projects' ? ['Agent Apps', item.sources] : ['Projects', item.projects];
          let drawer = '';
          if (open) {
            const hasSplit = (item.inputTokens || 0) + (item.cacheReadTokens || 0) + (item.outputTokens || 0) > 0;
            drawer = '<div class="b-drawer">' +
              '<div class="mono" style="display:flex;justify-content:space-between;gap:8px;color:var(--ink-dim)">' +
              (hasSplit
                ? '<span>In ' + fmtTokens(item.inputTokens || 0) + ' \xB7 Cache ' + fmtTokens(item.cacheReadTokens || 0) + ' \xB7 Out ' + fmtTokens(item.outputTokens || 0) + '</span>'
                : '<span>' + Number(item.totalTokens || 0).toLocaleString('en-US') + ' tokens</span>') +
              '<span style="color:var(--amber)">' + fmtCost(item.costUsd || 0) + ' \xB7 ' + (item.messages || 0) + ' turns</span>' +
              '</div>' +
              renderSubGroup(sub1[0], sub1[1]) +
              renderSubGroup(sub2[0], sub2[1]) +
              '</div>';
          }
          return '<div class="b-item' + (open ? ' open' : '') + '">' +
            '<div class="b-head" data-bkey="' + esc(item.key) + '">' +
            '<span class="mono" style="color:var(--ink-faint)">' + (open ? '\u25BE' : '\u25B8') + '</span>' +
            '<span class="dot" style="background:' + esc(color) + '"></span>' +
            '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(item.label || item.key) + '</span>' +
            '<div class="b-bar"><div style="width:' + Math.max(4, Math.round((item.share || 0) * 100)) + '%;background:' + esc(color) + '"></div></div>' +
            '<span class="mono" style="text-align:right;font-weight:600">' + fmtTokens(item.totalTokens) + '</span>' +
            '<span class="mono" style="text-align:right;color:var(--ink-faint)">' + fmtPct(item.share || 0) + '</span>' +
            '</div>' + drawer + '</div>';
        }).join('');
      }

      // Live sessions
      const sessions = s.live || [];
      document.getElementById('liveCount').textContent = sessions.filter((x) => x.active).length + ' active';
      document.getElementById('sessionsList').innerHTML = sessions.length === 0
        ? '<div style="color:var(--ink-faint);padding:8px 0">No recent coding sessions in the last 6 hours.</div>'
        : sessions.map((ls) => (
          '<div class="session-row">' +
          '<div style="display:flex;align-items:center;gap:8px;min-width:0">' +
          '<span class="dot" style="color:' + (ls.active ? 'var(--teal)' : 'var(--ink-faint)') + '"></span>' +
          '<strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(ls.project) + '</strong>' +
          '<span class="pill mono">' + esc(ls.model) + '</span>' +
          '</div>' +
          '<span class="mono">' + fmtTokens(ls.totalTokens) + '</span>' +
          '</div>'
        )).join('');

      // Official local agent quotas
      const quotas = s.quotas || [];
      const quotasSection = document.getElementById('quotasSection');
      if (quotas.length === 0) {
        quotasSection.style.display = 'none';
      } else {
        quotasSection.style.display = 'block';
        const latestQuotaAt = Math.max(...quotas.map((q) => q.updatedAt || 0));
        document.getElementById('quotasUpdated').textContent = latestQuotaAt > 0 ? ('Updated ' + fmtRelPast(latestQuotaAt, now)) : '';
        document.getElementById('quotasGrid').innerHTML = quotas.map((q) => {
          const dotColor = SOURCE_COLOR[q.source] || 'var(--blue)';
          const planBadge = q.plan ? '<span class="pill mono">' + esc(String(q.plan).toUpperCase()) + '</span>' : '';
          const winsHtml = (q.windows || []).map((w) => {
            const used = Math.max(0, Math.min(100, Number(w.usedPercent || 0)));
            const rem = Math.max(0, Math.min(100, 100 - used));
            const barColor = rem <= 15 ? 'var(--red)' : rem <= 40 ? 'var(--amber)' : 'var(--teal)';
            const fillWidth = rem > 0 ? Math.max(2, Math.round(rem)) : 0;
            const resetStr = w.resetsAt ? ('resets ' + fmtCountdown(w.resetsAt, now)) : '';
            return '<div class="quota-win">' +
              '<div class="quota-win-row">' +
              '<span class="mono" style="font-weight:600">' + esc(w.label || w.id) + ' <span style="color:var(--ink-faint);font-weight:400">' + esc(resetStr) + '</span></span>' +
              '<span class="mono" style="font-weight:700;color:' + barColor + '">' + esc(fmtQuotaPct(rem) + ' left') + '</span>' +
              '</div>' +
              '<div class="quota-track"><div class="quota-fill" style="width:' + fillWidth + '%;background:' + barColor + '"></div></div>' +
              '</div>';
          }).join('');
          const creditsHtml = q.credits && (q.credits.unlimited || q.credits.balance !== null)
            ? '<div class="mono" style="margin-top:9px;font-size:11.5px;color:var(--ink-dim)">Credits: ' +
              (q.credits.unlimited ? 'Unlimited' : Number(q.credits.balance).toLocaleString('en-US', { maximumFractionDigits: 2 })) +
              '</div>'
            : '';
          return '<div class="quota-card">' +
            '<div class="quota-head">' +
            '<div style="display:flex;align-items:center;gap:8px">' +
            '<span class="dot" style="background:' + esc(dotColor) + '"></span>' +
            '<strong>' + esc(q.label || q.source) + '</strong>' +
            planBadge +
            '</div>' +
            '<span class="mono" style="font-size:11.5px;color:var(--ink-faint)">' + esc(fmtRelPast(q.updatedAt, now)) + '</span>' +
            '</div>' +
            winsHtml +
            creditsHtml +
            '</div>';
        }).join('');
      }

      // Collector sources
      const meta = s.collector || {};
      document.getElementById('collectorVer').textContent = 'v' + (meta.version || '');
      document.getElementById('sourcesList').innerHTML = (meta.sources || []).map((src) => (
        '<div class="session-row">' +
        '<span><strong>' + esc(src.source) + '</strong> ' + (src.enabled ? '' : '<span style="color:var(--ink-faint)">(disabled)</span>') + '</span>' +
        '<span class="mono" style="color:var(--ink-dim)">' + Number(src.events || 0).toLocaleString('en-US') + ' events</span>' +
        '</div>'
      )).join('') + '<div class="mono" style="margin-top:8px;font-size:11px;color:var(--ink-faint);word-break:break-all">DB: ' + esc(meta.dbPath || '') + '</div>';
    }

    function renderSubGroup(title, items) {
      if (!items || items.length === 0) return '';
      return '<div class="sub-title">' + esc(title) + '</div>' +
        items.slice(0, 5).map((c, idx) => (
          '<div class="sub-row mono">' +
          '<span class="dot" style="width:5px;height:5px;background:' + esc(c.color || SERIES[idx % SERIES.length]) + '"></span>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.label || c.key) + '</span>' +
          '<span style="text-align:right;color:var(--ink)">' + fmtTokens(c.totalTokens) + '</span>' +
          '<span style="text-align:right;color:var(--ink-faint)">' + fmtPct(c.share || 0) + '</span>' +
          '</div>'
        )).join('');
    }

    document.getElementById('rangeSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-range]');
      if (!btn) return;
      state.range = btn.dataset.range;
      state.selectedDate = null;
      state.expandedKey = null;
      for (const b of document.querySelectorAll('#rangeSeg button')) b.classList.toggle('active', b === btn);
      loadSummary();
    });

    document.getElementById('dimSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-dim]');
      if (!btn) return;
      state.dim = btn.dataset.dim;
      state.expandedKey = null;
      for (const b of document.querySelectorAll('#dimSeg button')) b.classList.toggle('active', b === btn);
      render();
    });

    function handleDateClick(e) {
      const el = e.target.closest('[data-date]');
      if (!el) return;
      const d = el.dataset.date;
      state.selectedDate = state.selectedDate === d ? null : d;
      state.expandedKey = null;
      render();
    }
    document.getElementById('dailyBars').addEventListener('click', handleDateClick);
    document.getElementById('heatmapGrid').addEventListener('click', handleDateClick);
    document.getElementById('resetDayBtn').addEventListener('click', () => {
      state.selectedDate = null;
      state.expandedKey = null;
      render();
    });

    document.getElementById('breakdownList').addEventListener('click', (e) => {
      const head = e.target.closest('[data-bkey]');
      if (!head) return;
      const k = head.dataset.bkey;
      state.expandedKey = state.expandedKey === k ? null : k;
      render();
    });

    document.getElementById('rescanBtn').addEventListener('click', async () => {
      await fetch('/api/rescan', { method: 'POST' });
      showToast('Triggered local log rescan');
      setTimeout(loadSummary, 500);
    });

    document.getElementById('syncBtn').addEventListener('click', async () => {
      showToast('Syncing daily rollups to cloud\u2026');
      const res = await fetch('/api/cloud/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) showToast('Cloud synced');
      else showToast((data.error && (data.error.message || data.error)) || 'Cloud sync not configured');
      loadSummary();
    });

    document.getElementById('themeBtn').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('ti-theme', state.theme);
      document.documentElement.setAttribute('data-theme', state.theme);
    });

    loadSummary();
    try {
      const es = new EventSource('/api/events/stream?range=today&days=90');
      es.addEventListener('summary', (ev) => {
        if (state.range === 'today') {
          state.summary = JSON.parse(ev.data);
          render();
        }
      });
    } catch {}
  </script>
</body>
</html>`;
}

// apps/collector/src/server.ts
var MAX_BODY_BYTES = 2 * 1024 * 1024;
var MAX_QUOTA_BODY_BYTES = 64 * 1024;
var DEFAULT_DAILY_DAYS2 = 14;
var IMPLEMENTED_SOURCES2 = ["claude", "codex", "opencode", "dsh", "antigravity"];
var HttpError = class extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "HttpError";
  }
  status;
  code;
};
function baseHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Cache-Control": "no-store"
  };
}
function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    ...baseHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload)
  });
  response.end(payload);
}
function sendHtml(response, status, html) {
  response.writeHead(status, {
    ...baseHeaders(),
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html)
  });
  response.end(html);
}
function sendError(response, status, code, message) {
  sendJson(response, status, { error: { code, message } });
}
function isRange(value) {
  return RANGES.includes(value);
}
function parseRange(url) {
  const raw = url.searchParams.get("range") ?? "today";
  if (!isRange(raw)) {
    throw new HttpError(400, "invalid_range", `range must be one of: ${RANGES.join(", ")}`);
  }
  return raw;
}
function parseDailyDays(url) {
  const raw = url.searchParams.get("days");
  if (raw === null || raw.trim().length === 0) return DEFAULT_DAILY_DAYS2;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new HttpError(400, "invalid_days", "days must be a number");
  }
  return Math.min(366, Math.max(1, Math.floor(parsed)));
}
function collectorMeta(ctx, now) {
  return {
    version: ctx.version,
    uptimeSec: Math.max(0, Math.floor((now - ctx.startedAt) / 1e3)),
    dbPath: ctx.dbPath,
    watchRoots: ctx.watchRoots(),
    sources: ctx.sources(),
    cloud: ctx.cloudStatus()
  };
}
function buildSummary(ctx, url, now) {
  const range = parseRange(url);
  const dailyDays = parseDailyDays(url);
  const quotas = ctx.quotas ? ctx.quotas() : [];
  return ctx.aggregator.finalize({
    range,
    dailyDays,
    now,
    liveWindowMs: ctx.liveWindowMs,
    collector: collectorMeta(ctx, now),
    ...quotas.length > 0 ? { quotas } : {}
  });
}
async function readJsonBody(request, maxBytes) {
  return await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    request.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        request.destroy();
        fail(new HttpError(413, "payload_too_large", `body must be at most ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (text.length === 0) {
        reject(new HttpError(400, "invalid_json", "request body must not be empty"));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HttpError(400, "invalid_json", "request body must be valid JSON"));
      }
    });
    request.on("error", (error) => {
      fail(new HttpError(400, "invalid_body", error.message));
    });
  });
}
function methodNotAllowed(response, allowed) {
  response.setHeader("Allow", allowed);
  sendError(response, 405, "method_not_allowed", `method not allowed (allowed: ${allowed})`);
}
async function handleRequest(ctx, request, response, port, cleanups) {
  const nowFn = ctx.now ?? Date.now;
  const method = (request.method ?? "GET").toUpperCase();
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  if (method === "OPTIONS") {
    response.writeHead(204, baseHeaders());
    response.end();
    return;
  }
  if (method === "POST") {
    const declared = Number(request.headers["content-length"] ?? 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      request.destroy();
      sendError(response, 413, "payload_too_large", `body must be at most ${MAX_BODY_BYTES} bytes`);
      return;
    }
  }
  const pathname = url.pathname;
  if (pathname === "/" || pathname === "/dashboard") {
    if (method !== "GET" && method !== "HEAD") return methodNotAllowed(response, "GET, HEAD");
    const html = renderCollectorDashboardHtml({ version: ctx.version, demo: ctx.demo });
    if (method === "HEAD") {
      response.writeHead(200, {
        ...baseHeaders(),
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html)
      });
      response.end();
      return;
    }
    sendHtml(response, 200, html);
    return;
  }
  if (pathname === "/favicon.ico") {
    response.writeHead(204, baseHeaders());
    response.end();
    return;
  }
  if (pathname === "/api/health") {
    if (method !== "GET") return methodNotAllowed(response, "GET");
    const now = nowFn();
    const stats = ctx.stats();
    const liveness = ctx.health ? ctx.health() : { ok: true, error: null };
    sendJson(response, liveness.ok ? 200 : 503, {
      ok: liveness.ok,
      ...liveness.error ? { error: liveness.error } : {},
      version: ctx.version,
      uptimeSec: Math.max(0, Math.floor((now - ctx.startedAt) / 1e3)),
      port,
      demo: ctx.demo,
      dbPath: ctx.dbPath,
      sources: ctx.sources(),
      events: stats.events,
      lastEventAt: stats.lastEventAt,
      startedAt: ctx.startedAt
    });
    return;
  }
  if (pathname === "/api/summary") {
    if (method !== "GET") return methodNotAllowed(response, "GET");
    const summary = buildSummary(ctx, url, nowFn());
    sendJson(response, 200, summary);
    return;
  }
  if (pathname === "/api/version") {
    if (method !== "GET") return methodNotAllowed(response, "GET");
    sendJson(response, 200, { version: ctx.version, demo: ctx.demo });
    return;
  }
  if (pathname === "/api/quotas") {
    if (method !== "GET") return methodNotAllowed(response, "GET");
    sendJson(response, 200, { quotas: ctx.quotas ? ctx.quotas() : [] });
    return;
  }
  if (pathname === "/api/quota") {
    if (method !== "POST") return methodNotAllowed(response, "POST");
    const body = await readJsonBody(request, MAX_QUOTA_BODY_BYTES);
    const quota = normalizeQuotaInput(body, nowFn());
    if (!quota) {
      throw new HttpError(400, "invalid_quota", "payload must contain valid official rate-limit or quota windows");
    }
    if (!ctx.recordQuota) {
      sendJson(response, 200, { ok: false, disabled: true, quota });
      return;
    }
    const stored = ctx.recordQuota(quota);
    sendJson(response, 200, { ok: true, updated: stored, quota });
    return;
  }
  if (pathname === "/api/cloud/sync") {
    if (method !== "POST") return methodNotAllowed(response, "POST");
    request.resume();
    if (!ctx.sync) {
      sendJson(response, 200, {
        ok: false,
        lastSyncAt: ctx.cloudStatus().lastSyncAt,
        disabled: true,
        error: "cloud sync is disabled in demo mode"
      });
      return;
    }
    const result = await ctx.sync();
    if (result.ok) {
      sendJson(response, 200, { ok: true, lastSyncAt: result.lastSyncAt });
      return;
    }
    if (result.disabled) {
      sendJson(response, 200, {
        ok: false,
        lastSyncAt: result.lastSyncAt,
        disabled: true,
        error: result.error
      });
      return;
    }
    sendJson(response, 502, {
      error: { code: "cloud_sync_failed", message: result.error ?? "cloud sync failed" }
    });
    return;
  }
  if (pathname === "/api/rescan") {
    if (method !== "POST") return methodNotAllowed(response, "POST");
    request.resume();
    const source = url.searchParams.get("source");
    if (source !== null && !IMPLEMENTED_SOURCES2.includes(source)) {
      throw new HttpError(
        400,
        "invalid_source",
        `source must be one of: ${IMPLEMENTED_SOURCES2.join(", ")}`
      );
    }
    ctx.scan(source ? source : void 0);
    sendJson(response, 202, { ok: true });
    return;
  }
  if (pathname === "/api/events/stream") {
    if (method !== "GET") return methodNotAllowed(response, "GET");
    const range = parseRange(url);
    const days = parseDailyDays(url);
    response.writeHead(200, {
      ...baseHeaders(),
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    const push = () => {
      try {
        const quotas = ctx.quotas ? ctx.quotas() : [];
        const summary = ctx.aggregator.finalize({
          range,
          dailyDays: days,
          now: nowFn(),
          liveWindowMs: ctx.liveWindowMs,
          collector: collectorMeta(ctx, nowFn()),
          ...quotas.length > 0 ? { quotas } : {}
        });
        response.write(`event: summary
data: ${JSON.stringify(summary)}

`);
      } catch {
      }
    };
    push();
    const timer = setInterval(push, 2e3);
    timer.unref?.();
    const cleanup = () => {
      clearInterval(timer);
      try {
        response.end();
      } catch {
      }
    };
    cleanups.add(cleanup);
    request.on("close", () => {
      cleanups.delete(cleanup);
      clearInterval(timer);
    });
    return;
  }
  sendError(response, 404, "not_found", `no route for ${method} ${pathname}`);
}
async function createCollectorServer(ctx, options) {
  const host = options.host ?? "127.0.0.1";
  const cleanups = /* @__PURE__ */ new Set();
  let boundPort = options.port;
  const server = createServer((request, response) => {
    void handleRequest(ctx, request, response, boundPort, cleanups).catch((error) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof HttpError) {
        sendError(response, error.status, error.code, error.message);
        return;
      }
      sendError(
        response,
        500,
        "internal_error",
        error instanceof Error ? error.message : "internal error"
      );
    });
  });
  server.on("clientError", (_error, socket) => {
    try {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    } catch {
    }
  });
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const address = server.address();
      if (address && typeof address === "object") boundPort = address.port;
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, host);
  });
  return {
    server,
    port: boundPort,
    close: async () => {
      for (const cleanup of [...cleanups]) cleanup();
      cleanups.clear();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
}

// apps/collector/src/sync.ts
import { randomBytes } from "node:crypto";
import { existsSync as existsSync6, mkdirSync as mkdirSync2, readFileSync as readFileSync4, writeFileSync } from "node:fs";
import os2 from "node:os";
import path11 from "node:path";

// apps/collector/src/version.ts
import { readFileSync as readFileSync3 } from "node:fs";
function readVersion() {
  if ("0.5.11".length > 0) {
    return "0.5.11";
  }
  try {
    const url = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync3(url, "utf8"));
    if (typeof parsed.version === "string" && parsed.version.length > 0) return parsed.version;
  } catch {
  }
  return "0.5.11";
}
var VERSION = readVersion();

// apps/collector/src/sync.ts
var MAX_ERROR_LENGTH2 = 300;
var DEBOUNCE_MS = 6e4;
var STARTUP_RETRY_MS = 5e3;
var MAX_BACKOFF_MS = 30 * 6e4;
var REQUEST_TIMEOUT_MS = 3e4;
var SYNCED_DAYS_KV_KEY = "cloud.syncedDays";
function sortedModelsTuple(models) {
  if (!models) return null;
  const entries = Object.entries(models).filter(([, tokens]) => Number.isFinite(tokens) && tokens > 0).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return entries.length > 0 ? entries : null;
}
function dayFingerprint(day) {
  const models = sortedModelsTuple(day.models);
  const projects = day.projects ? Object.entries(day.projects).filter(([, entry]) => entry && entry.totalTokens > 0).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([name, entry]) => [
    name,
    entry.totalTokens,
    Math.round(entry.costUsd * 1e6) / 1e6,
    entry.messages,
    sortedModelsTuple(entry.models)
  ]) : void 0;
  return JSON.stringify([
    day.inputTokens,
    day.outputTokens,
    day.cacheReadTokens,
    day.cacheWriteTokens,
    day.reasoningTokens,
    day.totalTokens,
    day.unpricedTokens,
    Math.round(day.costUsd * 1e6) / 1e6,
    day.messages,
    models,
    projects && projects.length > 0 ? projects : null
  ]);
}
function parseSyncedDaysCache(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed;
    if (typeof rec.target !== "string" || !rec.days || typeof rec.days !== "object" || Array.isArray(rec.days)) {
      return null;
    }
    const days = {};
    for (const [date, fp] of Object.entries(rec.days)) {
      if (typeof fp === "string") days[date] = fp;
    }
    return { target: rec.target, days };
  } catch {
    return null;
  }
}
function truncate(message) {
  return message.length > MAX_ERROR_LENGTH2 ? `${message.slice(0, MAX_ERROR_LENGTH2)}\u2026` : message;
}
function formatSyncError(caught) {
  if (!(caught instanceof Error)) return truncate(String(caught));
  const base = caught.message || caught.name || "sync failed";
  const cause = caught.cause;
  if (!cause) return truncate(base);
  if (cause instanceof Error) {
    const code = typeof cause.code === "string" ? cause.code ?? "" : "";
    const detail = cause.message || cause.name || "";
    if (code && detail && !detail.includes(code)) {
      return truncate(`${base} (${code}: ${detail})`);
    }
    if (detail && detail !== base) {
      return truncate(`${base} (${detail})`);
    }
    if (code) {
      return truncate(`${base} (${code})`);
    }
    return truncate(base);
  }
  const causeText = String(cause).trim();
  return causeText && causeText !== base ? truncate(`${base} (${causeText})`) : truncate(base);
}
var CloudSync = class {
  constructor(options) {
    this.options = options;
    this.cloud = options.cloud;
    const storedSyncAt = Number.parseInt(options.store.getKv("cloud.lastSyncAt") ?? "", 10);
    this.lastSyncAtValue = Number.isFinite(storedSyncAt) && storedSyncAt > 0 ? storedSyncAt : null;
    this.lastErrorValue = options.store.getKv("cloud.lastError") || null;
    this.dirty = this.lastErrorValue !== null || this.lastSyncAtValue === null;
  }
  options;
  cloud;
  lastSyncAtValue = null;
  lastErrorValue = null;
  dirty = false;
  syncing = false;
  intervalTimer = null;
  debounceTimer = null;
  intervalMs = 0;
  consecutiveFailures = 0;
  nextRetryAt = 0;
  /** Re-reads the cloud section from disk; keeps the previous config on read errors. */
  reload() {
    const { cloud, error } = readCloudSettings(this.options.configPath);
    if (error) return;
    this.cloud = cloud;
  }
  isEnabled() {
    return this.cloud.enabled && this.cloud.url.length > 0 && this.cloud.apiKey.length > 0;
  }
  status() {
    this.reload();
    const username = this.cloud.username || this.options.store.getKv("cloud.username") || null;
    return {
      enabled: this.isEnabled(),
      lastSyncAt: this.lastSyncAtValue,
      lastError: this.lastErrorValue,
      username,
      endpoint: this.cloud.url.length > 0 ? this.cloud.url : null
    };
  }
  /** Marks new events so the auto-sync interval / debounce actually pushes them. */
  onNewEvents() {
    this.dirty = true;
    this.reload();
    if (!this.isEnabled() || !this.cloud.autoSync) return;
    if (this.debounceTimer) return;
    const now = this.options.now ?? Date.now;
    const delayMs = Math.max(DEBOUNCE_MS, this.nextRetryAt - now());
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.performSync(false);
    }, delayMs);
    this.debounceTimer.unref?.();
  }
  start() {
    this.reload();
    this.armInterval();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    if (this.dirty && this.isEnabled() && this.cloud.autoSync) {
      const now = this.options.now ?? Date.now;
      const delayMs = Math.max(STARTUP_RETRY_MS, this.nextRetryAt - now());
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        void this.performSync(false);
      }, delayMs);
      this.debounceTimer.unref?.();
    }
  }
  stop() {
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.intervalTimer = null;
    this.debounceTimer = null;
  }
  armInterval() {
    const nextIntervalMs = Math.max(1, this.cloud.intervalMinutes) * 6e4;
    if (this.intervalTimer && this.intervalMs === nextIntervalMs) return;
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.intervalMs = nextIntervalMs;
    this.intervalTimer = setInterval(() => {
      void this.tick();
    }, nextIntervalMs);
    this.intervalTimer.unref?.();
  }
  async tick() {
    this.reload();
    if (!this.isEnabled() || !this.cloud.autoSync) return;
    if (this.intervalMs !== Math.max(1, this.cloud.intervalMinutes) * 6e4) this.armInterval();
    if (!this.dirty) return;
    const now = this.options.now ?? Date.now;
    if (now() < this.nextRetryAt) return;
    await this.performSync(false);
  }
  /** Manual or forced sync (also used by `POST /api/cloud/sync`). */
  async syncNow() {
    this.reload();
    if (!this.isEnabled()) {
      return {
        ok: false,
        lastSyncAt: this.lastSyncAtValue,
        error: "cloud sync disabled (cloud.enabled/url/apiKey missing in config.json)",
        disabled: true
      };
    }
    return this.performSync(true);
  }
  async performSync(manual) {
    if (this.syncing) {
      return { ok: false, lastSyncAt: this.lastSyncAtValue, error: "sync already in progress", disabled: false };
    }
    this.syncing = true;
    const now = this.options.now ?? Date.now;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    try {
      const allDays = this.options.getDays();
      if (allDays.length === 0) {
        this.dirty = false;
        return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
      }
      const device = this.resolveDeviceIdentity();
      const endpoint = `${this.cloud.url.replace(/\/+$/, "")}/api/v1/ingest`;
      const targetKey = `${endpoint}|${this.cloud.username}|${device.deviceId}`;
      const cached = parseSyncedDaysCache(this.options.store.getKv(SYNCED_DAYS_KV_KEY));
      const storedDays = cached && cached.target === targetKey ? cached.days : {};
      const fingerprints = /* @__PURE__ */ new Map();
      for (const day of allDays) {
        fingerprints.set(day.date, dayFingerprint(day));
      }
      const daysToSend = !manual && cached && cached.target === targetKey ? allDays.filter((day) => fingerprints.get(day.date) !== storedDays[day.date]) : allDays;
      if (!manual && daysToSend.length === 0) {
        this.dirty = false;
        return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
      }
      const body = {
        version: this.options.version ?? VERSION,
        client: "collector",
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        platform: device.platform,
        days: daysToSend,
        meta: {
          timezone: this.options.timezone(),
          rangeStart: daysToSend[0]?.date ?? "",
          ...manual ? { manual: true } : {}
        }
      };
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cloud.apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!response.ok) {
        let detail = "";
        try {
          detail = (await response.text()).slice(0, 160);
        } catch {
        }
        throw new Error(`cloud responded ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      let parsed = {};
      try {
        parsed = await response.json();
      } catch {
        parsed = {};
      }
      this.lastSyncAtValue = now();
      this.lastErrorValue = null;
      this.dirty = false;
      this.consecutiveFailures = 0;
      this.nextRetryAt = 0;
      this.options.store.setKv("cloud.lastSyncAt", String(this.lastSyncAtValue));
      this.options.store.setKv("cloud.lastError", "");
      const nextSyncedDays = {};
      for (const day of allDays) {
        const prevFp = storedDays[day.date];
        if (prevFp !== void 0) nextSyncedDays[day.date] = prevFp;
      }
      for (const day of daysToSend) {
        const fp = fingerprints.get(day.date);
        if (fp !== void 0) nextSyncedDays[day.date] = fp;
      }
      const username = typeof parsed.username === "string" && parsed.username.length > 0 ? parsed.username : this.cloud.username;
      const finalTargetKey = `${endpoint}|${username}|${device.deviceId}`;
      this.options.store.setKv(
        SYNCED_DAYS_KV_KEY,
        JSON.stringify({ target: finalTargetKey, days: nextSyncedDays })
      );
      if (username.length > 0) {
        this.cloud = { ...this.cloud, username };
        this.options.store.setKv("cloud.username", username);
      }
      return { ok: true, lastSyncAt: this.lastSyncAtValue, error: null, disabled: false };
    } catch (caught) {
      const message = formatSyncError(caught);
      this.lastErrorValue = message;
      this.dirty = true;
      this.consecutiveFailures += 1;
      const backoffMs = Math.min(MAX_BACKOFF_MS, DEBOUNCE_MS * 2 ** (this.consecutiveFailures - 1));
      this.nextRetryAt = now() + backoffMs;
      this.options.store.setKv("cloud.lastError", message);
      return { ok: false, lastSyncAt: this.lastSyncAtValue, error: message, disabled: false };
    } finally {
      this.syncing = false;
    }
  }
  resolveDeviceIdentity() {
    const platform = `${process.platform}-${process.arch}`;
    const defaultName = os2.hostname() || "Mac";
    const homeDir = path11.dirname(this.options.configPath);
    const deviceFile = path11.join(homeDir, "device.json");
    try {
      if (existsSync6(deviceFile)) {
        const parsed = JSON.parse(readFileSync4(deviceFile, "utf8"));
        if (typeof parsed.deviceId === "string" && parsed.deviceId.trim().length >= 3) {
          return {
            deviceId: parsed.deviceId.trim(),
            deviceName: typeof parsed.deviceName === "string" && parsed.deviceName.trim() ? parsed.deviceName.trim() : defaultName,
            platform
          };
        }
      }
    } catch {
    }
    const kvId = this.options.store.getKv("device.id");
    const deviceId = kvId && kvId.trim().length >= 3 ? kvId.trim() : `dev_${randomBytes(8).toString("hex")}`;
    this.options.store.setKv("device.id", deviceId);
    try {
      if (homeDir && homeDir !== ".") {
        mkdirSync2(homeDir, { recursive: true, mode: 448 });
        writeFileSync(
          deviceFile,
          `${JSON.stringify({ deviceId, deviceName: defaultName, platform }, null, 2)}
`,
          { mode: 384 }
        );
      }
    } catch {
    }
    return { deviceId, deviceName: defaultName, platform };
  }
};

// apps/collector/src/collector.ts
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function clock() {
  const now = /* @__PURE__ */ new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
}
function applyBackfillOverride(config, backfillDays) {
  if (backfillDays === void 0) return;
  if (!Number.isFinite(backfillDays) || backfillDays < 1) return;
  config.backfillDays = Math.min(3650, Math.floor(backfillDays));
}
function sourceStatusesFromEvents(events) {
  const counts = /* @__PURE__ */ new Map();
  for (const event of events) {
    const current = counts.get(event.source) ?? { events: 0, lastEventAt: null };
    current.events += 1;
    current.lastEventAt = current.lastEventAt === null ? event.ts : Math.max(current.lastEventAt, event.ts);
    counts.set(event.source, current);
  }
  return SOURCE_IDS.map((source) => {
    const found = counts.get(source);
    return {
      source,
      enabled: source === "claude" || source === "codex" || source === "opencode" || source === "dsh" || source === "antigravity",
      lastEventAt: found?.lastEventAt ?? null,
      events: found?.events ?? 0,
      error: null
    };
  });
}
function eventsFromStore(store, config) {
  const aggregator = new EventAggregator({ timezone: config.timezone, liveWindowMs: config.liveWindowMs });
  let count = 0;
  for (const event of store.iterateEvents()) {
    aggregator.add(event);
    count += 1;
  }
  return { aggregator, count };
}
function logScanPass(pass, totalEvents) {
  const changed = pass.sources.filter((source) => source.newEvents > 0);
  if (pass.newEvents > 0) {
    const parts = changed.map((source) => `${source.source} +${source.newEvents}`).join(", ");
    console.log(
      `[${clock()}] +${pass.newEvents} events (${parts}) \xB7 ${formatTokens(totalEvents)} events total \xB7 ${pass.durationMs}ms`
    );
    return;
  }
  if (pass.pending) {
    console.log(`[${clock()}] backfill continues (${pass.durationMs}ms)`);
  }
}
function printOnceSummary(summary, label) {
  const totals = summary.totals;
  console.log(
    `totals (${label}): ${formatTokens(totals.totalTokens)} tokens \xB7 ${formatCost(totals.costUsd, { approx: true })} \xB7 ${totals.messages} messages \xB7 ${totals.sessions} sessions`
  );
  const sources = summary.sources.filter((row) => row.totalTokens > 0).slice(0, 4).map((row) => `${row.label} ${formatPercent(row.share)}`).join(" \xB7 ");
  if (sources.length > 0) console.log(`top sources: ${sources}`);
  const models = summary.models.filter((row) => row.totalTokens > 0).slice(0, 5).map((row) => `${row.key} ${formatPercent(row.share)}`).join(" \xB7 ");
  if (models.length > 0) console.log(`top models: ${models}`);
}
async function runOnce(config, store) {
  const startedAt = Date.now();
  const aggregator = new EventAggregator({ timezone: config.timezone, liveWindowMs: config.liveWindowMs });
  let bootEvents = 0;
  for (const event of store.iterateEvents()) {
    aggregator.add(event);
    bootEvents += 1;
  }
  const scanner = new Scanner(store, aggregator, config, {
    concurrency: 4,
    fileBudgetBytes: 128 * 1024 * 1024
  });
  scanner.init();
  console.log(
    `token-island collector ${VERSION} \xB7 once scan (backfillDays=${config.backfillDays}, db ${store.path}, ${bootEvents} existing events)`
  );
  const passes = await scanner.drain();
  const elapsedMs = Date.now() - startedAt;
  const newEvents = passes.reduce((sum, pass) => sum + pass.newEvents, 0);
  const statuses = scanner.getStatuses();
  const total = scanner.stats();
  for (const status of statuses) {
    const meta = SOURCE_META[status.source];
    const sourcePasses = passes.flatMap((pass) => pass.sources).filter((source) => source.source === status.source);
    const files = sourcePasses.reduce((sum, source) => sum + source.filesScanned, 0);
    const newForSource = sourcePasses.reduce((sum, source) => sum + source.newEvents, 0);
    const enabledLabel = status.enabled ? `+${newForSource} new \xB7 ${files} files` : "disabled";
    console.log(`  ${meta.short.padEnd(9)} ${enabledLabel} \xB7 total ${status.events}`);
    if (status.error) console.log(`  ${"".padEnd(9)} warning: ${status.error}`);
  }
  const cloud = new CloudSync({
    configPath: config.configPath,
    cloud: config.cloud,
    store,
    getDays: () => aggregator.cloudDays({ maxDays: 400 }),
    timezone: () => config.timezone
  });
  const quotas = store.listQuotas();
  const windowSummary = aggregator.finalize({
    range: config.backfillDays <= 7 ? "7d" : "30d",
    now: Date.now(),
    dailyDays: 30,
    ...quotas.length > 0 ? { quotas } : {},
    collector: {
      version: VERSION,
      dbPath: config.dbPath,
      watchRoots: scanner.watchRoots(),
      sources: statuses,
      cloud: cloud.status()
    }
  });
  const allSummary = aggregator.finalize({
    range: "all",
    now: Date.now(),
    dailyDays: 30,
    ...quotas.length > 0 ? { quotas } : {},
    collector: {
      version: VERSION,
      dbPath: config.dbPath,
      watchRoots: scanner.watchRoots(),
      sources: statuses,
      cloud: cloud.status()
    }
  });
  console.log(
    `scan: ${newEvents} new events in ${(elapsedMs / 1e3).toFixed(2)}s \xB7 ${total.events} events in db \xB7 ${passes.length} pass(es)`
  );
  if (quotas.length > 0) {
    const quotaText = quotas.map((q) => `${q.label} [${q.windows.map((w) => `${w.label}:${Math.round(Math.max(0, 100 - w.usedPercent))}% left`).join(", ")}]`).join(" \xB7 ");
    console.log(`quotas: ${quotaText}`);
  }
  if (passes.some((pass) => pass.pending)) {
    console.log("warning: scan budget reached before EOF; run again to finish the backfill");
  }
  printOnceSummary(windowSummary, config.backfillDays <= 7 ? "7d" : "30d");
  printOnceSummary(allSummary, "all-time");
  console.log(`db: ${store.path}`);
  return 0;
}
function createSync(config, store, aggregator) {
  return new CloudSync({
    configPath: config.configPath,
    cloud: config.cloud,
    store,
    getDays: () => aggregator.cloudDays({ maxDays: 400 }),
    timezone: () => config.timezone
  });
}
async function runDaemon(config, store, parentPid) {
  const startedAt = Date.now();
  const { aggregator, count: bootEvents } = eventsFromStore(store, config);
  const scanner = new Scanner(store, aggregator, config, {
    concurrency: 4,
    fileBudgetBytes: 32 * 1024 * 1024
  });
  scanner.init();
  const cloud = createSync(config, store, aggregator);
  let shuttingDown = false;
  let scanTimer = null;
  let parentWatchTimer = null;
  let watchdogTimer = null;
  let watchdogError = null;
  let activeScanId = 0;
  let nextScanId = 0;
  let observedScanId = 0;
  let stuckScanTicks = 0;
  let statProbeInFlight = false;
  let statProbeStuckTicks = 0;
  const notifiedError = /* @__PURE__ */ new Map();
  const scanNow = async (source) => {
    if (scanner.isRunning) return;
    nextScanId += 1;
    activeScanId = nextScanId;
    try {
      const pass = await scanner.scanAll(source);
      if (pass.busy) return;
      logScanPass(pass, scanner.stats().events);
      if (pass.newEvents > 0 || (pass.updatedEvents ?? 0) > 0) cloud.onNewEvents();
      for (const sourceStat of pass.sources) {
        const previous = notifiedError.get(sourceStat.source) ?? null;
        if (sourceStat.error && sourceStat.error !== previous) {
          console.error(`[${clock()}] ${sourceStat.source} parser error: ${sourceStat.error}`);
        }
        notifiedError.set(sourceStat.source, sourceStat.error);
      }
    } catch (error) {
      if (shuttingDown) return;
      console.error(`[${clock()}] scan failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      activeScanId = 0;
    }
  };
  const context = {
    version: VERSION,
    demo: false,
    dbPath: config.dbPath,
    startedAt,
    timezone: config.timezone,
    liveWindowMs: config.liveWindowMs,
    aggregator,
    sources: () => scanner.getStatuses(),
    watchRoots: () => scanner.watchRoots(),
    cloudStatus: () => cloud.status(),
    stats: () => scanner.stats(),
    quotas: () => store.listQuotas(),
    recordQuota: (snapshot) => store.upsertQuota(snapshot),
    scan: (source) => {
      void scanNow(source);
    },
    sync: () => cloud.syncNow(),
    health: () => ({ ok: watchdogError === null, error: watchdogError })
  };
  const server = await createCollectorServer(context, { port: config.port });
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[${clock()}] ${signal} received, shutting down`);
    if (scanTimer) clearInterval(scanTimer);
    if (parentWatchTimer) clearInterval(parentWatchTimer);
    if (watchdogTimer) clearInterval(watchdogTimer);
    cloud.stop();
    try {
      await Promise.race([
        server.close(),
        new Promise((done) => setTimeout(done, 2e3).unref?.())
      ]);
      const deadline = Date.now() + 3e3;
      while (scanner.isRunning && Date.now() < deadline && watchdogError === null) {
        await new Promise((done) => setTimeout(done, 25));
      }
    } finally {
      store.close();
    }
  };
  return await new Promise((resolve) => {
    const onSignal = (signal, exitCode = 0) => {
      const forceExit = setTimeout(() => {
        process.exit(exitCode);
      }, 4e3);
      forceExit.unref?.();
      void shutdown(signal).then(
        () => resolve(exitCode),
        () => resolve(exitCode)
      );
    };
    process.once("SIGINT", () => onSignal("SIGINT", 0));
    process.once("SIGTERM", () => onSignal("SIGTERM", 0));
    if (parentPid && parentPid > 1) {
      parentWatchTimer = setInterval(() => {
        if (!isProcessAlive(parentPid)) {
          onSignal("PARENT_EXIT", 0);
        }
      }, 2500);
      parentWatchTimer.unref?.();
    }
    watchdogTimer = setInterval(() => {
      if (shuttingDown) return;
      if (scanner.isRunning && activeScanId !== 0) {
        if (activeScanId === observedScanId) {
          stuckScanTicks += 1;
        } else {
          observedScanId = activeScanId;
          stuckScanTicks = 0;
        }
        if (stuckScanTicks >= 20) {
          watchdogError = "scanner wedged for over 5 minutes";
          console.error(`[${clock()}] watchdog: ${watchdogError}; exiting for restart`);
          onSignal("WATCHDOG", 1);
          return;
        }
      } else {
        observedScanId = 0;
        stuckScanTicks = 0;
      }
      if (statProbeInFlight) {
        statProbeStuckTicks += 1;
        if (statProbeStuckTicks >= 2) {
          watchdogError = "libuv threadpool completion unresponsive";
          console.error(`[${clock()}] watchdog: ${watchdogError}; exiting for restart`);
          onSignal("WATCHDOG", 1);
        }
        return;
      }
      statProbeInFlight = true;
      statProbeStuckTicks = 0;
      fsPromises.stat(config.dbPath).catch(() => null).finally(() => {
        statProbeInFlight = false;
        statProbeStuckTicks = 0;
      });
    }, 15e3);
    watchdogTimer.unref?.();
    console.log(
      `token-island collector ${VERSION} listening on http://127.0.0.1:${server.port} (db ${config.dbPath}, ${bootEvents} events, tz ${config.timezone})`
    );
    cloud.start();
    scanTimer = setInterval(() => {
      void scanNow();
    }, config.scanIntervalMs);
    scanTimer.unref?.();
    void scanNow();
  });
}
async function runDemoServer(config) {
  const startedAt = Date.now();
  const events = generateDemoEvents({ days: 120, timezone: config.timezone });
  const aggregator = new EventAggregator({ timezone: config.timezone, liveWindowMs: config.liveWindowMs });
  aggregator.addMany(events);
  const statuses = sourceStatusesFromEvents(events);
  const lastEventAt = events.reduce((max, event) => Math.max(max, event.ts), 0);
  const watchRoots = sourceTargets(config.paths).map((target) => target.watchPath);
  const demoCloud = {
    enabled: false,
    lastSyncAt: null,
    lastError: null,
    username: config.cloud.username || null,
    endpoint: config.cloud.url || null
  };
  const context = {
    version: VERSION,
    demo: true,
    dbPath: config.demoDbPath,
    startedAt,
    timezone: config.timezone,
    liveWindowMs: config.liveWindowMs,
    aggregator,
    sources: () => statuses,
    watchRoots: () => watchRoots,
    cloudStatus: () => demoCloud,
    stats: () => ({ events: events.length, lastEventAt }),
    quotas: () => generateDemoQuotas(Date.now()),
    scan: () => {
    },
    sync: null
  };
  const server = await createCollectorServer(context, { port: config.demoPort });
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[${clock()}] ${signal} received, shutting down`);
    await server.close();
  };
  return await new Promise((resolve) => {
    process.once("SIGINT", () => {
      void shutdown("SIGINT").then(() => resolve(0));
    });
    process.once("SIGTERM", () => {
      void shutdown("SIGTERM").then(() => resolve(0));
    });
    console.log(
      `token-island collector ${VERSION} demo mode on http://127.0.0.1:${server.port} (${events.length} demo events, no SQLite writes)`
    );
  });
}
async function runCollect(options) {
  const config = loadConfig();
  applyBackfillOverride(config, options.backfillDays);
  if (options.port && Number.isInteger(options.port) && options.port >= 1 && options.port <= 65535) {
    if (options.demo) config.demoPort = options.port;
    else config.port = options.port;
  }
  if (options.demo) return runDemoServer(config);
  if (config.configError) console.error(`config: ${config.configError}`);
  if (options.reset) {
    Store.removeDatabaseFiles(config.dbPath);
    console.log(`reset: removed ${config.dbPath}`);
  }
  const store = new Store(config.dbPath);
  try {
    if (options.once) return await runOnce(config, store);
    return await runDaemon(config, store, options.parentPid);
  } finally {
    store.close();
  }
}
async function runSyncOnce() {
  const config = loadConfig();
  if (config.configError) console.error(`config: ${config.configError}`);
  const store = new Store(config.dbPath);
  try {
    const { aggregator } = eventsFromStore(store, config);
    const cloud = createSync(config, store, aggregator);
    const result = await cloud.syncNow();
    console.log(
      JSON.stringify(
        {
          ok: result.ok,
          disabled: result.disabled,
          lastSyncAt: result.lastSyncAt,
          error: result.error
        },
        null,
        2
      )
    );
    if (result.ok || result.disabled) return 0;
    return 1;
  } finally {
    store.close();
  }
}
async function runStatus() {
  const config = loadConfig();
  try {
    const response = await fetch(`http://127.0.0.1:${config.port}/api/health`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const health = await response.json();
    console.log(JSON.stringify(health, null, 2));
    return 0;
  } catch {
    console.log("offline");
    return 0;
  }
}

// apps/collector/src/index.ts
var USAGE = `Token Island collector ${VERSION}

Usage:
  tokenisland collect [--foreground] [--once] [--demo] [--reset] [--backfill-days N]
      Run the collector daemon (foreground). --once scans once, prints counts and exits.
      --demo serves deterministic demo data on port 47119 without SQLite writes.
      --reset deletes the local SQLite database and file-offset state, then rescans.
      --backfill-days N overrides config.backfillDays for this run.
  tokenisland sync       Push current daily rollups to the cloud once.
  tokenisland status     Print the running collector /api/health JSON (or "offline").
`;
function parsePositiveInteger(value) {
  if (value === void 0) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.floor(parsed);
}
function parseCollectArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--foreground") {
      options.foreground = true;
      continue;
    }
    if (arg === "--once") {
      options.once = true;
      continue;
    }
    if (arg === "--demo") {
      options.demo = true;
      continue;
    }
    if (arg === "--reset") {
      options.reset = true;
      continue;
    }
    if (arg === "--port") {
      const value = parsePositiveInteger(args[index + 1]);
      if (value === null || value > 65535) return { error: "--port requires an integer 1..65535" };
      options.port = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--port=")) {
      const value = parsePositiveInteger(arg.slice("--port=".length));
      if (value === null || value > 65535) return { error: "--port requires an integer 1..65535" };
      options.port = value;
      continue;
    }
    if (arg === "--parent-pid") {
      const value = parsePositiveInteger(args[index + 1]);
      if (value === null) return { error: "--parent-pid requires a positive integer" };
      options.parentPid = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--parent-pid=")) {
      const value = parsePositiveInteger(arg.slice("--parent-pid=".length));
      if (value === null) return { error: "--parent-pid requires a positive integer" };
      options.parentPid = value;
      continue;
    }
    if (arg === "--backfill-days") {
      const value = parsePositiveInteger(args[index + 1]);
      if (value === null) return { error: "--backfill-days requires a positive integer" };
      options.backfillDays = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--backfill-days=")) {
      const value = parsePositiveInteger(arg.slice("--backfill-days=".length));
      if (value === null) return { error: "--backfill-days requires a positive integer" };
      options.backfillDays = value;
      continue;
    }
    return { error: `unknown option: ${arg}` };
  }
  return { options };
}
async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command === void 0 || command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  switch (command) {
    case "collect": {
      const parsed = parseCollectArgs(argv.slice(1));
      if (parsed.error) {
        console.error(parsed.error);
        console.error(USAGE);
        return 2;
      }
      if (parsed.help) {
        console.log(USAGE);
        return 0;
      }
      return await runCollect(parsed.options ?? {});
    }
    case "sync":
      return await runSyncOnce();
    case "status":
      return await runStatus();
    default:
      console.error(`unknown command: ${command}`);
      console.error(USAGE);
      return 2;
  }
}
try {
  const code = await main();
  process.exit(code);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
