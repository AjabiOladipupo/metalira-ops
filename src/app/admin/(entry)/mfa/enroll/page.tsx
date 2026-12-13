import type { Metadata } from "next";

import { CodeGate } from "../gate";
import { EnrolTotp } from "./enrol-totp";

export const metadata: Metadata = { title: "Set up your code" };

export default function AdminEnrolPage() {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Set up your code</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          The admin portal needs a code from an authenticator app every time you sign in.
        </p>
      </div>
      <CodeGate step="enroll">
        <EnrolTotp />
      </CodeGate>
    </>
  );
}
