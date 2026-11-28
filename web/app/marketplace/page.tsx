"use client";

// Marketplace — find any Docker Hub image and save it as an Artemis recipe.
//
// Browse:      search Docker Hub, open an image on hub.docker.com, or add it.
// My recipes:  everything saved in ~/.artemis/recipes (also visible to the CLI).
//
// Mission Control never deploys. Saved recipes appear under "Custom" in the
// `artemis` TUI, which is where they are launched. See docs/marketplace.md.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  BadgeCheck, Boxes, Check, Copy, Download, ExternalLink, Loader2, Plus, Search, Star, Store, Terminal, Trash2, X,
} from "lucide-react";

// ── Types ────────────────────────────────────────────────────────────────────

type HubResult = {
  repository: string; name: string; description: string;
  stars: number; pulls: number; official: boolean; url: string;
};
type Tag = { name: string; lastUpdated: string | null; platforms: string[] };
type Port = { name?: string; containerPort: number; local: number };
type Recipe = {
  schema: number; id: string; name: string; description: string; image: string; digest?: string;
  source?: { registry: string; repository: string; url?: string };
  ports: Port[]; env: { name: string; value: string }[];
  pvc: { size: string; mountPath: string } | null; connectionStrings?: string[];
};
type RecipesResponse = { recipes: Recipe[]; invalid: { file: string; errors: string[] }[]; warnings: Record<string, string[]>; dir: string };

const compact = (n: number) => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

const SUGGESTIONS = ["mailpit", "meilisearch", "keycloak", "localstack", "nats", "adminer"];

// ── Small pieces ─────────────────────────────────────────────────────────────

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
      className="inline-flex items-center gap-1.5 text-xs font-mono text-gray-600 bg-gray-50 border border-gray-200 rounded-md px-2 py-1 hover:bg-gray-100"
      title="Copy"
    >
      {copied ? <Check className="w-3 h-3 text-green-600" /> : <Copy className="w-3 h-3 text-gray-400" />}
      {label ?? text}
    </button>
  );
}

function ResultCard({ r, onAdd, saved }: { r: HubResult; onAdd: () => void; saved: boolean }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm flex flex-col">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-sm text-gray-900 break-all">{r.name}</p>
        {r.official && (
          <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5">
            <BadgeCheck className="w-3 h-3" /> Official
          </span>
        )}
      </div>
      <p className="text-xs text-gray-500 mt-1.5 line-clamp-2 min-h-[2rem]">{r.description || "No description."}</p>
      <div className="flex items-center gap-3 mt-3 text-xs text-gray-500">
        <span className="inline-flex items-center gap-1"><Star className="w-3 h-3" />{compact(r.stars)}</span>
        <span className="inline-flex items-center gap-1"><Download className="w-3 h-3" />{compact(r.pulls)}</span>
      </div>
      <div className="flex items-center justify-between mt-4 pt-3 border-t border-gray-100">
        <a href={r.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium">
          <ExternalLink className="w-3 h-3" /> Docker Hub
        </a>
        {saved ? (
          <span className="inline-flex items-center gap-1 text-xs text-green-700 font-medium"><Check className="w-3.5 h-3.5" /> Saved</span>
        ) : (
          <Button size="sm" variant="outline" onClick={onAdd} className="h-7 text-xs border-gray-200">
            <Plus className="w-3.5 h-3.5 mr-1" /> Add
          </Button>
        )}
      </div>
    </div>
  );
}

// ── Add-recipe dialog ────────────────────────────────────────────────────────

