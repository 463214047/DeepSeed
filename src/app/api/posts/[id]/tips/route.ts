/**
 * 资源打赏 — 用魔力值（account_users.wish_magic）
 *
 * POST /api/posts/[id]/tips  { amount: number }
 * 打赏方扣魔力，作者加魔力，并记录明细
 */

import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { ensureSchema, withTransaction } from "@/lib/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TIP = 100000;

class TipError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ ok: false, message: "帖子不存在" }, { status: 404 });
    }

    const session = await auth();
    const me = session?.user?.email;
    if (!me) return NextResponse.json({ ok: false, message: "未登录" }, { status: 401 });

    const body = (await req.json().catch(() => ({}))) as { amount?: unknown };
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_TIP) {
      return NextResponse.json(
        { ok: false, message: `打赏数量需为 1 ~ ${MAX_TIP} 的整数` },
        { status: 400 },
      );
    }

    await ensureSchema();

    const balance = await withTransaction(async (q) => {
      const posts = await q<{ author_email: string }>(
        `SELECT author_email FROM public.posts WHERE id = $1 AND status = 'published'`,
        [id],
      );
      if (posts.length === 0) throw new TipError("帖子不存在", 404);
      const author = posts[0].author_email;
      if (author === me) throw new TipError("不能给自己的资源打赏");

      const rows = await q<{ wish_magic: number }>(
        `SELECT wish_magic FROM public.account_users WHERE email = $1 FOR UPDATE`,
        [me],
      );
      if (rows.length === 0) throw new TipError("账号不存在", 401);
      const current = rows[0].wish_magic ?? 0;
      if (current < amount) throw new TipError("魔力值不足");

      const after = current - amount;
      await q(`UPDATE public.account_users SET wish_magic = $2 WHERE email = $1`, [me, after]);
      await q(`UPDATE public.account_users SET wish_magic = wish_magic + $2 WHERE email = $1`, [
        author,
        amount,
      ]);
      await q(
        `INSERT INTO public.post_tips (post_id, from_email, to_email, amount)
         VALUES ($1, $2, $3, $4)`,
        [id, me, author, amount],
      );
      return after;
    });

    return NextResponse.json({ ok: true, balance });
  } catch (e) {
    if (e instanceof TipError) {
      return NextResponse.json({ ok: false, message: e.message }, { status: e.status });
    }
    console.error("[tips] POST error:", e);
    return NextResponse.json({ ok: false, message: "服务器内部错误" }, { status: 500 });
  }
}
