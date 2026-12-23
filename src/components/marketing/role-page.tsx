import type { Metadata } from "next";

import { roleBySlug, type RoleSlug } from "./roles";

export function roleMetadata(slug: RoleSlug): Metadata {
  const role = roleBySlug(slug);
  return {
    title: role.title,
    description: role.description,
    alternates: { canonical: role.href },
  };
}
