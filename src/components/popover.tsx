"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Popover — 点击触发后弹出居中模态框（点击遮罩 / 关闭按钮 / Esc 关闭）
 */
export default function Popover({
  trigger,
  title,
  children,
}: {
  trigger: React.ReactNode;
  /** 弹层标题，缺省时使用 trigger 文本 */
  title?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onEsc);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onEsc);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="select-none text-[11px] font-medium uppercase tracking-wider text-slate-400 hover:text-slate-600 transition-colors inline-flex items-center"
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
            onClick={() => setOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="flex max-h-[85vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="relative flex items-center justify-center border-b border-slate-200 px-6 py-4">
                <h3 className="text-base font-semibold text-slate-900">
                  {title ?? trigger}
                </h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="关闭"
                  className="absolute right-4 inline-flex size-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                >
                  <svg viewBox="0 0 20 20" fill="none" className="size-4">
                    <path
                      d="M5 5l10 10M15 5L5 15"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
