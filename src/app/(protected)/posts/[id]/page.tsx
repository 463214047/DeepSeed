import Link from "next/link";
import MediaGallery from "@/components/media-gallery";
import PostsTable from "@/components/posts-table";
import DownloadButton from "@/components/download-button";
import { notFound, redirect } from "next/navigation";
import { query, ensureSchema } from "@/lib/db";
import { auth } from "@/auth";
import { isRainbowName } from "@/lib/rainbow";
import { UserName } from "@/components/rainbow-name";
import { headers } from "next/headers";
import { ensureUserPasskey } from "@/lib/passkey";
import CommentsSection from "@/components/comments-section";
import ReportButton from "@/components/report-button";
import FavoriteButton from "@/components/favorite-button";
import { parseMediaInfo, findValue } from "@/lib/mediainfo";
import { parseTorrentFileList, type TorrentFileEntry } from "@/lib/bencode";
import { extractTmdbRef, fetchTmdbInfo } from "@/lib/tmdb";
import type { TmdbRef } from "@/lib/tmdb-link";
import TmdbIntroCard from "@/components/tmdb-intro-card";
import Popover from "@/components/popover";
import PostTag from "@/components/post-tag";
import RewardBox, { type TipItem } from "./RewardBox";

/** 分类徽标配色（与列表页保持一致） */
const CATEGORY_META: Record<string, { label: string; tagBg: string; tagText: string }> = {
  游戏: { label: "游戏", tagBg: "bg-blue-600", tagText: "text-white" },
  漫画: { label: "漫画", tagBg: "bg-emerald-600", tagText: "text-white" },
  动漫: { label: "动漫", tagBg: "bg-violet-600", tagText: "text-white" },
  电影: { label: "电影", tagBg: "bg-amber-500", tagText: "text-white" },
  剧集: { label: "剧集", tagBg: "bg-rose-500", tagText: "text-white" },
};

type DetailPost = {
  id: string;
  post_type: string;
  category: string;
  title: string;
  subtitle: string | null;
  content: string;
  mediainfo: string | null;
  external_link: string | null;
  tags: string[] | null;
  cover_url: string | null;
  screenshot_urls: string[] | null;
  torrent_name: string | null;
  torrent_size: number | null;
  torrent_info_hash: string | null;
  torrent_file_count: number | null;
  torrent_files: TorrentFileEntry[] | null;
  seed_count: number;
  leech_count: number;
  download_count: number;
  hot: boolean;
  view_count: number;
  like_count: number;
  comment_count: number;
  created_at: string;
  updated_at: string;
  author_email: string;
  author_uid: number | null;
  author_name: string | null;
  author_avatar: string | null;
  author_role: string | null;
  author_rainbow_enabled: boolean | null;
  author_rainbow_until: Date | string | null;
  anonymous: boolean;
};

let schemaEnsured = false;

/** 该帖最近的打赏记录 */
async function loadTips(postId: string): Promise<TipItem[]> {
  try {
    return await query<TipItem>(
      `SELECT t.id::text AS id,
              COALESCE(NULLIF(u.name, ''), split_part(t.from_email, '@', 1)) AS name,
              t.amount
         FROM public.post_tips t
         LEFT JOIN public.account_users u ON u.email = t.from_email
        WHERE t.post_id = $1
        ORDER BY t.created_at DESC
        LIMIT 20`,
      [postId],
    );
  } catch {
    return [];
  }
}

