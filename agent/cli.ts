import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AgentHttpClient } from "./auth-client";
import { defaultStateDir, loadAgentConfig } from "./config";
import { formatPythonPipHint, resolvePythonInterpreter } from "./python-env";
import { UltronLocalAgent } from "./runner";
import { LocalStopLatch } from "./stop-state";

function checkDeps(): void {
  const checks: Array<{ name: string; ok: boolean; hint?: string }> = [];
  const py = resolvePythonInterpreter();

  try {
    require.resolve("playwright");
    checks.push({ name: "node:playwright", ok: true });
  } catch {
    checks.push({
      name: "node:playwright",
      ok: false,
      hint: "Run: npm install playwright",
    });
  }

  const pyModules: Array<{ mod: string; pkg: string }> = [
    { mod: "Xlib", pkg: "python-xlib" },
    { mod: "PIL", pkg: "pillow" },
    { mod: "pyautogui", pkg: "pyautogui" },
  ];

  for (const item of pyModules) {
    try {
      execFileSync(py.pythonBin, ["-c", `import ${item.mod}`], { stdio: "ignore" });
      checks.push({
        name: `python(${py.source}):${item.mod}`,
        ok: true,
      });
    } catch {
      checks.push({
        name: `python(${py.source}):${item.mod}`,
        ok: false,
        hint: formatPythonPipHint(item.pkg, py),
      });
    }
  }

  try {
    execFileSync("which", ["wmctrl"], { stdio: "ignore" });
    checks.push({ name: "system:wmctrl", ok: true });
  } catch {
    checks.push({
      name: "system:wmctrl",
      ok: false,
      hint: "sudo apt install -y wmctrl",
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: checks.every((c) => c.ok),
        pythonInterpreter: py.pythonBin,
        pythonSource: py.source,
        checks,
      },
      null,
      2
    )
  );
}

async function main(): Promise<void> {
  const cmd = (process.argv[2] || "status").toLowerCase();
  const stateDir = defaultStateDir();

  if (cmd === "check-deps") {
    checkDeps();
    return;
  }

  if (cmd === "status" || cmd === "health") {
    const statusPath = path.join(stateDir, "status.json");
    const stopPath = path.join(stateDir, "stop-state.json");
    const pidPath = path.join(stateDir, "agent.pid");
    const status = fs.existsSync(statusPath)
      ? JSON.parse(fs.readFileSync(statusPath, "utf8"))
      : null;
    const stopState = fs.existsSync(stopPath)
      ? JSON.parse(fs.readFileSync(stopPath, "utf8"))
      : { stopped: false };
    const pid = fs.existsSync(pidPath)
      ? Number(fs.readFileSync(pidPath, "utf8").trim())
      : null;
    let processAlive = false;
    if (pid && Number.isInteger(pid)) {
      try {
        process.kill(pid, 0);
        processAlive = true;
      } catch {
        processAlive = false;
      }
    }
    console.log(
      JSON.stringify(
        {
          ok: processAlive && !stopState.stopped,
          processAlive,
          pid,
          stopState,
          status,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "stop") {
    const stopPath = path.join(stateDir, "stop-state.json");
    const latch = new LocalStopLatch(stopPath);
    const reason = process.argv[3] || "CLI_EMERGENCY_STOP";
    const snap = latch.triggerStop({ reason, source: "cli" });

    // Also attempt cloud stop if config is available
    try {
      const cfg = loadAgentConfig();
      const client = new AgentHttpClient({
        backendUrl: cfg.backendUrl,
        token: cfg.agentToken,
        previousToken: cfg.agentTokenPrevious,
        vercelBypassSecret: cfg.vercelBypassSecret,
        timeoutMs: cfg.requestTimeoutMs,
      });
      const cloudRes = await client.triggerCloudStop(reason);
      if (cloudRes.data?.killConfirmed) {
        latch.markCloudConfirmed();
      }
    } catch {
      // Local stop remains active even without config or internet
    }

    const pidPath = path.join(stateDir, "agent.pid");
    if (fs.existsSync(pidPath)) {
      const pid = Number(fs.readFileSync(pidPath, "utf8").trim());
      if (pid && Number.isInteger(pid)) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    console.log(JSON.stringify({ ok: true, stopped: true, snap }, null, 2));
    return;
  }

  if (cmd === "reset") {
    const stopPath = path.join(stateDir, "stop-state.json");
    const latch = new LocalStopLatch(stopPath);
    const snap = latch.reset();
    console.log(JSON.stringify({ ok: true, reset: true, snap }, null, 2));
    return;
  }

  if (cmd === "start") {
    const config = loadAgentConfig();
    const agent = new UltronLocalAgent(config);
    const handleSignal = async () => {
      await agent.shutdown();
      process.exit(0);
    };
    process.on("SIGINT", handleSignal);
    process.on("SIGTERM", handleSignal);
    await agent.start();
    return;
  }

  console.error(
    "Usage: node .agent-dist/agent/cli.js <start|stop|reset|status|health|check-deps>"
  );
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
