import "server-only";

import { NextResponse } from "next/server";

import { MAINTENANCE_TEST_COOKIE, maintenanceFor } from "@/server/ops/maintenance";
import { cookies } from "next/headers";

/** What every tablet route answers with: never cached, and 503 while Metalira is updating. */

export function answer(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function updating(): Promise<boolean> {
  const state = await maintenanceFor((await cookies()).get(MAINTENANCE_TEST_COOKIE)?.value);
  return state.active;
}