async function fetchPost(id: string): Promise<DetailPost | null> {
  try {
    if (!schemaEnsured) {
      await ensureSchema();
      schemaEnsured = true;
    }

    const rows = await query<DetailPost & { torrent_data_fallback: string | null }>(
      `SELECT id, post_type,
              category, title, subtitle, content, mediainfo, external_link,
              anonymous, author_email, author_name,
              tags, cover_url, screenshot_urls,
              torrent_name, torrent_size, torrent_info_hash, torrent_file_count, torrent_files,
              seed_count, leech_count, download_count,
              CASE WHEN torrent_file_count IS NULL OR torrent_files IS NULL THEN torrent_data ELSE NULL END AS torrent_data_fallback,
              hot, view_count, like_count, comment_count,
              created_at, updated_at
       FROM public.posts
       WHERE id = $1 AND status = 'published'`,
      [id],
    );

    const row = rows[0];
    if (!row) return null;

    // 历史帖子缺少文件信息：解析种子并回填，之后不再重复解析
    if (row.torrent_data_fallback) {
      try {
        const buf = Buffer.from(row.torrent_data_fallback, "base64");
        const files = parseTorrentFileList(buf);
        row.torrent_file_count = files.length;
        row.torrent_files = files;
        query(
          `UPDATE public.posts SET torrent_file_count = $2, torrent_files = $3::jsonb WHERE id = $1`,
          [row.id, files.length, JSON.stringify(files)],
        ).catch(() => undefined);
      } catch {
        // 解析失败保持空值
      }
    }
    delete (row as { torrent_data_fallback?: string | null }).torrent_data_fallback;

    // 查作者 uid + 头像（单独查询，避免 JOIN 兼容问题）
    try {
      const userRows = await query<{
        uid: number;
        avatar_url: string | null;
        role: string;
        rainbow_enabled: boolean;
        rainbow_until: Date | string | null;
      }>(
        `SELECT uid, avatar_url, role, rainbow_enabled, rainbow_until
           FROM public.account_users WHERE email = $1`,
        [row.author_email],
      );
      row.author_uid = userRows[0]?.uid ?? null;
      row.author_avatar = userRows[0]?.avatar_url ?? null;
      row.author_role = userRows[0]?.role ?? null;
      row.author_rainbow_enabled = userRows[0]?.rainbow_enabled ?? null;
      row.author_rainbow_until = userRows[0]?.rainbow_until ?? null;
    } catch {
      row.author_uid = null;
      row.author_avatar = null;
      row.author_role = null;
      row.author_rainbow_enabled = null;
      row.author_rainbow_until = null;
    }

    return {
      ...row,
      anonymous: Boolean(row.anonymous),
    };
  } catch (err) {
    console.error("[帖子详情] fetchPost 失败:", err);
    return null;
  }
}

/** 字节数转可读体积 */
function formatSize(bytes: number | null): string | null {
  if (bytes == null || bytes <= 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

type OtherVersion = {
  id: string;
  category: string;
  title: string;
  subtitle: string | null;
  tags: string[] | null;
  hot: boolean;
  torrent_size: number | null;
  seed_count: number;
  created_at: string;
};

/** 同一 TMDB 作品的其他发布版本 */
async function loadOtherVersions(postId: string, ref: TmdbRef): Promise<OtherVersion[]> {
  try {
    const rows = await query<OtherVersion & { external_link: string | null }>(
      `SELECT id, category, title, subtitle, tags, hot, torrent_size, seed_count, created_at, external_link
         FROM public.posts
        WHERE id <> $1
          AND status = 'published'
          AND post_type = 'torrent'
          AND external_link ILIKE '%themoviedb.org/%'
        ORDER BY created_at DESC
        LIMIT 80`,
      [postId],
    );
    return rows
      .filter((r) => {
        const other = extractTmdbRef(r.external_link);
        return other?.mediaType === ref.mediaType && other.id === ref.id;
      })
      .slice(0, 10)
      .map((r) => ({
        id: r.id,
        category: r.category,
        title: r.title,
        subtitle: r.subtitle,
        tags: r.tags,
        hot: r.hot,
        torrent_size: r.torrent_size,
        seed_count: r.seed_count,
        created_at: r.created_at,
      }));
  } catch {
    return [];
  }
}

/**
 * 简单 HTML 白名单清洗 — 仅保留 TipTap 会生成的安全标签/属性
 * 防止用户绕过编辑器提交危险 HTML（如 <script>）
 */
const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "img",
  "a",
  "hr",
  "span",
  "div",
  "details",
  "summary",
]);
const ALLOWED_ATTRS: Record<string, Set<string>> = {
  img: new Set(["src", "alt", "class"]),
  a: new Set(["href", "target", "rel", "class"]),
  code: new Set(["class"]),
  pre: new Set(["class"]),
  blockquote: new Set(["class"]),
  strong: new Set(["class"]),
  em: new Set(["class"]),
  span: new Set(["style"]),
  div: new Set(["class", "data-type"]),
  details: new Set(["class", "open"]),
  summary: new Set(["class"]),
};

