import type { Metadata } from "next";

import { AdminSignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default function AdminSignInPage() {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Sign in</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          For Metalira staff. You need your password and a code from your authenticator app.
        </p>
      </div>
      <AdminSignInForm />
    </>
  );
}
