// api-errors.ts — Turn Docker Hub / recipe errors into JSON responses.

import { NextResponse } from "next/server";
import { DockerHubError } from "@/lib/dockerhub.mjs";
import { RecipeError } from "@/lib/recipes.mjs";

export function errorResponse(err: unknown) {
  if (err instanceof DockerHubError) {
    const status = err.rateLimited ? 429 : err.status === 404 ? 404 : 502;
    return NextResponse.json({ error: err.message }, { status });
  }
  if (err instanceof RecipeError) {
    const status = err.code === "exists" ? 409 : 400;
    return NextResponse.json({ error: err.message, errors: err.errors, code: err.code }, { status });
  }
  return NextResponse.json({ error: String(err) }, { status: 500 });
}
