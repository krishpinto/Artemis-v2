// /api/recipes — the user's saved recipes in ~/.artemis/recipes
//   GET                 → { recipes, invalid, warnings, dir }
//   POST { recipe, overwrite? } → validates and saves; 201 | 400 | 409
//   DELETE ?id=mailpit  → removes the recipe file
//
// Every method goes through rejectNonLocal(): a recipe can name any image to
// run, so other websites must not be able to write one.
// Deploying is never done from here; the user launches recipes from the CLI.

import { NextResponse } from "next/server";
import { deleteRecipe, loadRecipes, recipesDir, writeRecipe } from "@/lib/recipes.mjs";
import { rejectNonLocal } from "@/lib/local-only";
import { errorResponse } from "@/lib/api-errors";

export async function GET(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;
  try {
    return NextResponse.json({ ...loadRecipes(), dir: recipesDir() });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;

  let body: { recipe?: unknown; overwrite?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  try {
    const saved = writeRecipe(body.recipe, { overwrite: body.overwrite === true });
    return NextResponse.json({ recipe: saved.recipe, warnings: saved.warnings }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;

  const id = new URL(req.url).searchParams.get("id") ?? "";
  try {
    if (!deleteRecipe(id)) return NextResponse.json({ error: `No recipe named "${id}"` }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
