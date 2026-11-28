# Artemis Marketplace

Status: accepted for v1.x. The first slice ships with the `feat/marketplace` PR.

Artemis ships eight hand-tuned services. Real projects need more: Mailpit,
Meilisearch, Keycloak, Kafka, a team's own image. The Marketplace lets anyone
turn **any Docker Hub image** into an Artemis service. You find it, save it as a
**recipe**, and deploy it through the same TUI, port-forwarding and Mission
Control flow as the built-ins.

> Docker Hub stores the images. Artemis recipes store how to run them locally.

This is the first concrete step towards the *recipe registry* described in
[architecture.md](./architecture.md#recipe-and-adapter-distinction). Recipes
are declarative data, and remote recipes are validated and pinned by digest.

## User flow

```text
artemis search mailpit           # find images on Docker Hub
artemis add axllent/mailpit      # inspect the image and save a recipe
artemis                          # pick it under "Custom" in the TUI and launch
artemis connect                  # port-forward built-ins and recipes alike
```

You can do the same from Mission Control (`artemis ui` → **Marketplace**):
search Docker Hub, open an image on hub.docker.com, add it as a recipe, and
manage *My recipes*. Mission Control never deploys anything itself. It shows the
CLI command to run, because the dashboard has no runtime access until the
control API exists.

## Recipes

A recipe is one JSON file in `~/.artemis/recipes/<id>.json`. Set `ARTEMIS_HOME`
to move the folder.

```json
{
  "schema": 1,
  "id": "mailpit",
  "name": "Mailpit",
  "description": "An email and SMTP testing tool with API for developers",
  "image": "axllent/mailpit:latest",
  "digest": "sha256:23a2ef85bc50853ab3093645d1d64679afd8887e89da5e48a88940c172591a4e",
  "source": {
    "registry": "docker.io",
    "repository": "axllent/mailpit",
    "url": "https://hub.docker.com/r/axllent/mailpit"
  },
  "ports": [
    { "name": "p1025", "containerPort": 1025, "local": 1025 },
    { "name": "p8025", "containerPort": 8025, "local": 8025 }
  ],
  "env": [],
  "pvc": null,
  "connectionStrings": ["localhost:1025", "http://localhost:8025"]
}
```

| Field | Meaning |
| --- | --- |
| `schema` | Recipe format version. Currently `1`. |
| `id` | DNS-1123 label, at most 40 characters. Becomes the K8s names `artemis-<id>`, `artemis-<id>-svc` and `artemis-<id>-pvc`. Cannot reuse a built-in id. |
| `image` | Image reference that is deployed. |
| `digest` | Index or manifest digest recorded when the recipe was created. Used to pin shared recipes. |
| `source` | Where the image came from, including a link back to Docker Hub. |
| `ports[]` | `containerPort` inside the pod, `local` on your machine through `artemis connect`. |
| `env[]`, `args[]` | Passed to the container. |
| `pvc` | `{ "size": "1Gi", "mountPath": "/data" }` or `null`. |
| `connectionStrings` | Shown after deploy, in `artemis status`, and in Mission Control. |

A recipe holds **data only**: no shell commands, hooks or scripts. Loading one
can never run code on your machine. It can only describe a container that you
choose to launch.

### How `artemis add` builds a recipe

1. Resolve the reference: `mailpit` → `docker.io/library/mailpit:latest`, and
   `axllent/mailpit:v1.21` stays as written.
2. Inspect the image **without Docker**. Request an anonymous pull token from
   `auth.docker.io`, fetch the manifest or index from `registry-1.docker.io`,
   pick the `linux/amd64` manifest (falling back to the first Linux entry), and
   read the image config blob.
3. `Config.ExposedPorts` becomes `ports`. The first `Config.Volumes` entry
   becomes a 1Gi PVC. The index digest is recorded as `digest`.
4. Local ports that would collide with a built-in service or another recipe
   move up by 10000. For example, an image exposing `3000` gets local `13000`,
   because Grafana owns `3000`.
5. The recipe is validated and written. `--port [local:]container` (the same
   order as `docker run -p`), `--env NAME=value`, `--volume /path`, `--id` and
   `--name` override anything detected; `--no-inspect` skips step 2.

Images on other registries (`ghcr.io`, `quay.io`) are accepted, but they are not
inspected yet. Pass `--port` for them.

### Rate limits

Docker Hub search and tag listing are not pull-limited. Each manifest `GET`
during inspection counts against Docker Hub's anonymous pull limit, currently
100 per hour per IP. Artemis inspects only when a recipe is created, never when
the TUI renders.

## Where the code lives

| Module | Role |
| --- | --- |
| `web/lib/recipes.mjs` | Recipe schema, validation, storage, and the reserved built-in ids and ports |
| `web/lib/dockerhub.mjs` | Docker Hub search, tags, links, and registry inspection |
| `web/lib/local-only.ts` | Rejects cross-site and non-localhost requests to the new routes |
| `src/services/registry.js` | `loadCatalog()`: built-ins plus valid user recipes |
| `src/services/forwards.js` | One port-forward map for built-ins and recipes |
| `web/app/marketplace/` | Mission Control Marketplace page |
| `web/app/api/marketplace/*`, `web/app/api/recipes` | Server routes for the page |
| `web/app/services/[id]/` | Generic page for any custom service |

The two shared modules live in `web/lib/` as dependency-free `.mjs` so that both
sides can use them: Next imports them directly, and esbuild bundles them into
`dist/cli.js`. The `.mjs` extension keeps them ESM even though `web/` has no
`"type": "module"`. `src/` is not shipped to npm and `turbopack.root` is pinned to
`web/`, so `web/lib/` is the one place both can reach. `build.js` fails the
build if the reserved built-in list drifts from `SERVICE_CATALOG`.

## Security model

- Recipes are data, never code (see above).
- `POST` and `DELETE /api/recipes` write to your home directory. They reject
  any request whose `Origin` is not the local Mission Control origin, any
  request that the browser marks `Sec-Fetch-Site: cross-site`, and any
  non-JSON body. Without this, any website you visit could plant a recipe
  that runs an arbitrary image.
- The dashboard cannot deploy. Launching is always an explicit CLI action.
- Every recipe keeps a link to its source on Docker Hub, so you can check the
  publisher, official status and pull count before running it.

## What comes next

These are not part of the first slice. They are listed so the format above
leaves room for them.

1. **Sharing.** `artemis recipes export <id>` already prints a recipe. Next is
   `artemis recipes import <file|url>`, which shows what will run, asks for
   confirmation, and deploys `image@digest` so a shared recipe runs exactly
   the bytes its author tested.
2. **Stacks.** Named bundles of recipes and built-ins, for example "SaaS
   starter: Postgres + Redis + Mailpit + MinIO". These map onto `artemis.yml`
   from the roadmap's Phase 1.
3. **Community index.** A public GitHub repository (`artemis-recipes`) with an
   `index.json`. New recipes arrive by pull request and are validated by CI
   with the same `validateRecipe()`. The model is Homebrew taps and Helm chart
   repos: it is cheap to run, reviewable, and forkable.
4. **Artemis Hub.** A hosted site that renders the index with one page per
   recipe and per stack, a copy-paste `npx artemis-cli add …` line, and a
   link to Docker Hub for every image.
5. **Teams.** Private recipe indexes, verified publishers, and shared team
   stacks.

## Non-goals

- Artemis does not host, mirror or push images. Docker Hub (or any registry)
  stays the source of images.
- Recipes do not run build steps or arbitrary commands.
- The marketplace does not replace hand-tuned built-ins. Services that need
  deep data tooling (schema browsers, key explorers) still get first-class
  adapters.
