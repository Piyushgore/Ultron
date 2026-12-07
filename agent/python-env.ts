import fs from "node:fs";
import path from "node:path";
import { defaultStateDir } from "./config";

export interface ResolvedPythonInterpreter {
  pythonBin: string;
  source: "env" | "venv" | "system";
}

export function resolvePythonInterpreter(options?: {
  env?: Record<string, string | undefined>;
  stateDir?: string;
  existsFn?: (filePath: string) => boolean;
}): ResolvedPythonInterpreter {
  const env = options?.env ?? process.env;
  const exists = options?.existsFn ?? ((p: string) => fs.existsSync(p));

  const envBin = env.ULTRON_PYTHON_BIN?.trim();
  if (envBin) {
    return {
      pythonBin: envBin,
      source: "env",
    };
  }

  const baseStateDir = options?.stateDir || defaultStateDir();
  const venvPython = path.join(baseStateDir, "venv", "bin", "python");
  if (exists(venvPython)) {
    return {
      pythonBin: venvPython,
      source: "venv",
    };
  }

  const venvPython3 = path.join(baseStateDir, "venv", "bin", "python3");
  if (exists(venvPython3)) {
    return {
      pythonBin: venvPython3,
      source: "venv",
    };
  }

  return {
    pythonBin: "python3",
    source: "system",
  };
}

export function formatPythonPipHint(
  pkg: string,
  resolved: ResolvedPythonInterpreter
): string {
  return `${resolved.pythonBin} -m pip install ${pkg}`;
}