/** 内联样式白名单 — 仅保留 color / font-size */
function sanitizeInlineStyle(value: string): string | null {
  const kept: string[] = [];
  for (const part of value.split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (prop === "color" && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(val)) kept.push(`color:${val}`);
    else if (prop === "font-size" && /^\d{1,2}(?:\.\d+)?px$/.test(val))
      kept.push(`font-size:${val}`);
  }
  return kept.length ? kept.join(";") : null;
}

function sanitizeHtml(html: string): string {
  if (!html) return "";
  // 简单方式：用正则把所有不在白名单里的标签剥掉
  // 先移除危险标签（script, iframe, object, embed, style, form, input 等）
  const stripped = html
    .replace(
      /<\s*(script|iframe|object|embed|style|form|input|textarea|button|link|meta)[^>]*>/gi,
      "",
    )
    .replace(
      /<\s*\/\s*(script|iframe|object|embed|style|form|input|textarea|button|link|meta)[^>]*>/gi,
      "",
    );

  // 用正则逐个处理剩余标签
  return stripped.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(\s[^>]*)?\s*>/g,
    (_m, slash, tag, attrs) => {
      const tagLower = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(tagLower)) return "";

      // 开始标签 — 过滤属性
      if (!slash) {
        let cleanAttrs = "";
        const allowedForTag = ALLOWED_ATTRS[tagLower] ?? new Set();
        if (attrs) {
          // 解析属性
          const attrMatches = attrs.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g);
          for (const a of attrMatches) {
            const name = a[1].toLowerCase();
            const value = a[2] ?? a[3] ?? a[4] ?? "";
            if (allowedForTag.has(name)) {
              // style 只保留安全的 color / font-size
              if (name === "style") {
                const safeStyle = sanitizeInlineStyle(value);
                if (safeStyle) cleanAttrs += ` style="${safeStyle}"`;
                continue;
              }
              // URL 检查：img/src 和 a/href 必须是 http(s)
              if ((tagLower === "img" && name === "src") || (tagLower === "a" && name === "href")) {
                if (!/^https?:\/\/[^\s"<>]+$/i.test(value)) continue;
              }
              cleanAttrs += ` ${name}="${value.replace(/"/g, "&quot;")}"`;
            }
          }
        }
        return `<${tagLower}${cleanAttrs}>`;
      }
      // 结束标签
      return `</${tagLower}>`;
    },
  );
}

export async function generateMetadata() {
  return { title: "种子详情" };
}

