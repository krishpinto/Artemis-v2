// GET /api/marketplace/inspect?ref=axllent/mailpit:latest
// Reads an image's exposed ports, volumes and digest from the Docker Hub
// registry and returns a draft recipe for the "Add recipe" form.
//
// Each call costs one anonymous Docker Hub pull, so the UI only calls it when
// the form opens or the tag changes. If inspection fails (rate limit, no Linux
// image) the draft still comes back, without ports, plus `inspectError`, so
// the user can fill ports in by hand.

import { NextResponse } from "next/server";
import { DockerHubError, formatImageRef, hubUrl, inspectImage, parseImageRef } from "@/lib/dockerhub.mjs";
import {
  RECIPE_SCHEMA_VERSION, loadRecipes, slugifyId, suggestLocalPort, titleFromId, usedLocalPorts,
} from "@/lib/recipes.mjs";
import { rejectNonLocal } from "@/lib/local-only";
import { errorResponse } from "@/lib/api-errors";

type Inspected = { digest: string | null; exposedPorts: { containerPort: number }[]; volumes: string[] };

export async function GET(req: Request) {
  const blocked = rejectNonLocal(req);
  if (blocked) return blocked;

  const ref = parseImageRef(new URL(req.url).searchParams.get("ref") ?? "");
  if (!ref || !ref.isDockerHub) {
    return NextResponse.json({ error: "ref must be a Docker Hub image, e.g. axllent/mailpit:latest" }, { status: 400 });
  }

  try {
    const image = formatImageRef(ref);

    let inspected: Inspected | null = null;
    let inspectError: string | null = null;
    try {
      inspected = await inspectImage(image);
    } catch (err) {
      if (!(err instanceof DockerHubError)) throw err;
      inspectError = err.message;
    }

    const id = slugifyId(ref.repository);
    const used = usedLocalPorts(loadRecipes().recipes.filter((r: { id: string }) => r.id !== id));
    const ports = (inspected?.exposedPorts ?? []).map(({ containerPort }) => {
      const local = suggestLocalPort(containerPort, used);
      used.add(local);
      return { name: `p${containerPort}`, containerPort, local };
    });
    const volume = inspected?.volumes[0];

    return NextResponse.json({
      inspectError,
      volumes: inspected?.volumes ?? [],
      draft: {
        schema: RECIPE_SCHEMA_VERSION,
        id,
        name: titleFromId(id),
        description: "",
        image,
        ...(inspected?.digest ? { digest: inspected.digest } : {}),
        source: { registry: "docker.io", repository: ref.repository, url: hubUrl(ref.repository) },
        ports,
        env: [],
        pvc: volume ? { size: "1Gi", mountPath: volume } : null,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
