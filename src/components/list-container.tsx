"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { SlidersHorizontal, ChevronDown, Check } from "lucide-react";
import PostsTable from "./posts-table";
import PostsWaterfall from "./posts-waterfall";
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
  /** 筛选项来源；不传则不显示筛选按钮（如搜索页） */
  filterOptions?: { countries: string[]; tags: string[] };
}

type View = "table" | "waterfall";

// 轮询间隔 — tracker 上报间隔通常 30-60 秒，15 秒一次够实时又不浪费
const POLL_MS = 15_000;

export default function ListContainer({
  posts: initialPosts,
  categoryMeta,
  fallbackGradient,
  filterOptions,
}: Props) {
  // 默认列表视图，不持久化
  const [view, setView] = useState<View>("table");
  const [posts, setPosts] = useState<FilterablePost[]>(initialPosts);
  const lastFetchRef = useRef(0);

  // 筛选状态：单选维度用 null 表示「全部」，我的做种/发布为独立开关
  const [filtersOpen, setFiltersOpen] = useState(false);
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

  // Esc 关闭筛选面板
  useEffect(() => {
    if (!filtersOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFiltersOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [filtersOpen]);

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
  }, [refresh]);

  return (
    <section>
      {/* 顶部工具栏：筛选（左） + 视图切换（右） */}
      <div className="mb-3 flex items-center gap-2">
        {filterOptions && (
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition ${
              activeFilterCount > 0 || filtersOpen
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
            }`}
          >
            <SlidersHorizontal className="size-3.5" />
            筛选
            {activeFilterCount > 0 && (
              <span className="grid size-4 place-items-center rounded-full bg-brand-600 text-[10px] font-semibold text-white">
                {activeFilterCount}
              </span>
            )}
          </button>
        )}
        {/* 视图切换 */}
        <div className="ml-auto inline-flex rounded-full border border-slate-200/70 bg-slate-100/80 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setView("waterfall")}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 transition ${
              view === "waterfall"
                ? "bg-brand-600 text-white shadow-sm shadow-brand-600/20"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="none" className="size-3.5">
              <path
                d="M4 4h5v6H4zM11 4h5v10h-5zM4 12h5v4H4z"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            瀑布流
          </button>
          <button
            type="button"
            onClick={() => setView("table")}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1 transition ${
              view === "table"
                ? "bg-brand-600 text-white shadow-sm shadow-brand-600/20"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="none" className="size-3.5">
              <path
                d="M3 5h14M3 10h14M3 15h14"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            列表
          </button>
        </div>
      </div>

      {/* 筛选面板：与列表同宽，横向排列，展开时把列表下推 */}
      {filterOptions && filtersOpen && (
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm shadow-slate-900/[0.03]">
          <MultiSelect
            label="类别"
            options={Object.keys(categoryMeta)}
            values={activeCategories}
            onChange={setActiveCategories}
          />
          <MultiSelect
            label="标签"
            options={filterOptions.tags}
            values={activeTags}
            onChange={setActiveTags}
          />
          <MultiSelect
            label="国家/地区"
            options={filterOptions.countries}
            values={activeCountries}
            onChange={setActiveCountries}
          />
          <span aria-hidden className="hidden h-5 w-px bg-slate-200 sm:block" />
          <div className="flex items-center gap-1.5">
            <FilterChip active={onlySeeding} onClick={() => setOnlySeeding((v) => !v)}>
              我的做种
            </FilterChip>
            <FilterChip active={onlyMine} onClick={() => setOnlyMine((v) => !v)}>
              我的发布
            </FilterChip>
          </div>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              className="ml-auto text-xs text-brand-700 transition hover:underline"
            >
              清除筛选
            </button>
          )}
        </div>
      )}

      {view === "waterfall" ? (
        <PostsWaterfall
          posts={visiblePosts}
          categoryMeta={categoryMeta}
          fallbackGradient={fallbackGradient}
        />
      ) : (
        <PostsTable posts={visiblePosts} categoryMeta={categoryMeta} />
      )}
    </section>
  );
}

/** 筛选面板里的单选 chip */
function FilterChip({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-2.5 py-1 text-xs transition ${
        active
          ? "border-brand-500 bg-brand-50 text-brand-700"
          : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
      }`}
    >
      {children}
    </button>
  );
}

/** 多选下拉：按钮展示已选摘要，展开为带勾选的选项列表 */
function MultiSelect({
  label,
  options,
  values,
  onChange,
}: {
  label: string;
  options: string[];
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
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const toggle = (value: string) => {
    onChange(
      values.includes(value) ? values.filter((v) => v !== value) : [...values, value],
    );
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition ${
          values.length > 0
            ? "border-brand-200 bg-brand-50 text-brand-700"
            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
        }`}
      >
        <span className={values.length > 0 ? "text-brand-500" : "text-slate-400"}>{label}</span>
        <span className="max-w-[92px] truncate font-medium">
          {values.length > 0 ? values.join("、") : "全部"}
        </span>
        <ChevronDown
          className={`size-3 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 top-full z-50 mt-1.5 max-h-64 w-52 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl shadow-slate-900/10"
        >
          {options.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-slate-400">暂无数据</p>
          )}
          {options.map((option) => {
            const checked = values.includes(option);
            return (
              <button
                key={option}
                type="button"
                role="option"
                aria-selected={checked}
                onClick={() => toggle(option)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                  checked
                    ? "bg-brand-50 text-brand-700"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span
                  className={`grid size-3.5 shrink-0 place-items-center rounded border transition ${
                    checked
                      ? "border-brand-600 bg-brand-600 text-white"
                      : "border-slate-300 bg-white"
                  }`}
                >
                  {checked && <Check className="size-2.5" strokeWidth={3} />}
                </span>
                <span className="truncate">{option}</span>
              </button>
            );
          })}
          {values.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="mt-1 w-full border-t border-slate-100 px-2 py-1.5 text-left text-[11px] text-slate-400 transition hover:text-slate-600"
            >
              清空该项
            </button>
          )}
        </div>
      )}
    </div>
  );
}