export default async function PostDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await fetchPost(id);
  if (!post) notFound();

  // forum 帖 → redirect 到独立的 /forum/[id] 路由
  if (post.post_type === "forum") redirect(`/forum/${id}`);

  const session = await auth();
  const currentEmail = session?.user?.email;
  const isAuthor = currentEmail === post.author_email;

  // PT 下载链接：带 passkey（有种子且已登录时）
  let torrentHref: string | null = null;
  if (post.torrent_name && currentEmail) {
    const passkey = await ensureUserPasskey(currentEmail);
    // 优先用 env，fallback 到当前请求 host
    let origin = process.env.NEXT_PUBLIC_TRACKER_URL;
    if (!origin) {
      const hdrs = await headers();
      const host = hdrs.get("host") ?? "localhost:3000";
      const proto = hdrs.get("x-forwarded-proto") ?? "http";
      origin = `${proto}://${host}`;
    }
    torrentHref = `${origin}/api/torrent/${post.id}?passkey=${passkey}`;
  }

  const displayName = post.anonymous
    ? "匿名用户"
    : (post.author_name ?? post.author_email.split("@")[0]);
  const rainbow =
    !post.anonymous &&
    isRainbowName({
      role: post.author_role,
      rainbow_enabled: post.author_rainbow_enabled,
      rainbow_until: post.author_rainbow_until,
    });

  // 作品介绍（TMDB）— 从外部链接 / 正文 / 副标题里解析 TMDB 链接
  const tmdbRef = extractTmdbRef(post.external_link, post.content, post.subtitle);
  const tmdb = tmdbRef ? await fetchTmdbInfo(tmdbRef) : null;

  // 打赏：最近答谢
  const tips = await loadTips(post.id);
  // 其他版本 — 同一 TMDB 作品的其他分集/压制版本
  const otherVersions = tmdbRef ? await loadOtherVersions(post.id, tmdbRef) : [];

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      {/* 主卡 */}
      <article className="rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.03] [[data-background=tohru]_&]:bg-transparent">
        <div className="p-5 sm:p-7">
          {/* 标题 + 分类 + 操作按钮 */}
          <header>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  {post.hot && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-600 ring-1 ring-inset ring-rose-600/10">
                      🔥 HOT
                    </span>
                  )}
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  <h1
                    data-no-translate
                    className="min-w-0 text-xl font-bold leading-tight text-slate-900 sm:text-2xl"
                  >
                    {post.title}
                  </h1>
                  {CATEGORY_META[post.category] && (
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[12px] font-medium ${CATEGORY_META[post.category].tagBg} ${CATEGORY_META[post.category].tagText}`}
                    >
                      {CATEGORY_META[post.category].label}
                    </span>
                  )}
                </div>
                {(post.subtitle || (post.tags && post.tags.length > 0)) && (
                  <div className="mt-2 flex min-w-0 items-center gap-1.5 text-sm text-slate-600">
                    {post.tags && post.tags.length > 0 && (
                      <span className="flex shrink-0 items-center gap-1">
                        {post.tags.map((t, i) => (
                          <PostTag key={i} tag={t} />
                        ))}
                      </span>
                    )}
                    {post.subtitle && (
                      <span
                        data-no-translate
                        className="min-w-0 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_70%,transparent)] [-webkit-mask-image:linear-gradient(to_right,black_70%,transparent)]"
                        title={post.subtitle}
                      >
                        {post.subtitle}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* 操作按钮移至下方作者信息行 */}
            </div>

            {/* 作者 / 时间 / 统计 + 操作按钮 */}
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
              {post.anonymous ? (
                // 匿名帖子：不可点击
                <span className="inline-flex items-center gap-2">
                  <span className="inline-grid size-6 place-items-center rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500">
                    {displayName[0]}
                  </span>
                  <span className="text-[13px] font-medium text-slate-700">{displayName}</span>
                  <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500">匿名</span>
                </span>
              ) : post.author_uid ? (
                // 公开帖子且有 uid：可点击跳转个人主页
                <Link
                  href={`/users/${post.author_uid}`}
                  className="group inline-flex items-center gap-2 rounded-lg px-1 py-0.5 -mx-1 transition hover:bg-slate-100"
                >
                  {post.author_avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={post.author_avatar}
                      alt={displayName}
                      className="size-6 rounded-full object-cover ring-1 ring-slate-200 transition group-hover:ring-slate-400"
                      loading="lazy"
                    />
                  ) : (
                    <span className="inline-grid size-6 place-items-center rounded-full text-[11px] font-semibold bg-slate-900 text-white">
                      {displayName[0]}
                    </span>
                  )}
                  <span className="text-[13px] font-medium text-slate-700 group-hover:text-brand-800 group-hover:underline underline-offset-2">
                    <UserName name={displayName} rainbow={rainbow} />
                  </span>
                  <svg
                    viewBox="0 0 20 20"
                    fill="none"
                    className="size-3 opacity-0 transition group-hover:opacity-60"
                  >
                    <path
                      d="M9 5l5 5-5 5M4 10h10"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </Link>
              ) : (
                // 公开帖子但无 uid（异常兜底）：静态文本
                <span className="inline-flex items-center gap-2">
                  {post.author_avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={post.author_avatar}
                      alt={displayName}
                      className="size-6 rounded-full object-cover ring-1 ring-slate-200"
                      loading="lazy"
                    />
                  ) : (
                    <span className="inline-grid size-6 place-items-center rounded-full text-[11px] font-semibold bg-slate-900 text-white">
                      {displayName[0]}
                    </span>
                  )}
                  <span className="text-[13px] font-medium text-slate-700">
                    <UserName name={displayName} rainbow={rainbow} />
                  </span>
                </span>
              )}
              {/* 操作按钮（统一样式，放在行尾） */}
              <span className="ml-auto flex items-center gap-1.5">
                {torrentHref && (
                  <DownloadButton
                    torrentName={post.torrent_name || "download.torrent"}
                    href={torrentHref}
                  />
                )}
                <FavoriteButton postId={post.id} />
                {isAuthor && (
                  <Link
                    href={`/upload?edit=${post.id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-[13px] font-medium text-slate-700 transition hover:border-slate-400 hover:text-slate-900"
                  >
                    <svg viewBox="0 0 20 20" fill="none" className="size-3.5">
                      <path
                        d="M13.5 2.5a1.8 1.8 0 0 1 2.6 2.6L6 15.2 2 16l.8-4 10.7-9.5Z"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                      />
                    </svg>
                    编辑
                  </Link>
                )}
                <ReportButton postId={post.id} />
              </span>
            </div>
          </header>
        </div>
      </article>
      {/* 正文 */}
      {post.content ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.03] p-5 sm:p-7 [[data-background=tohru]_&]:bg-transparent">
          <div
            className="prose prose-slate prose-lg max-w-none break-words text-[15px] leading-[2] text-slate-800 prose-p:my-4 prose-p:leading-[2] prose-headings:mt-8 prose-headings:mb-3 prose-headings:font-semibold prose-h1:text-2xl prose-h2:text-xl prose-h3:text-lg prose-ul:my-4 prose-ol:my-4 prose-li:my-1 prose-blockquote:my-5 prose-img:my-6 prose-img:rounded-xl prose-img:border prose-img:border-slate-200 prose-a:text-brand-700 prose-a:no-underline hover:prose-a:underline prose-code:rounded prose-code:bg-slate-100 prose-code:px-1.5 prose-code:py-0.5 prose-pre:bg-slate-900 prose-pre:text-slate-100 sm:text-base sm:leading-[2.1] sm:prose-p:my-5"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(post.content) }}
          />
        </div>
      ) : null}

      {/* 作品介绍（TMDB） */}
      {tmdb && <TmdbIntroCard info={tmdb} />}

      {/* MediaInfo */}
      {post.mediainfo &&
        (() => {
          const mi = parseMediaInfo(post.mediainfo);
          if (!mi) return null;

          const audios = mi.streams.filter((s) => s.type === "Audio");
          const texts = mi.streams.filter((s) => s.type === "Text");
          // 多视频轨取主轨（index 最小）
          const mainV = mi.streams
            .filter((s) => s.type === "Video")
            .sort((a, b) => a.index - b.index)[0];

          // 视频字段
          const w = findValue(mainV?.entries ?? [], "Width");
          const h = findValue(mainV?.entries ?? [], "Height");
          const aspect = findValue(
            mainV?.entries ?? [],
            "Display aspect ratio",
            "Original display aspect ratio",
            "Aspect ratio",
          );
          const resolution = [w, h].filter(Boolean).join(" × ") + (aspect ? ` (${aspect})` : "");
          const duration = findValue(mi.general, "Duration");
          const vidBitrate = findValue(mainV?.entries ?? [], "Bit rate");
          const framerate = findValue(mainV?.entries ?? [], "Frame rate");
          const vidFmt = findValue(mainV?.entries ?? [], "Format");
          const profile = findValue(mainV?.entries ?? [], "Format profile", "Profile");
          const level = findValue(mainV?.entries ?? [], "Format level", "Level");
          const videoProfile = [profile, level].filter(Boolean).join("@");
          const hdr = findValue(mainV?.entries ?? [], "HDR format", "HDR format string");
          const colorPrimaries = findValue(
            mainV?.entries ?? [],
            "Colour primaries",
            "Color primaries",
          );
          const fileSize = findValue(mi.general, "File size", "Size");
          const overallBitrate = findValue(mi.general, "Overall bit rate");

          // 音频轨汇总
          const audioSummaries = audios.map((a) => {
            const fmt = findValue(a.entries, "Format", "Codec");
            const ch = findValue(a.entries, "Channel(s)", "Channel layout");
            const br = findValue(a.entries, "Bit rate");
            const lang = findValue(a.entries, "Language");
            const parts = [fmt, ch, br].filter(Boolean);
            return { text: parts.join(" @ "), lang };
          });

          // 字幕轨
          const subSummaries = texts.map((t) => {
            const title = findValue(t.entries, "Title");
            const lang = findValue(t.entries, "Language");
            const forced = findValue(t.entries, "Forced");
            const desc = title || lang || "字幕";
            return `${desc}${forced === "Yes" ? " (强制)" : ""}`;
          });

          // 结构化字段 — 只展示有值的
          const rows: { label: string; value: string; mono?: boolean }[] = [];
          const completeName = findValue(mi.general, "Complete name");
          if (completeName) rows.push({ label: "完整文件名", value: completeName, mono: true });
          if (duration) rows.push({ label: "时长", value: duration });
          if (resolution) rows.push({ label: "分辨率", value: resolution });
          if (vidBitrate) rows.push({ label: "码率", value: vidBitrate });
          if (framerate) rows.push({ label: "帧率", value: `${framerate} ` });
          if (vidFmt) rows.push({ label: "编码格式", value: vidFmt });
          if (videoProfile) rows.push({ label: "格式配置", value: videoProfile });
          if (hdr) rows.push({ label: "HDR 格式", value: hdr });
          if (colorPrimaries) rows.push({ label: "色彩", value: colorPrimaries });
          if (fileSize) rows.push({ label: "文件大小", value: fileSize });
          if (overallBitrate) rows.push({ label: "总码率", value: overallBitrate });

          return (
            <div className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.03] overflow-hidden [[data-background=tohru]_&]:bg-transparent">
              {/* 标题栏 */}
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-5 py-3">
                <div className="flex items-center gap-2">
                  <span className="inline-flex size-6 items-center justify-center rounded-md bg-brand-600 text-white text-[10px] font-bold">
                    M
                  </span>
                  <span className="text-sm font-semibold text-slate-800">MediaInfo</span>
                </div>
                <Popover trigger="完整原始输出" title="完整 MediaInfo">
                  <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.7] text-slate-700">
                    {mi.raw}
                  </pre>
                </Popover>
              </div>

              {/* 结构化字段 */}
              <div className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <div key={r.label} className="flex items-start gap-4 px-5 py-2.5">
                    <span className="w-24 shrink-0 text-[13px] text-slate-500 leading-6">
                      {r.label}
                    </span>
                    <span
                      className={`min-w-0 flex-1 leading-6 text-slate-800 ${
                        r.mono ? "break-all font-mono text-[13px]" : "text-[14px] font-medium"
                      }`}
                    >
                      {r.value}
                    </span>
                  </div>
                ))}

                {/* 音频轨道 */}
                {audioSummaries.length > 0 && (
                  <div className="flex items-start gap-4 px-5 py-2.5">
                    <span className="w-24 shrink-0 text-[13px] text-slate-500 leading-6 pt-0.5">
                      音频轨道
                    </span>
                    <ul className="flex-1 space-y-1">
                      {audioSummaries.map((a, i) => (
                        <li key={i} className="text-[14px] text-slate-800 leading-6">
                          {a.text}
                          {a.lang && (
                            <span className="ml-2 text-[12px] text-slate-400 uppercase">
                              {a.lang}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* 字幕 */}
                {subSummaries.length > 0 && (
                  <div className="flex items-start gap-4 px-5 py-2.5">
                    <span className="w-24 shrink-0 text-[13px] text-slate-500 leading-6 pt-0.5">
                      内置字幕
                    </span>
                    <ul className="flex-1 space-y-1">
                      {subSummaries.map((s, i) => (
                        <li key={i} className="text-[14px] text-slate-800 leading-6">
                          {s}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

      {/* 种子档案 — 表头展示体积/做种/下载/完成，右侧展开文件列表 */}
      {(post.torrent_name || post.torrent_info_hash) && (
        <div className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.03] [[data-background=tohru]_&]:bg-transparent">
          <details className="group">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 bg-slate-50/70 px-5 py-3 transition hover:bg-slate-50 group-open:border-b group-open:border-slate-200 [&::-webkit-details-marker]:hidden">
              <span className="inline-flex size-6 items-center justify-center rounded-md bg-slate-700 text-white text-[10px] font-bold">
                T
              </span>
              <span className="text-sm font-semibold text-slate-800">种子档案</span>
              <span className="flex flex-1 flex-col items-center gap-0.5 text-center text-[13px] leading-tight text-slate-500">
                <span className="whitespace-nowrap">
                  体积{" "}
                  <span className="font-semibold tabular-nums text-slate-800">
                    {formatSize(post.torrent_size) ?? "—"}
                  </span>
                </span>
                <span className="whitespace-nowrap">
                  做种{" "}
                  <span className="font-semibold tabular-nums text-slate-800">{post.seed_count ?? 0}</span>
                  <span className="text-slate-300">/</span>下载{" "}
                  <span className="font-semibold tabular-nums text-slate-800">{post.leech_count ?? 0}</span>
                  <span className="text-slate-300">/</span>完成{" "}
                  <span className="font-semibold tabular-nums text-slate-800">
                    {post.download_count ?? 0}
                  </span>
                </span>
              </span>
              <svg
                viewBox="0 0 20 20"
                fill="none"
                className="size-4 shrink-0 text-slate-400 transition group-open:rotate-180"
              >
                <path
                  d="M5 8l5 5 5-5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </summary>

            {post.torrent_files && post.torrent_files.length > 0 ? (
              <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                {post.torrent_files.map((f) => (
                  <li key={f.path} className="flex items-start gap-3 px-5 py-1.5 text-[13px] leading-6">
                    <span
                      className="min-w-0 flex-1 break-all font-mono text-slate-700"
                      data-no-translate
                    >
                      {f.path}
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-500">
                      {formatSize(f.size) ?? "—"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-6 text-center text-sm text-slate-400">暂无文件信息</p>
            )}
          </details>
        </div>
      )}

      {/* 媒体区：封面 + 截图（独立卡片）*/}
      {post.screenshot_urls && post.screenshot_urls.length > 0 && (
        <MediaGallery coverUrl={null} screenshotUrls={post.screenshot_urls} title={post.title} />
      )}

      {/* 其他版本 — 同一 TMDB 作品的其他发布，默认收起；没有也保留入口 */}
      {tmdbRef && (
        <div className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.03] [[data-background=tohru]_&]:bg-transparent">
          {otherVersions.length > 0 ? (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 bg-slate-50/70 px-5 py-3 transition hover:bg-slate-50 group-open:border-b group-open:border-slate-200 [&::-webkit-details-marker]:hidden">
                <span className="inline-flex size-6 items-center justify-center rounded-md bg-brand-600 text-white text-[10px] font-bold">
                  V
                </span>
                <span className="text-sm font-semibold text-slate-800">其他版本</span>
                <span className="text-xs text-slate-400">{otherVersions.length}</span>
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  className="ml-auto size-4 text-slate-400 transition group-open:rotate-180"
                >
                  <path
                    d="M5 8l5 5 5-5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </summary>
              <div className="p-3">
                <PostsTable posts={otherVersions} categoryMeta={CATEGORY_META} embedded />
              </div>
            </details>
          ) : (
            <div className="flex items-center gap-2 bg-slate-50/70 px-5 py-3">
              <span className="inline-flex size-6 items-center justify-center rounded-md bg-brand-600 text-white text-[10px] font-bold">
                V
              </span>
              <span className="text-sm font-semibold text-slate-800">其他版本</span>
              <Link
                href="/upload"
                className="ml-auto rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-brand-700"
              >
                去发布
              </Link>
            </div>
          )}
        </div>
      )}

      {/* 打赏 — 消耗魔力值答谢作者 */}
      <RewardBox postId={post.id} isOwnPost={isAuthor} tips={tips} />

      {/* 评论区 */}
      <CommentsSection postId={post.id} />
    </div>
  );
}
