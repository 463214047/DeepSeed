/**
 * TMDB 元数据 — 拉取作品介绍（服务端；链接解析见 @/lib/tmdb-link）
 *
 * 环境变量:
 *   TMDB_API_KEY  必填（免费申请: https://www.themoviedb.org/settings/api）
 *   TMDB_API_BASE 可选，覆盖 API 地址（默认 https://api.themoviedb.org/3）
 *
 * 缓存: 持久化到数据库表 tmdb_cache，按「影视」维度（movie/tv + id）存，
 *       引用同一部作品的任何帖子直接复用（不再请求 TMDB）；
 *       有效期 7 天，过期后择机刷新，刷新失败回退旧数据（卡片不凭空消失）。
 *
 * 未配置 key / 解析不到链接 / 无缓存且拉取失败 → 一律静默返回 null（详情页不展示卡片）
 */

import { query, ensureSchema } from "@/lib/db";
import type { TmdbRef } from "@/lib/tmdb-link";

export { extractTmdbRef } from "@/lib/tmdb-link";
export type { TmdbRef } from "@/lib/tmdb-link";

export interface TmdbInfo extends TmdbRef {
  title: string;
  originalTitle: string;
  year: string | null;
  rating: number | null;
  voteCount: number;
  genres: string[];
  /** 已格式化的体量文案：电影 "167 分钟"，剧集 "5 季 · 62 集" */
  duration: string | null;
  overview: string | null;
  posterUrl: string | null;
  /** 导演（电影）/ 主创（剧集），最多 2 位 */
  credits: string[];
  /** 制作公司，最多 3 个 */
  studios: string[];
  /** 出品国家/地区（中文名），最多 3 个 */
  countries: string[];
  /** 规范化后的 TMDB 页面链接 */
  url: string;
}

/** TMDB API 返回体里用到的字段（宽松类型，按需解析） */
interface TmdbApiResponse {
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  runtime?: number;
  episode_run_time?: number[];
  number_of_seasons?: number;
  number_of_episodes?: number;
  genres?: { name?: string }[];
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  poster_path?: string | null;
  created_by?: { name?: string }[];
  credits?: { crew?: { job?: string; name?: string }[] };
  production_companies?: { name?: string }[];
  production_countries?: { iso_3166_1?: string; name?: string }[];
  origin_country?: string[];
}

/** 本地缓存有效期（毫秒）；过期后尝试刷新，刷新失败仍回退旧数据 */
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;

let schemaEnsured = false;
async function ensureOnce() {
  if (schemaEnsured) return;
  await ensureSchema();
  schemaEnsured = true;
}

