import type { Metadata } from "next";

import { RouteGate } from "../../_shell/slots";
import { StartStep } from "../_components/start-step";

export const metadata: Metadata = { title: "Set up your company" };

export default function Page() {
  return (
    <RouteGate href="/app/setup/start">
      <StartStep />
    </RouteGate>
  );
}
