import { applicantCvResponse } from "@/server/people/hiring-cv";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return applicantCvResponse(request, (await context.params).id);
}
