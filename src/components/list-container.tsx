"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { ChevronDown, Check, Tag, Globe, User, X } from "lucide-react";
import PostsTable from "./posts-table";
// 瀑布流暂时下线，后续启用时取消注释
// import PostsWaterfall from "./posts-waterfall";
import type { HomePost } from "@/lib/post-types";

type CategoryMeta = { label: string; tagBg: string; tagText: string };

/** 首页帖子额外携带筛选字段 */
type FilterablePost = HomePost & {
  countries?: string[];
  /** 是否当前用户发布 */
  mine?: boolean;
  /** 当前用户是否正在做种 */
  seeding?: boolean;
};

interface Props {
  posts: FilterablePost[];
  categoryMeta: Record<string, CategoryMeta>;
  fallbackGradient: Record<string, string>;
  /** 筛选项来源；不传则不显示筛选栏 */
  filterOptions?: { countries: string[]; tags: string[] };
  /** 是否后台定时刷新列表（默认 true；搜索页传 false，避免把搜索结果刷成首页数据） */
  poll?: boolean;
}

// type View = "table" | "waterfall";

// 轮询间隔 — tracker 上报间隔通常 30-60 秒，15 秒一次够实时又不浪费
const POLL_MS = 15_000;

export default function ListContainer({
  posts: initialPosts,
  categoryMeta,
  // fallbackGradient,
  filterOptions,
  poll = true,
}: Props) {
  // 默认列表视图，不持久化（瀑布流暂时下线）
  // const [view, setView] = useState<View>("table");
  const [posts, setPosts] = useState<FilterablePost[]>(initialPosts);
  const lastFetchRef = useRef(0);

  // 筛选状态：分类 / 标签 / 国家均多选，空数组表示「全部」
  const [activeCategories, setActiveCategories] = useState<string[]>([]);
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [activeCountries, setActiveCountries] = useState<string[]>([]);
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlySeeding, setOnlySeeding] = useState(false);
  const activeFilterCount =
    activeCategories.length +
    activeTags.length +
    activeCountries.length +
    (onlyMine ? 1 : 0) +
    (onlySeeding ? 1 : 0);

  const resetFilters = () => {
    setActiveCategories([]);
    setActiveTags([]);
    setActiveCountries([]);
    setOnlyMine(false);
    setOnlySeeding(false);
  };

  const visiblePosts = useMemo(
    () =>
      posts.filter(
        (p) =>
          (activeCategories.length === 0 || activeCategories.includes(p.category)) &&
          (activeTags.length === 0 ||
            activeTags.some((t) => (p.tags ?? []).includes(t))) &&
          (activeCountries.length === 0 ||
            activeCountries.some((c) => (p.countries ?? []).includes(c))) &&
          (!onlyMine || p.mine) &&
          (!onlySeeding || p.seeding),
      ),
    [posts, activeCategories, activeTags, activeCountries, onlyMine, onlySeeding],
  );

  // 后台静默刷新 — 只更新变化的计数字段，保留对象引用避免瀑布流闪烁
  const refresh = useCallback(async () => {
    const now = Date.now();
    if (now - lastFetchRef.current < POLL_MS * 0.8) return;
    lastFetchRef.current = now;
    try {
      const res = await fetch(`/api/posts?limit=30&_t=${now}`, { cache: "no-store" });
      const data = (await res.json()) as { ok: boolean; items?: HomePost[] };
      if (!data.ok || !Array.isArray(data.items)) return;

      setPosts((prev) => {
        // 按 id 建索引，O(n) 查找
        const incoming = new Map<string, HomePost>();
        for (const p of data.items!) incoming.set(p.id, p);

        // 接口不返回筛选字段，整体替换时从旧数据按 id 回填，避免筛选失效
        const prevById = new Map(prev.map((p) => [p.id, p]));
        const keepMeta = (p: HomePost): FilterablePost => {
          const old = prevById.get(p.id);
          return old
            ? { ...p, countries: old.countries, mine: old.mine, seeding: old.seeding }
            : p;
        };

        // 先检查长度和顺序 — 如果大变（新帖置顶/数量变），直接整体替换
        if (prev.length !== data.items!.length) return data.items!.map(keepMeta);
        for (let i = 0; i < prev.length; i++) {
          if (prev[i].id !== data.items![i].id) return data.items!.map(keepMeta);
        }

        // 顺序和数量都没变 — 逐字段合并，保留未变对象的引用
        let changed = false;
        const next = prev.map((old) => {
          const fresh = incoming.get(old.id);
          if (!fresh) return old;
          const seed = Number(fresh.seed_count ?? 0);
          const leech = Number(fresh.leech_count ?? 0);
          const dl = Number(fresh.download_count ?? 0);
          const fav = Number(fresh.favorite_count ?? 0);
          if (
            seed === Number(old.seed_count ?? 0) &&
            leech === Number(old.leech_count ?? 0) &&
            dl === Number(old.download_count ?? 0) &&
            fav === Number(old.favorite_count ?? 0)
          ) {
            return old; // 引用不变 → React 跳过重渲
          }
          changed = true;
          return {
            ...old,
            seed_count: seed,
            leech_count: leech,
            download_count: dl,
            favorite_count: fav,
          };
        });

        return changed ? next : prev;
      });
    } catch {
      // 静默失败
    }
  }, []);

  useEffect(() => {
    if (!poll) return;
    // 挂载后等 3 秒再第一次刷新（让 SSR 首屏先出）
    const t1 = setTimeout(refresh, 3000);
    const t2 = setInterval(refresh, POLL_MS);
    // 页面可见性变化时立刻刷一次（用户从后台切回来）
    const onVis = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(t1);
      clearInterval(t2);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh, poll]);

  return (
    <section>
      {/* 筛选栏：分类胶囊 + 条件菜单 + 已选条件 */}
      {filterOptions && (
        <div className="mb-4 space-y-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            {/* 分类胶囊（多选，未选表示全部） */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveCategories([])}
                className={pillCls(activeCategories.length === 0)}
              >
                全部
              </button>
              {Object.entries(categoryMeta).map(([key, meta]) => {
                const active = activeCategories.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() =>
                      setActiveCategories((prev) =>
                        prev.includes(key) ? prev.filter((v) => v !== key) : [...prev, key],
                      )
                    }
                    className={pillCls(active)}
                  >
                    <span
                      className={`size-1.5 rounded-full ${active ? "bg-white/80" : meta.tagBg}`}
                    />
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <span aria-hidden className="hidden h-5 w-px bg-slate-200 sm:block" />

            {/* 条件菜单 */}
            <div className="flex flex-wrap items-center gap-1.5">
              <FilterMenu
                icon={<Tag className="size-3.5" />}
                label="标签"
                options={filterOptions.tags.map((v) => ({ value: v, label: v }))}
                values={activeTags}
                onChange={setActiveTags}
              />
              <FilterMenu
                icon={<Globe className="size-3.5" />}
                label="国家/地区"
                options={filterOptions.countries.map((v) => ({ value: v, label: v }))}
                values={activeCountries}
                onChange={setActiveCountries}
              />
              <FilterMenu
                icon={<User className="size-3.5" />}
                label="我的"
                options={[
                  { value: "seeding", label: "我的做种" },
                  { value: "mine", label: "我的发布" },
                ]}
                values={[
                  ...(onlySeeding ? ["seeding"] : []),
                  ...(onlyMine ? ["mine"] : []),
                ]}
                onChange={(next) => {
                  setOnlySeeding(next.includes("seeding"));
                  setOnlyMine(next.includes("mine"));
                }}
              />
            </div>
          </div>

          {/* 已选条件：可逐个移除 */}
          {activeFilterCount > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeCategories.map((c) => (
                <ActiveChip
                  key={`c-${c}`}
                  label={c}
                  onRemove={() => setActiveCategories((prev) => prev.filter((v) => v !== c))}
                />
              ))}
              {activeTags.map((t) => (
                <ActiveChip
                  key={`t-${t}`}
                  label={`标签：${t}`}
                  onRemove={() => setActiveTags((prev) => prev.filter((v) => v !== t))}
                />
              ))}
              {activeCountries.map((c) => (
                <ActiveChip
                  key={`n-${c}`}
                  label={`地区：${c}`}
                  onRemove={() => setActiveCountries((prev) => prev.filter((v) => v !== c))}
                />
              ))}
              {onlySeeding && <ActiveChip label="我的做种" onRemove={() => setOnlySeeding(false)} />}
              {onlyMine && <ActiveChip label="我的发布" onRemove={() => setOnlyMine(false)} />}
              <button
                type="button"
                onClick={resetFilters}
                className="ml-1 text-[11px] text-slate-400 transition hover:text-brand-700"
              >
                清除全部
              </button>
            </div>
          )}
        </div>
      )}

      {/* 瀑布流暂时下线，后续启用时取消注释
      {view === "waterfall" ? (
        <PostsWaterfall
          posts={visiblePosts}
          categoryMeta={categoryMeta}
          fallbackGradient={fallbackGradient}
        />
      ) : (
        <PostsTable posts={visiblePosts} categoryMeta={categoryMeta} />
      )}
      */}
      <PostsTable posts={visiblePosts} categoryMeta={categoryMeta} />
    </section>
  );
}

