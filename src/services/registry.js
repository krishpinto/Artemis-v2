// registry.js — The full list of deployable services: built-ins + user recipes.
//
// Built-ins come from catalog.js. Recipes are JSON files the user created with
// `artemis add` or the Mission Control Marketplace (see docs/marketplace.md).
// Use loadCatalog() anywhere that used to read SERVICE_CATALOG directly.

import { SERVICE_CATALOG } from './catalog.js';
import { loadRecipes } from '../../web/lib/recipes.mjs';

// recipeToService — Convert a validated recipe into the catalog shape that
// manifests.js and deploy.js already understand.
export function recipeToService(recipe) {
  return {
    id: recipe.id,
    name: recipe.name,
    description: recipe.description || recipe.image,
    image: recipe.image,
    // No nodePort: Kubernetes assigns one. Access goes through port-forward.
    ports: recipe.ports.map(p => ({ name: p.name, containerPort: p.containerPort, local: p.local })),
    env: recipe.env ?? [],
    ...(recipe.args?.length ? { args: recipe.args } : {}),
    pvc: recipe.pvc ?? null,
    connectionStrings: recipe.connectionStrings,
    source: recipe.source ?? null,
    custom: true,
  };
}

// loadCatalogWithIssues — Built-ins plus valid recipes, and the recipe files
// that were skipped. Use this inside the TUI, where writing to stderr would
// corrupt Ink's output.
export function loadCatalogWithIssues() {
  let loaded;
  try {
    loaded = loadRecipes();
  } catch (err) {
    loaded = { recipes: [], invalid: [{ file: 'recipes folder', errors: [err.message] }] };
  }
  return {
    catalog: [...SERVICE_CATALOG, ...loaded.recipes.map(recipeToService)],
    invalid: loaded.invalid,
  };
}

// loadCatalog — Built-ins plus valid recipes. Invalid recipe files are skipped
// with a warning on stderr.
export function loadCatalog() {
  const { catalog, invalid } = loadCatalogWithIssues();
  for (const bad of invalid) {
    process.stderr.write(`  ⚠ Skipping ${bad.file}: ${bad.errors.join('; ')}\n`);
  }
  return catalog;
}
