import { query, ensureSchema } from "@/lib/db";
import { auth } from "@/auth";
import {
  extractTmdbRef,
  readCachedMeta,
  readCachedPosters,
  tmdbKey,
  warmCachedMeta,
  type TmdbRef,
} from "@/lib/tmdb";
import ListContainer from "@/components/list-container";

export const metadata = {
  title: "种子资源",
};

// 强制动态渲染：做种/下载数来自 tracker announce 实时写入，不能缓存
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const CATEGORY_META: Record<string, { label: string; tagBg: string; tagText: string }> = {
  游戏: { label: "游戏", tagBg: "bg-blue-600", tagText: "text-white" },
  漫画: { label: "漫画", tagBg: "bg-emerald-600", tagText: "text-white" },
  动漫: { label: "动漫", tagBg: "bg-violet-600", tagText: "text-white" },
  电影: { label: "电影", tagBg: "bg-amber-500", tagText: "text-white" },
  剧集: { label: "剧集", tagBg: "bg-rose-500", tagText: "text-white" },
};

const FALLBACK_GRADIENT: Record<string, string> = {
  游戏: "from-sky-400 to-indigo-500",
  漫画: "from-emerald-400 to-teal-500",
  动漫: "from-violet-400 to-fuchsia-500",
  电影: "from-rose-400 to-orange-400",
  剧集: "from-amber-400 to-yellow-600",
};

export type TorrentPost = {
  id: string;
  category: string;
  title: string;
  subtitle: string | null;
  tags: string[] | null;
  cover_url: string | null;
  screenshot_urls: string[] | null;
  /** TMDB 海报（解析自外链中的 TMDB 作品链接，优先作为瀑布流封面） */
  tmdb_poster?: string | null;
  /** 出品国家/地区（来自 TMDB 缓存，用于首页筛选） */
  countries?: string[];
  torrent_name: string | null;
  torrent_size: number | null;
  torrent_info_hash: string | null;
  /** 是否当前用户发布 */
  mine?: boolean;
  /** 当前用户是否正在做种 */
  seeding?: boolean;
  seed_count: number;
  leech_count: number;
  favorite_count: number;
  download_count: number;
  hot: boolean;
  created_at: string;
  author_name: string | null;
  author_email: string;
  anonymous: boolean;
};

let schemaEnsured = false;
async function fetchPosts(email: string | null): Promise<TorrentPost[]> {
  if (!schemaEnsured) {
    await ensureSchema();
    schemaEnsured = true;
  }
  try {
    const rows = await query<TorrentPost & { external_link: string | null }>(
      `SELECT p.id, p.category, p.title, p.subtitle,
              p.tags, p.cover_url, p.screenshot_urls, p.external_link,
              p.author_email, p.anonymous,
              CASE WHEN p.anonymous THEN NULL ELSE p.author_name END AS author_name,
              p.torrent_name, p.torrent_size, p.torrent_info_hash,
              p.seed_count, p.leech_count, p.favorite_count, p.download_count,
              p.hot, p.created_at
       FROM public.posts p
       WHERE p.status = 'published'
         AND p.post_type = 'torrent'
       ORDER BY p.hot DESC, p.created_at DESC
       LIMIT 30`,
    );

    // 当前用户正在做种的 info_hash（45 分钟内有心跳才算在线）
    const seedingSet = new Set<string>();
    if (email) {
      try {
        const seedingRows = await query<{ info_hash: string }>(
          `SELECT info_hash FROM public.user_torrent_stats
            WHERE user_email = $1 AND is_seeding
              AND last_announce > NOW() - INTERVAL '45 minutes'`,
          [email],
        );
        for (const r of seedingRows) seedingSet.add(r.info_hash);
      } catch {
        // 统计表未就绪时忽略
      }
    }

    // 解析每个帖子的 TMDB 作品引用 → 直接读本地已缓存的海报 / 制作组 / 国家
    const refsByPost = new Map<string, TmdbRef>();
    for (const row of rows) {
      const ref = extractTmdbRef(row.external_link);
      if (ref) refsByPost.set(row.id, ref);
    }
    const refs = [...refsByPost.values()];
    const [posters, metaMap] = await Promise.all([
      readCachedPosters(refs),
      readCachedMeta(refs),
    ]);

    // 旧缓存缺少制作组/国家 → 后台补全，下次访问即可筛选（不阻塞本次渲染）
    const missing = refs.filter((ref) => !metaMap.has(tmdbKey(ref))).slice(0, 8);
    warmCachedMeta(missing);

    // pg 的 numeric/bigint 类型返回的是 string — 统一转 number
    return rows.map((r) => {
      const ref = refsByPost.get(r.id);
      const meta = ref ? metaMap.get(tmdbKey(ref)) : undefined;
      // external_link 只在服务端用于解析海报，不下发给客户端
      const { external_link: externalLink, ...rest } = r;
      void externalLink;
      return {
        ...rest,
        tmdb_poster: ref ? (posters.get(tmdbKey(ref)) ?? null) : null,
        countries: meta?.countries ?? [],
        mine: email ? r.author_email === email : false,
        seeding: r.torrent_info_hash ? seedingSet.has(r.torrent_info_hash) : false,
        anonymous: Boolean(r.anonymous),
        hot: Boolean(r.hot),
        torrent_size: r.torrent_size != null ? Number(r.torrent_size) : null,
        seed_count: Number(r.seed_count ?? 0),
        leech_count: Number(r.leech_count ?? 0),
        favorite_count: Number(r.favorite_count ?? 0),
        download_count: Number(r.download_count ?? 0),
      };
    });
  } catch {
    return [];
  }
}

/** 统计出现频次并取前 N 项，作为筛选项 */
function topFilterValues(values: string[], limit = 20): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
    .slice(0, limit)
    .map(([v]) => v);
}

export default async function TorrentsPage() {
  const session = await auth();
  const email = session?.user?.email ?? null;
  const posts = await fetchPosts(email);
  const filterOptions = {
    countries: topFilterValues(posts.flatMap((p) => p.countries ?? [])),
    tags: topFilterValues(posts.flatMap((p) => p.tags ?? [])),
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <ListContainer
        posts={posts}
        categoryMeta={CATEGORY_META}
        fallbackGradient={FALLBACK_GRADIENT}
        filterOptions={filterOptions}
      />
    </div>
  );
}
