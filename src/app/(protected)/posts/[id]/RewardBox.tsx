"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export type TipItem = { id: string; name: string; amount: number };

type Props = {
  postId: string;
  isOwnPost: boolean;
  tips: TipItem[];
};

const PRESETS = [1, 10, 100, 500, 1000, 10000];

export default function RewardBox({ postId, isOwnPost, tips }: Props) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const amount = Number(value);
  const valid = Number.isInteger(amount) && amount > 0;

  async function submit() {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch(`/api/posts/${postId}/tips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      if (data.ok) {
        setValue("");
        setDone(`已答谢 ${amount} 魔力`);
        router.refresh();
      } else {
        setError(data.message ?? "打赏失败");
      }
    } catch {
      setError("网络错误，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm shadow-slate-900/[0.03] [[data-background=tohru]_&]:bg-transparent">
      <h3 className="text-[15px] font-bold text-slate-900">魔力值奖励</h3>

      {/* 自己的资源不显示打赏入口 */}
      {!isOwnPost && (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            {PRESETS.map((n) => {
              const active = value === String(n);
              return (
                <button
                  key={n}
                  type="button"
                  onClick={() => {
                    setValue(String(n));
                    setError(null);
                    setDone(null);
                  }}
                  className={`h-9 min-w-[62px] rounded-xl border px-3 text-[14px] font-bold transition ${
                    active
                      ? "border-brand-500 bg-brand-50 text-brand-700"
                      : "border-slate-200 bg-white text-slate-800 hover:border-slate-400"
                  }`}
                >
                  +{n}
                </button>
              );
            })}
            <input
              value={value}
              onChange={(e) => {
                setValue(e.target.value.replace(/\D/g, "").slice(0, 6));
                setError(null);
                setDone(null);
              }}
              inputMode="numeric"
              placeholder="请输入…"
              aria-label="自定义魔力值"
              className="h-9 w-40 rounded-xl border border-slate-200 bg-white px-3 text-[14px] text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-400"
            />
            <button
              type="button"
              onClick={submit}
              disabled={!valid || busy}
              className={`ml-1 inline-flex items-center gap-1 text-[14px] font-medium transition ${
                !valid || busy
                  ? "cursor-not-allowed text-slate-400"
                  : "text-slate-700 hover:text-brand-700"
              }`}
            >
              {busy && <Loader2 className="size-3.5 animate-spin" strokeWidth={2} />}
              答谢
            </button>
          </div>

          {error ? (
            <p className="mt-3 text-[13px] text-red-500">{error}</p>
          ) : done ? (
            <p className="mt-3 text-[13px] text-emerald-600">{done}</p>
          ) : null}
        </>
      )}

      {tips.length === 0 ? (
        <p className="mt-4 text-[14px] text-slate-700">暂未收到答谢</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {tips.map((t) => (
            <li key={t.id} className="flex items-center gap-2 text-[14px]">
              <span className="min-w-0 truncate text-slate-700">{t.name}</span>
              <span className="text-slate-400">答谢了</span>
              <span className="font-semibold tabular-nums text-brand-700">{t.amount}</span>
              <span className="text-slate-400">魔力</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
