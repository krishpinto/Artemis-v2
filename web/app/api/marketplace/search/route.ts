// GET /api/marketplace/search?q=mailpit
// Searches Docker Hub repositories. Proxied through the server so the browser
// never talks to Docker Hub directly.

import { NextResponse } from "next/server";
import { searchImages } from "@/lib/dockerhub.mjs";
import { rejectNonLocal } from "@/lib/local-only";
import { errorResponse } from "@/lib/api-errors";

export async function GET(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;

  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (!q) return NextResponse.json([]);
  if (q.length > 100) return NextResponse.json({ error: "Query too long" }, { status: 400 });

  try {
    return NextResponse.json(await searchImages(q, { pageSize: 24 }));
  } catch (err) {
    return errorResponse(err);
  }
}
