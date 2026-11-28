// GET /api/services
// Tries to connect to each service on its local port, built-ins and user recipes.
// Returns { id, name, status: 'online'|'offline', port, connectionString, custom? }[]
// The UI uses this to show green/red dots on the dashboard.

import { NextResponse } from "next/server";
import { connect } from "node:net";
import { Client as PgClient } from "pg";
import Redis from "ioredis";
import { MongoClient } from "mongodb";
import { loadRecipes } from "@/lib/recipes.mjs";

type RecipePort = { local: number; containerPort: number };
type SavedRecipe = { id: string; name: string; ports: RecipePort[]; connectionStrings: string[] };

const SERVICES = [
  {
    id: "postgres",
    name: "PostgreSQL",
    port: 5432,
    connectionString: "postgresql://postgres:artemis@localhost:5432/artemis",
  },
  {
    id: "redis",
    name: "Redis",
    port: 6379,
    connectionString: "redis://localhost:6379",
  },
  {
    id: "mongodb",
    name: "MongoDB",
    port: 27017,
    connectionString: "mongodb://artemis:artemis@localhost:27017/artemis",
  },
  {
    id: "grafana",
    name: "Grafana",
    port: 3000,
    connectionString: "http://localhost:3000",
  },
  {
    id: "minio",
    name: "MinIO",
    port: 9000,
    connectionString: "http://localhost:9000",
  },
  {
    id: "prometheus",
    name: "Prometheus",
    port: 9090,
    connectionString: "http://localhost:9090",
  },
];

// Try to connect to Postgres — resolves true if successful, false if not
async function checkPostgres(): Promise<boolean> {
  const client = new PgClient({
    host: "localhost", port: 5432,
    user: "postgres", password: "artemis", database: "artemis",
    connectionTimeoutMillis: 2000,
  });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function checkRedis(): Promise<boolean> {
  const redis = new Redis({ host: "localhost", port: 6379, lazyConnect: true, connectTimeout: 2000 });
  try {
    await redis.connect();
    await redis.quit();
    return true;
  } catch {
    return false;
  }
}

async function checkMongo(): Promise<boolean> {
  const client = new MongoClient("mongodb://artemis:artemis@localhost:27017/artemis?authSource=admin", {
    serverSelectionTimeoutMS: 2000,
  });
  try {
    await client.connect();
    await client.close();
    return true;
  } catch {
    return false;
  }
}

// For HTTP services (Grafana, MinIO, Prometheus) — just try a TCP connection via fetch
async function checkHttp(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${port}`, { signal: AbortSignal.timeout(2000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

// For user recipes (any image) — is something listening on the forwarded port?
function checkTcp(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

// Recipes saved via `artemis add` or the Marketplace page. A broken recipes
// folder must never take the dashboard down, so failures yield no recipes.
function savedRecipes(): SavedRecipe[] {
  try { return loadRecipes().recipes as SavedRecipe[]; } catch { return []; }
}

export async function GET() {
  const recipes = savedRecipes();

  // Run all checks in parallel
  const [[pgOk, redisOk, mongoOk, grafanaOk, minioOk, prometheusOk], recipeStatuses] = await Promise.all([
    Promise.all([
      checkPostgres(),
      checkRedis(),
      checkMongo(),
      checkHttp(3000),
      checkHttp(9000),
      checkHttp(9090),
    ]),
    Promise.all(recipes.map(r => checkTcp(r.ports[0].local))),
  ]);

  const statuses = [pgOk, redisOk, mongoOk, grafanaOk, minioOk, prometheusOk];

  const result = [
    ...SERVICES.map((svc, i) => ({
      ...svc,
      status: statuses[i] ? "online" : "offline",
    })),
    ...recipes.map((r, i) => ({
      id: r.id,
      name: r.name,
      port: r.ports[0].local,
      connectionString: r.connectionStrings[0],
      status: recipeStatuses[i] ? "online" : "offline",
      custom: true,
    })),
  ];

  return NextResponse.json(result);
}
