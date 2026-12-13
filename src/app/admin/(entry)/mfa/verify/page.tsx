import type { Metadata } from "next";

import { CodeGate } from "../gate";
import { VerifyCodeForm } from "./verify-form";

export const metadata: Metadata = { title: "Enter your code" };

export default function AdminVerifyPage() {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Enter your code</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Open your authenticator app and type the 6-digit code for Metalira admin.
        </p>
      </div>
      <CodeGate step="verify">
        <VerifyCodeForm />
      </CodeGate>
    </>
  );
}
