import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AuthShell } from "@/components/auth-shell";
import { AUTH_CODES, AUTH_ERROR_MESSAGES, NEXTAUTH_ERROR_FALLBACK } from "@/lib/auth-codes";
import LoginForm from "./LoginForm";

export const metadata: Metadata = {
  title: "登录 ",
};

function resolveUrlError(params: { error?: string; code?: string }): string | null {
  const { error, code } = params;
  if (!error) return null;
  if (error === "CredentialsSignin") {
    return AUTH_ERROR_MESSAGES[code ?? ""] ?? AUTH_ERROR_MESSAGES[AUTH_CODES.INVALID_CREDENTIALS];
  }
  return NEXTAUTH_ERROR_FALLBACK[error] ?? "登录失败，请稍后重试";
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; code?: string }>;
}) {
  const session = await auth();
  if (session?.user) redirect("/");

  const params = await searchParams;
  const initialError = resolveUrlError(params);

  return (
    <AuthShell>
      <LoginForm initialError={initialError} />
    </AuthShell>
  );
}
