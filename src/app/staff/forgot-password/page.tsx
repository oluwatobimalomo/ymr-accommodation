import Image from "next/image";
import { PasswordResetRequestForm } from "@/components/PasswordResetRequestForm";

export const metadata = { title: "Forgot password" };

export default function ForgotPasswordPage() {
  return <main className="admin-login-page password-recovery-page">
    <section className="login-form-panel"><div className="login-form-inner">
      <a className="login-mobile-brand" href="/staff/login"><Image src="/ymr-mark.png" alt="" width={42} height={52} /><span>YMR Accommodation</span></a>
      <span className="eyebrow">Staff workspace</span><h2>Recover your password</h2>
      <PasswordResetRequestForm />
    </div></section>
  </main>;
}