function AddRecipeDialog({ result, onClose, onSaved }: { result: HubResult; onClose: () => void; onSaved: (r: Recipe) => void }) {
  const [tags, setTags]           = useState<Tag[]>([]);
  const [tag, setTag]             = useState<string>("");
  const [draft, setDraft]         = useState<Recipe | null>(null);
  const [envText, setEnvText]     = useState("");
  const [inspecting, setInspecting] = useState(true);
  const [notice, setNotice]       = useState<string | null>(null);
  const [errors, setErrors]       = useState<string[]>([]);
  const [exists, setExists]       = useState(false);
  const [saving, setSaving]       = useState(false);

  // Load tags once; default to "latest" when the repository has it.
  useEffect(() => {
    fetch(`/api/marketplace/tags?repo=${encodeURIComponent(result.repository)}`)
      .then(r => r.json())
      .then((data) => {
        const list: Tag[] = Array.isArray(data) ? data : [];
        setTags(list);
        setTag(list.some(t => t.name === "latest") ? "latest" : list[0]?.name ?? "latest");
      })
      .catch(() => setTag("latest"));
  }, [result.repository]);

  // Inspect the chosen tag → draft recipe with ports, volume and digest.
  useEffect(() => {
    if (!tag) return;
    let cancelled = false;
    setInspecting(true);
    setErrors([]);
    fetch(`/api/marketplace/inspect?ref=${encodeURIComponent(`${result.name}:${tag}`)}`)
      .then(async r => ({ ok: r.ok, data: await r.json() }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (!ok) { setErrors([data.error ?? "Could not prepare this image"]); return; }
        setDraft({ ...data.draft, description: result.description });
        setNotice(data.inspectError
          ? `Couldn't read the image's ports (${data.inspectError}). Add them below.`
          : data.draft.ports.length === 0 ? "This image doesn't declare any ports. Add the ones it listens on." : null);
      })
      .catch(() => !cancelled && setErrors(["Could not reach Mission Control's API"]))
      .finally(() => !cancelled && setInspecting(false));
    return () => { cancelled = true; };
  }, [tag, result.name, result.description]);

  const update = (patch: Partial<Recipe>) => setDraft(d => (d ? { ...d, ...patch } : d));
  const updatePort = (i: number, patch: Partial<Port>) =>
    update({ ports: draft!.ports.map((p, j) => (j === i ? { ...p, ...patch, name: `p${patch.containerPort ?? p.containerPort}` } : p)) });

  async function save() {
    if (!draft) return;
    const env = envText.split("\n").map(l => l.trim()).filter(Boolean).map(l => {
      const eq = l.indexOf("=");
      return eq > 0 ? { name: l.slice(0, eq), value: l.slice(eq + 1) } : { name: l, value: "" };
    });
    setSaving(true);
    setErrors([]);
    try {
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: { ...draft, env }, overwrite: exists }),
      });
      const data = await res.json();
      if (res.status === 409) { setExists(true); setErrors([`A recipe called "${draft.id}" already exists. Save again to replace it, or change the id.`]); return; }
      if (!res.ok) { setErrors(data.errors?.length ? data.errors : [data.error]); return; }
      onSaved(data.recipe);
    } catch {
      setErrors(["Could not reach Mission Control's API"]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-xl bg-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Boxes className="w-4 h-4 text-blue-600" /> Add {result.name}</DialogTitle>
          <DialogDescription>
            Saves a recipe to your machine. Launch it from the <code className="font-mono">artemis</code> TUI under Custom.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {/* Tag */}
          <label className="block">
            <span className="text-xs font-medium text-gray-600">Tag</span>
            <select
              value={tag}
              onChange={e => { setTag(e.target.value); setExists(false); }}
              className="mt-1 w-full h-9 rounded-md border border-gray-200 bg-white px-2 text-sm font-mono"
            >
              {tags.length === 0 && <option value={tag}>{tag || "latest"}</option>}
              {tags.map(t => (
                <option key={t.name} value={t.name}>
                  {t.name}{t.lastUpdated ? `  ·  ${new Date(t.lastUpdated).toLocaleDateString()}` : ""}
                </option>
              ))}
            </select>
          </label>

          {inspecting && (
            <p className="flex items-center gap-2 text-xs text-gray-500"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading image config from Docker Hub…</p>
          )}

          {!inspecting && draft && (
            <>
              {notice && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">{notice}</p>}

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-gray-600">Id</span>
                  <Input value={draft.id} onChange={e => { update({ id: e.target.value }); setExists(false); }} className="mt-1 font-mono" />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-gray-600">Name</span>
                  <Input value={draft.name} onChange={e => update({ name: e.target.value })} className="mt-1" />
                </label>
              </div>

              {/* Ports */}
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-gray-600">Ports <span className="text-gray-400 font-normal">(localhost → container)</span></span>
                  <button
                    onClick={() => update({ ports: [...draft.ports, { containerPort: 8080, local: 18080, name: "p8080" }] })}
                    className="text-xs text-blue-600 hover:text-blue-700 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add port
                  </button>
                </div>
                <div className="mt-1 space-y-1.5">
                  {draft.ports.map((p, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input type="number" value={p.local} onChange={e => updatePort(i, { local: Number(e.target.value) })} className="font-mono h-8" aria-label="Local port" />
                      <span className="text-gray-400">→</span>
                      <Input type="number" value={p.containerPort} onChange={e => updatePort(i, { containerPort: Number(e.target.value) })} className="font-mono h-8" aria-label="Container port" />
                      <button onClick={() => update({ ports: draft.ports.filter((_, j) => j !== i) })} className="p-1 text-gray-400 hover:text-red-500" title="Remove port">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  {draft.ports.length === 0 && <p className="text-xs text-gray-400">No ports yet.</p>}
                </div>
              </div>

              {/* Storage */}
              <div>
                <label className="flex items-center gap-2 text-xs font-medium text-gray-600">
                  <input
                    type="checkbox"
                    checked={draft.pvc !== null}
                    onChange={e => update({ pvc: e.target.checked ? { size: "1Gi", mountPath: draft.pvc?.mountPath ?? "/data" } : null })}
                  />
                  Persistent storage
                </label>
                {draft.pvc && (
                  <div className="grid grid-cols-3 gap-2 mt-1.5">
                    <Input value={draft.pvc.mountPath} onChange={e => update({ pvc: { ...draft.pvc!, mountPath: e.target.value } })} className="col-span-2 font-mono h-8" aria-label="Mount path" />
                    <Input value={draft.pvc.size} onChange={e => update({ pvc: { ...draft.pvc!, size: e.target.value } })} className="font-mono h-8" aria-label="Size" />
                  </div>
                )}
              </div>

              {/* Env */}
              <label className="block">
                <span className="text-xs font-medium text-gray-600">Environment <span className="text-gray-400 font-normal">(one NAME=value per line)</span></span>
                <textarea
                  value={envText}
                  onChange={e => setEnvText(e.target.value)}
                  rows={3}
                  placeholder="NAME=value"
                  className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-xs font-mono"
                />
              </label>
            </>
          )}

          {errors.length > 0 && (
            <ul className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2 space-y-0.5">
              {errors.map(e => <li key={e}>{e}</li>)}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} className="border-gray-200">Cancel</Button>
          <Button onClick={save} disabled={!draft || inspecting || saving || draft.ports.length === 0}>
            {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            {exists ? "Replace recipe" : "Save recipe"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function MarketplacePage() {
  const [tab, setTab]             = useState("browse");
  const [query, setQuery]         = useState("");
  const [results, setResults]     = useState<HubResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [adding, setAdding]       = useState<HubResult | null>(null);
  const [mine, setMine]           = useState<RecipesResponse | null>(null);
  const [justSaved, setJustSaved] = useState<string | null>(null);

  const loadMine = useCallback(async () => {
    try {
      const data = await fetch("/api/recipes").then(r => r.json());
      setMine(data.recipes ? data : null);
    } catch { setMine(null); }
  }, []);

  useEffect(() => { loadMine(); }, [loadMine]);

  async function search(q: string) {
    const term = q.trim();
    if (!term) return;
    setQuery(term);
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(`/api/marketplace/search?q=${encodeURIComponent(term)}`);
      const data = await res.json();
      if (!res.ok) { setSearchError(data.error ?? "Search failed"); setResults([]); }
      else setResults(data);
    } catch {
      setSearchError("Could not reach Mission Control's API");
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(`Remove the "${id}" recipe? If it's deployed, run "artemis down" first.`)) return;
    await fetch(`/api/recipes?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    loadMine();
  }

  const savedRepos = new Set((mine?.recipes ?? []).map(r => r.source?.repository));

  return (
    <div className="p-8 max-w-6xl space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><Store className="w-6 h-6 text-blue-600" /> Marketplace</h1>
        <p className="text-sm text-gray-500 mt-0.5">
          Turn any Docker Hub image into an Artemis service. Saved recipes show up under <span className="font-medium text-gray-700">Custom</span> when you run <code className="font-mono text-blue-600">artemis</code>.
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="browse">Browse Docker Hub</TabsTrigger>
          <TabsTrigger value="mine">My recipes{mine?.recipes.length ? ` (${mine.recipes.length})` : ""}</TabsTrigger>
        </TabsList>

        {/* Browse */}
        <TabsContent value="browse" className="space-y-5 pt-4">
          <form onSubmit={e => { e.preventDefault(); search(query); }} className="flex gap-2 max-w-xl">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search images, e.g. mailpit" className="pl-9" />
            </div>
            <Button type="submit" disabled={searching || !query.trim()}>
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : "Search"}
            </Button>
          </form>

          {results === null && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              Try:
              {SUGGESTIONS.map(s => (
                <button key={s} onClick={() => search(s)} className="font-mono px-2 py-1 rounded-md border border-gray-200 bg-white hover:bg-gray-50 text-gray-700">{s}</button>
              ))}
            </div>
          )}

          {justSaved && (
            <div className="flex items-center justify-between gap-3 text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-2.5">
              <span>Saved <span className="font-semibold">{justSaved}</span>. Run <code className="font-mono">artemis</code> and pick it under Custom to launch it.</span>
              <button onClick={() => setJustSaved(null)} className="text-green-700"><X className="w-4 h-4" /></button>
            </div>
          )}

          {searchError && <p className="text-sm text-red-600">{searchError}</p>}

          {results && results.length === 0 && !searchError && !searching && (
            <p className="text-sm text-gray-500">No images found for “{query}”.</p>
          )}

          {results && results.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {results.map(r => (
                <ResultCard key={r.repository} r={r} onAdd={() => setAdding(r)} saved={savedRepos.has(r.repository)} />
              ))}
            </div>
          )}
        </TabsContent>

        {/* My recipes */}
        <TabsContent value="mine" className="space-y-4 pt-4">
          {mine && (
            <p className="text-xs text-gray-400 font-mono">{mine.dir}</p>
          )}

          {mine && mine.recipes.length === 0 && mine.invalid.length === 0 && (
            <div className="text-center py-12 border border-dashed border-gray-200 rounded-xl bg-gray-50">
              <Boxes className="w-8 h-8 text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500 text-sm font-medium">No recipes yet</p>
              <p className="text-gray-400 text-xs mt-1">
                Add one from <button onClick={() => setTab("browse")} className="text-blue-600 hover:underline">Browse</button>, or run <code className="font-mono text-blue-600">artemis add &lt;image&gt;</code>.
              </p>
            </div>
          )}

          {mine?.recipes.map(r => (
            <div key={r.id} className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <Link href={`/services/${r.id}`} className="font-semibold text-sm text-gray-900 hover:text-blue-600">{r.name}</Link>
                  <span className="text-xs font-mono text-gray-400">{r.id}</span>
                </div>
                <p className="text-xs font-mono text-gray-500 mt-0.5 truncate">{r.image}</p>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {r.ports.map(p => (
                    <span key={p.local} className="text-[11px] font-mono bg-gray-50 border border-gray-200 text-gray-600 rounded-full px-2 py-0.5">
                      localhost:{p.local} → {p.containerPort}
                    </span>
                  ))}
                  {r.pvc && <span className="text-[11px] font-mono bg-blue-50 border border-blue-200 text-blue-700 rounded-full px-2 py-0.5">{r.pvc.size} at {r.pvc.mountPath}</span>}
                </div>
                {(mine.warnings[r.id] ?? []).map(w => <p key={w} className="text-xs text-amber-700 mt-1.5">⚠ {w}</p>)}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {r.source?.url && (
                  <a href={r.source.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium">
                    <ExternalLink className="w-3 h-3" /> Docker Hub
                  </a>
                )}
                <CopyButton text="artemis" label="artemis" />
                <button onClick={() => remove(r.id)} className="p-1.5 rounded-md text-gray-400 hover:text-red-500 hover:bg-red-50" title="Remove recipe">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}

          {mine?.invalid.map(bad => (
            <div key={bad.file} className="border border-red-200 bg-red-50 rounded-xl p-4 text-xs">
              <p className="font-mono text-red-700">{bad.file}</p>
              <ul className="mt-1 text-red-600 list-disc list-inside">{bad.errors.map(e => <li key={e}>{e}</li>)}</ul>
            </div>
          ))}

          {mine && mine.recipes.length > 0 && (
            <p className="flex items-center gap-2 text-xs text-gray-500">
              <Terminal className="w-3.5 h-3.5" /> Launch with <code className="font-mono text-gray-700">artemis</code> → Custom, then <code className="font-mono text-gray-700">artemis connect</code> to forward ports.
            </p>
          )}
        </TabsContent>
      </Tabs>

      {adding && (
        <AddRecipeDialog
          result={adding}
          onClose={() => setAdding(null)}
          onSaved={(r) => { setAdding(null); setJustSaved(r.name); loadMine(); }}
        />
      )}
    </div>
  );
}
