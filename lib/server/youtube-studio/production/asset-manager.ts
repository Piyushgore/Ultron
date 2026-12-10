import { execFile as execFileCb } from "node:child_process";
import { constants as fsConstants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveSafeArtifactPath } from "./storage";
import type {
  ExternalVisualAdapterConfig,
  ProductionScene,
  RenderPresetSpec,
} from "./types";

export const EXTERNAL_VISUAL_ADAPTER_DEFAULT: ExternalVisualAdapterConfig = {
  enabled: false,
  provider: "external_paid_adapter_disabled",
  estimatedCostPerUnitUsd: 0,
  requiresExplicitUserApproval: true,
};

export interface AssetManagerDeps {
  pythonPath?: string;
  scriptPath?: string;
  runSceneScript?: (args: {
    pythonPath: string;
    scriptPath: string;
    payloadJson: string;
    signal?: AbortSignal;
  }) => Promise<void>;
  env?: Record<string, string | undefined>;
}

function defaultRunSceneScript(args: {
  pythonPath: string;
  scriptPath: string;
  payloadJson: string;
  signal?: AbortSignal;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    execFileCb(
      args.pythonPath,
      [args.scriptPath, args.payloadJson],
      { timeout: 20_000, signal: args.signal },
      (error) => {
        if (error) reject(error);
        else resolve();
      }
    );
  });
}

export async function generateProceduralSceneAssets(params: {
  jobId: string;
  scenes: ProductionScene[];
  preset: RenderPresetSpec;
  signal?: AbortSignal;
  deps?: AssetManagerDeps;
}): Promise<ProductionScene[]> {
  const env = params.deps?.env ?? process.env;
  const pythonPath =
    params.deps?.pythonPath ??
    (env.ULTRON_PYTHON_BIN?.trim() ||
      path.join(os.homedir(), ".ultron-agent", "venv", "bin", "python"));
  const scriptPath =
    params.deps?.scriptPath ??
    path.join(
      process.cwd(),
      "lib",
      "server",
      "youtube-studio",
      "production",
      "render_scene.py"
    );
  const runScript = params.deps?.runSceneScript ?? defaultRunSceneScript;

  if (!params.deps?.runSceneScript) {
    await fs.access(pythonPath, fsConstants.X_OK).catch(() => {
      throw new Error("Local Python venv for procedural scene rendering is unavailable.");
    });
    await fs.access(scriptPath, fsConstants.R_OK).catch(() => {
      throw new Error("Procedural scene renderer script is missing.");
    });
  }

  const updated: ProductionScene[] = [];
  for (const scene of params.scenes) {
    if (params.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    const filename = `scene-${String(scene.index).padStart(2, "0")}.png`;
    const outputPath = resolveSafeArtifactPath(params.jobId, filename, env);
    const payloadJson = JSON.stringify({
      index: scene.index,
      title: scene.title,
      subtitle: scene.subtitleText,
      assetType: scene.assetType,
      width: params.preset.width,
      height: params.preset.height,
      outputPath,
    });

    await runScript({
      pythonPath,
      scriptPath,
      payloadJson,
      signal: params.signal,
    });

    updated.push({
      ...scene,
      visualAssetRef: filename,
    });
  }

  return updated;
}
