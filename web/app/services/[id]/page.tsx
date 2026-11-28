"use client";

// /services/[id] — Generic page for a user recipe (any Docker Hub image).
// Built-in services keep their dedicated explorers (/postgres, /redis, …);
// recipes get connection strings, ports, the Docker Hub link and status.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Boxes, Check, Copy, ExternalLink, Terminal } from "lucide-react";

type Recipe = {
  id: string; name: string; description: string; image: string; digest?: string;
  source?: { repository: string; url?: string };
  ports: { containerPort: number; local: number }[];
  pvc: { size: string; mountPath: string } | null;
  connectionStrings: string[];
};

function Copyable({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="text-xs text-gray-700 bg-gray-50 border border-gray-200 px-2 py-1.5 rounded-lg flex-1 truncate font-mono">{text}</code>
      <button
        onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
        className="h-7 w-7 shrink-0 flex items-center justify-center rounded-lg border border-gray-200 bg-white hover:bg-gray-50"
        title="Copy"
      >
        {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5 text-gray-400" />}
      </button>
      {text.startsWith("http") && (
        <a href={text} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium shrink-0">
          <ExternalLink className="w-3 h-3" /> Open
        </a>
      )}
    </div>
  );
}

export default function CustomServicePage() {
  const { id } = useParams<{ id: string }>();
  const [recipe, setRecipe] = useState<Recipe | null | undefined>(undefined);
  const [online, setOnline] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/recipes")
      .then(r => r.json())
      .then(data => setRecipe((data.recipes as Recipe[] | undefined)?.find(r => r.id === id) ?? null))
      .catch(() => setRecipe(null));
    fetch("/api/services")
      .then(r => r.json())
      .then(data => setOnline(Array.isArray(data) ? data.some((s: { id: string; status: string }) => s.id === id && s.status === "online") : false))
      .catch(() => setOnline(false));
  }, [id]);

  if (recipe === undefined) return <div className="p-8 text-sm text-gray-400">Loading…</div>;

  if (recipe === null) {
    return (
      <div className="p-8 space-y-2">
        <h1 className="text-xl font-bold text-gray-900">No recipe named “{id}”</h1>
        <p className="text-sm text-gray-500">It may have been removed. See your recipes in the <Link href="/marketplace" className="text-blue-600 hover:underline">Marketplace</Link>.</p>
      </div>
    );
  }

  return (
    <div className="p-8 max-w-3xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><Boxes className="w-6 h-6 text-blue-600" /> {recipe.name}</h1>
          {recipe.description && <p className="text-sm text-gray-500 mt-1">{recipe.description}</p>}
        </div>
        {online !== null && (
          <span className={online
            ? "shrink-0 bg-green-50 text-green-700 border border-green-200 text-xs px-2 py-0.5 rounded-full font-medium"
            : "shrink-0 bg-red-50 text-red-600 border border-red-200 text-xs px-2 py-0.5 rounded-full font-medium"}>
            {online ? "online" : "offline"}
          </span>
        )}
      </div>

      <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-3">
        <h2 className="text-sm font-semibold text-gray-900">Connect</h2>
        {recipe.connectionStrings.map(cs => <Copyable key={cs} text={cs} />)}
        {online === false && (
          <p className="flex items-center gap-2 text-xs text-gray-500 pt-1">
            <Terminal className="w-3.5 h-3.5" /> Not reachable. Launch it with <code className="font-mono text-gray-700">artemis</code> → Custom, then run <code className="font-mono text-gray-700">artemis connect</code>.
          </p>
        )}
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-gray-900 mb-3">Details</h2>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-xs">
          <dt className="text-gray-400">Image</dt><dd className="font-mono text-gray-700 break-all">{recipe.image}</dd>
          {recipe.digest && (<><dt className="text-gray-400">Digest</dt><dd className="font-mono text-gray-700 break-all">{recipe.digest}</dd></>)}
          <dt className="text-gray-400">Ports</dt>
          <dd className="font-mono text-gray-700">{recipe.ports.map(p => `localhost:${p.local} → ${p.containerPort}`).join(",  ")}</dd>
          <dt className="text-gray-400">Storage</dt>
          <dd className="font-mono text-gray-700">{recipe.pvc ? `${recipe.pvc.size} at ${recipe.pvc.mountPath}` : "none (data is lost when the pod restarts)"}</dd>
          <dt className="text-gray-400">Kubernetes</dt><dd className="font-mono text-gray-700">artemis-{recipe.id}, artemis-{recipe.id}-svc</dd>
        </dl>
        {recipe.source?.url && (
          <a href={recipe.source.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium mt-4">
            <ExternalLink className="w-3 h-3" /> View {recipe.source.repository} on Docker Hub
          </a>
        )}
      </section>
    </div>
  );
}
