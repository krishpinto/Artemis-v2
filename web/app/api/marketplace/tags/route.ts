// GET /api/marketplace/tags?repo=axllent/mailpit
// Most recently updated tags of a Docker Hub repository.

import { NextResponse } from "next/server";
import { listTags, parseImageRef } from "@/lib/dockerhub.mjs";
import { rejectNonLocal } from "@/lib/local-only";
import { errorResponse } from "@/lib/api-errors";

export async function GET(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;

  const ref = parseImageRef(new URL(req.url).searchParams.get("repo") ?? "");
  if (!ref || !ref.isDockerHub) {
    return NextResponse.json({ error: "repo must be a Docker Hub repository, e.g. axllent/mailpit" }, { status: 400 });
  }

  try {
    return NextResponse.json(await listTags(ref.repository));
  } catch (err) {
    return errorResponse(err);
  }
}