/** 读本地缓存；未命中 / 读库失败返回 null */
async function readCache(ref: TmdbRef): Promise<{ data: TmdbInfo; fresh: boolean } | null> {
  try {
    await ensureOnce();
    const rows = await query<{ data: TmdbInfo; fetched_at: Date | string }>(
      `SELECT data, fetched_at FROM public.tmdb_cache
       WHERE media_type = $1 AND tmdb_id = $2`,
      [ref.mediaType, ref.id],
    );
    const row = rows[0];
    if (!row) return null;
    const age = Date.now() - new Date(row.fetched_at).getTime();
    return { data: row.data, fresh: age < CACHE_TTL };
  } catch (err) {
    console.warn("[TMDB] 读本地缓存失败:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** 写本地缓存（UPSERT；失败不打断页面） */
async function writeCache(info: TmdbInfo): Promise<void> {
  try {
    await ensureOnce();
    await query(
      `INSERT INTO public.tmdb_cache (media_type, tmdb_id, data)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (media_type, tmdb_id)
       DO UPDATE SET data = EXCLUDED.data, fetched_at = NOW()`,
      [info.mediaType, info.id, JSON.stringify(info)],
    );
  } catch (err) {
    console.warn("[TMDB] 写本地缓存失败:", err instanceof Error ? err.message : err);
  }
}

/** 常用出品国家/地区的中文名（TMDB 只返回 ISO 代码） */
const COUNTRY_NAMES: Record<string, string> = {
  CN: "中国",
  HK: "中国香港",
  TW: "中国台湾",
  JP: "日本",
  KR: "韩国",
  US: "美国",
  GB: "英国",
  FR: "法国",
  DE: "德国",
  IT: "意大利",
  ES: "西班牙",
  CA: "加拿大",
  AU: "澳大利亚",
  NZ: "新西兰",
  IN: "印度",
  TH: "泰国",
  SG: "新加坡",
  RU: "俄罗斯",
  SE: "瑞典",
  DK: "丹麦",
  NO: "挪威",
  NL: "荷兰",
  BE: "比利时",
  CH: "瑞士",
  AT: "奥地利",
  PL: "波兰",
  BR: "巴西",
  MX: "墨西哥",
  AR: "阿根廷",
  IE: "爱尔兰",
  TR: "土耳其",
  IL: "以色列",
  IR: "伊朗",
  ZA: "南非",
};

function countryName(code: string | undefined): string | null {
  if (!code) return null;
  const upper = code.toUpperCase();
  return COUNTRY_NAMES[upper] ?? upper;
}

function toTmdbInfo(ref: TmdbRef, d: TmdbApiResponse): TmdbInfo {
  const isTv = ref.mediaType === "tv";

  const title =
    (isTv ? d.name : d.title) || d.original_title || d.original_name || `TMDB #${ref.id}`;
  const originalTitle = (isTv ? d.original_name : d.original_title) || title;

  const date = isTv ? d.first_air_date : d.release_date;
  const year = date ? date.slice(0, 4) : null;

  const voteCount = d.vote_count ?? 0;
  const rating = d.vote_average && d.vote_average > 0 && voteCount > 0 ? d.vote_average : null;

  let duration: string | null = null;
  if (isTv) {
    const parts: string[] = [];
    if (d.number_of_seasons) parts.push(`${d.number_of_seasons} 季`);
    if (d.number_of_episodes) parts.push(`${d.number_of_episodes} 集`);
    if (parts.length === 0 && d.episode_run_time?.[0]) {
      parts.push(`${d.episode_run_time[0]} 分钟/集`);
    }
    duration = parts.join(" · ") || null;
  } else if (d.runtime) {
    duration = `${d.runtime} 分钟`;
  }

  const credits = isTv
    ? (d.created_by ?? []).map((c) => c.name ?? "")
    : (d.credits?.crew ?? []).filter((c) => c.job === "Director").map((c) => c.name ?? "");

  const studios = [
    ...new Set(
      (d.production_companies ?? []).map((c) => c.name?.trim() ?? "").filter(Boolean),
    ),
  ].slice(0, 3);

  const rawCountries = isTv
    ? (d.origin_country ?? [])
    : (d.production_countries ?? []).map((c) => c.iso_3166_1 ?? "");
  const countries = [
    ...new Set(rawCountries.map(countryName).filter((c): c is string => Boolean(c))),
  ].slice(0, 3);

  return {
    ...ref,
    title: title.trim(),
    originalTitle: originalTitle.trim(),
    year,
    rating,
    voteCount,
    genres: (d.genres ?? []).map((g) => g.name ?? "").filter(Boolean),
    duration,
    overview: d.overview?.trim() || null,
    posterUrl: d.poster_path ? `https://image.tmdb.org/t/p/w342${d.poster_path}` : null,
    credits: [...new Set(credits)].filter(Boolean).slice(0, 2),
    studios,
    countries,
    url: `https://www.themoviedb.org/${ref.mediaType}/${ref.id}`,
  };
}

/** 请求 TMDB API（无 key / 失败返回 null，不写缓存） */
async function fetchFromTmdb(ref: TmdbRef): Promise<TmdbInfo | null> {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) return null;

  const base = (process.env.TMDB_API_BASE || "https://api.themoviedb.org/3").replace(/\/+$/, "");
  const params = new URLSearchParams({ api_key: apiKey, language: "zh-CN" });
  if (ref.mediaType === "movie") params.set("append_to_response", "credits");

  try {
    const res = await fetch(`${base}/${ref.mediaType}/${ref.id}?${params.toString()}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.warn(`[TMDB] 拉取 ${ref.mediaType}/${ref.id} 失败: HTTP ${res.status}`);
      return null;
    }
    return toTmdbInfo(ref, (await res.json()) as TmdbApiResponse);
  } catch (err) {
    console.warn(
      `[TMDB] 拉取 ${ref.mediaType}/${ref.id} 异常:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/**
 * 拉取 TMDB 作品信息（优先本地库缓存，多帖子复用同一部作品的数据）
 * 无 key / 拉取失败且无缓存 → null（详情页不展示卡片）
 */
export async function fetchTmdbInfo(ref: TmdbRef): Promise<TmdbInfo | null> {
  const cached = await readCache(ref);
  // 旧缓存可能缺少制作组/国家字段，视为过期以便补全
  const hasMeta =
    Array.isArray(cached?.data.studios) && Array.isArray(cached?.data.countries);
  if (cached?.fresh && hasMeta) return cached.data;

  const info = await fetchFromTmdb(ref);
  if (info) {
    await writeCache(info);
    return info;
  }
  // 刷新失败 → 用旧缓存兜底
  return cached?.data ?? null;
}

export function tmdbKey(ref: TmdbRef): string {
  return `${ref.mediaType}:${ref.id}`;
}

/**
 * 批量读取已缓存的 TMDB 海报（只读缓存，不发网络请求）
 * 返回 Map，key 见 tmdbKey()
 */
export async function readCachedPosters(refs: TmdbRef[]): Promise<Map<string, string>> {
  const posters = new Map<string, string>();
  if (refs.length === 0) return posters;

  const unique = new Map<string, TmdbRef>();
  for (const ref of refs) unique.set(tmdbKey(ref), ref);
  const list = [...unique.values()];

  try {
    await ensureOnce();
    const params: unknown[] = [];
    const tuples = list.map((ref, i) => {
      params.push(ref.mediaType, ref.id);
      return `($${i * 2 + 1}, $${i * 2 + 2})`;
    });
    const rows = await query<{ media_type: string; tmdb_id: string; poster: string | null }>(
      `SELECT media_type, tmdb_id::text AS tmdb_id, data->>'posterUrl' AS poster
         FROM public.tmdb_cache
        WHERE (media_type, tmdb_id) IN (${tuples.join(", ")})`,
      params,
    );
    for (const row of rows) {
      if (row.poster) posters.set(`${row.media_type}:${row.tmdb_id}`, row.poster);
    }
  } catch (err) {
    console.warn("[TMDB] 批量读海报失败:", err instanceof Error ? err.message : err);
  }
  return posters;
}

export type TmdbFilterMeta = { studios: string[]; countries: string[] };

/**
 * 批量读取已缓存的制作组 / 出品国家（只读缓存，不发网络请求）
 * 返回 Map，key 见 tmdbKey()
 */
export async function readCachedMeta(refs: TmdbRef[]): Promise<Map<string, TmdbFilterMeta>> {
  const meta = new Map<string, TmdbFilterMeta>();
  if (refs.length === 0) return meta;

  const unique = new Map<string, TmdbRef>();
  for (const ref of refs) unique.set(tmdbKey(ref), ref);
  const list = [...unique.values()];

  try {
    await ensureOnce();
    const params: unknown[] = [];
    const tuples = list.map((ref, i) => {
      params.push(ref.mediaType, ref.id);
      return `($${i * 2 + 1}, $${i * 2 + 2})`;
    });
    const rows = await query<{
      media_type: string;
      tmdb_id: string;
      studios: unknown;
      countries: unknown;
    }>(
      `SELECT media_type, tmdb_id::text AS tmdb_id,
              data->'studios' AS studios, data->'countries' AS countries
         FROM public.tmdb_cache
        WHERE (media_type, tmdb_id) IN (${tuples.join(", ")})`,
      params,
    );
    for (const row of rows) {
      const studios = Array.isArray(row.studios) ? (row.studios as string[]) : [];
      const countries = Array.isArray(row.countries) ? (row.countries as string[]) : [];
      // 旧缓存没有新字段时跳过，交给后台补全
      if (studios.length === 0 && countries.length === 0) continue;
      meta.set(`${row.media_type}:${row.tmdb_id}`, { studios, countries });
    }
  } catch (err) {
    console.warn("[TMDB] 批量读制作组/国家失败:", err instanceof Error ? err.message : err);
  }
  return meta;
}

/** 进行中的后台补全任务，避免同一作品重复拉取 */
const warming = new Set<string>();

/**
 * 后台补全缺失的制作组/国家缓存（不阻塞页面渲染）
 * 未配置 TMDB_API_KEY 时直接跳过
 */
export function warmCachedMeta(refs: TmdbRef[]): void {
  if (!process.env.TMDB_API_KEY || refs.length === 0) return;
  for (const ref of refs) {
    const key = tmdbKey(ref);
    if (warming.has(key)) continue;
    warming.add(key);
    void fetchTmdbInfo(ref)
      .catch(() => undefined)
      .finally(() => warming.delete(key));
  }
}
