import Image from "next/image";
import { PasswordResetForm } from "@/components/PasswordResetForm";

export const metadata = { title: "Reset password", referrer: "no-referrer" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return <main className="admin-login-page password-recovery-page">
    <section className="login-form-panel"><div className="login-form-inner">
      <a className="login-mobile-brand" href="/staff/login"><Image src="/ymr-mark.png" alt="" width={42} height={52} /><span>YMR Accommodation</span></a>
      <span className="eyebrow">Staff workspace</span><h2>Choose a new password</h2>
      <PasswordResetForm token={token ?? ""} />
    </div></section>
  </main>;
}