/** 分类胶囊样式 */
function pillCls(active: boolean) {
  return `inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition ${
    active
      ? "border-brand-600 bg-brand-600 text-white shadow-sm shadow-brand-600/20"
      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
  }`;
}

/** 已选条件标签，可单独移除 */
function ActiveChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700 ring-1 ring-brand-100">
      {label}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`移除 ${label}`}
        className="grid size-3.5 place-items-center rounded-full text-brand-500 transition hover:bg-brand-100 hover:text-brand-700"
      >
        <X className="size-2.5" strokeWidth={2.5} />
      </button>
    </span>
  );
}

/** 多选下拉菜单：触发按钮在激活态高亮，面板内勾选 */
function FilterMenu({
  icon,
  label,
  options,
  values,
  onChange,
}: {
  icon: React.ReactNode;
  label: string;
  options: { value: string; label: string }[];
  values: string[];
  onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggle = (value: string) => {
    onChange(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]);
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
          values.length > 0 || open
            ? "border-brand-200 bg-brand-50 text-brand-700"
            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
        }`}
      >
        <span className={values.length > 0 || open ? "text-brand-500" : "text-slate-400"}>
          {icon}
        </span>
        {label}
        {values.length > 0 && (
          <span className="grid h-4 min-w-4 place-items-center rounded-full bg-brand-600 px-1 text-[10px] font-semibold leading-none text-white">
            {values.length}
          </span>
        )}
        <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 top-full z-50 mt-2 w-max min-w-40 max-w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl shadow-slate-900/10"
        >
          <div className="max-h-64 overflow-y-auto p-1.5">
            {options.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-slate-400">暂无数据</p>
            ) : (
              options.map((opt) => {
                const checked = values.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggle(opt.value)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                      checked ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <span
                      className={`grid size-4 shrink-0 place-items-center rounded border transition ${
                        checked
                          ? "border-brand-600 bg-brand-600 text-white"
                          : "border-slate-300 bg-white"
                      }`}
                    >
                      {checked && <Check className="size-3" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 truncate">{opt.label}</span>
                  </button>
                );
              })
            )}
          </div>
          {values.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="w-full border-t border-slate-100 px-3 py-2 text-left text-[11px] text-slate-400 transition hover:bg-slate-50 hover:text-slate-600"
            >
              清空
            </button>
          )}
        </div>
      )}
    </div>
  );
}
