#!/usr/bin/env bun
/**
 * Simple benchmark script for testing model speed via opencode
 * 
 * This script starts an opencode server in the background to eliminate
 * cold boot overhead, then benchmarks model inference time only.
 * 
 * Sessions are created with restrictive permissions that prevent file
 * modifications - models can only provide text responses.
 * 
 * Usage:
 *   bun run benchmark.ts                    # Interactive prompt
 *   bun run benchmark.ts "your prompt"      # Pass prompt as argument
 */

import { spawn } from "child_process";
import { mkdir } from "fs/promises";
import path from "path";

// Models to benchmark - easily modify this array
// Use "opencode/model-name" format (run `opencode models opencode` to see available models)
const MODELS = [
  { name: "kimi-k2.5", id: "opencode/kimi-k2.5" },
  { name: "gpt-5.2-codex", id: "opencode/gpt-5.2-codex" },
  { name: "claude-opus-4.5", id: "opencode/claude-opus-4-5" },
];

// Base output directory - timestamped subdirectories will be created inside
const BASE_OUTPUT_DIR = "./benchmark-results";

// Generate timestamped directory name
function generateTimestampDir(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  const second = String(now.getSeconds()).padStart(2, "0");
  return `${year}-${month}-${day}_${hour}-${minute}-${second}`;
}

// Default timeout for each model (5 minutes)
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

// Server startup timeout
const SERVER_START_TIMEOUT_MS = 30000;

// Restrictive permissions to prevent file modifications
// The "edit" permission covers: edit, write, patch, multiedit
const RESTRICTIVE_PERMISSIONS = [
  { permission: "edit", action: "deny", pattern: "*" },      // Prevents file edits/writes/patches
  { permission: "bash", action: "deny", pattern: "*" },      // Prevents shell commands
  { permission: "write", action: "deny", pattern: "*" },     // Extra safety for write tool
  { permission: "apply_patch", action: "deny", pattern: "*" }, // Extra safety for patch tool
  { permission: "question", action: "deny", pattern: "*" },  // Prevents interactive questions
];

interface BenchmarkResult {
  model: string;
  modelId: string;
  durationMs: number;
  outputFile: string;
  success: boolean;
  error?: string;
}

async function startServer(): Promise<{ url: string; process: ReturnType<typeof spawn> }> {
  return new Promise((resolve, reject) => {
    const serverProc = spawn("opencode", ["serve", "--port", "0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let serverUrl: string | null = null;
    const timeoutId = setTimeout(() => {
      serverProc.kill();
      reject(new Error("Server failed to start within timeout"));
    }, SERVER_START_TIMEOUT_MS);

    serverProc.stdout.on("data", (data) => {
      const line = data.toString();
      const match = line.match(/listening on (http:\/\/[^\s]+)/);
      if (match) {
        serverUrl = match[1];
        clearTimeout(timeoutId);
        resolve({ url: serverUrl, process: serverProc });
      }
    });

    serverProc.on("error", (err) => {
      clearTimeout(timeoutId);
      reject(err);
    });

    serverProc.on("close", (code) => {
      if (!serverUrl) {
        clearTimeout(timeoutId);
        reject(new Error(`Server exited with code ${code}`));
      }
    });
  });
}

async function createRestrictedSession(serverUrl: string, title?: string): Promise<string> {
  const response = await fetch(`${serverUrl}/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: title || "Benchmark Session",
      permission: RESTRICTIVE_PERMISSIONS,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "Unknown error");
    throw new Error(`Failed to create session: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const data = await response.json();
  return data.id;
}

// Prefix injected before user prompt to guide model behavior
const PROMPT_PREFIX = `You are in benchmark/response-only mode. Simply answer the following question directly with text. Do NOT use any file editing tools, do NOT create files, do NOT run bash commands. Just provide a text response.\n\n`;

async function runBenchmark(
  prompt: string,
  model: { name: string; id: string },
  serverUrl: string,
  outputDir: string,
  onUpdate: (status: string) => void
): Promise<BenchmarkResult> {
  const outputFile = path.join(outputDir, `${model.name}.txt`);
  const startTime = Date.now();

  // Inject the prefix to guide model behavior
  const fullPrompt = PROMPT_PREFIX + prompt;

  return new Promise((resolve) => {
    onUpdate("creating session...");

    // First create a restricted session via API
    createRestrictedSession(serverUrl, `Benchmark: ${model.name}`)
      .then((sessionId) => {
        onUpdate("sending request...");

        // Use --attach with the specific session ID and restrictive permissions already set
        const proc = spawn(
          "opencode",
          ["run", "-m", model.id, "--attach", serverUrl, "--session", sessionId, fullPrompt],
          { stdio: ["ignore", "pipe", "pipe"] }
        );

        let outputText = "";
        let errorOutput = "";
        let finished = false;

        // Timeout handler
        const timeoutId = setTimeout(() => {
          if (!finished) {
            finished = true;
            proc.kill("SIGTERM");
            const durationMs = Date.now() - startTime;
            onUpdate(`timeout after ${(durationMs / 1000).toFixed(1)}s`);
            resolve({
              model: model.name,
              modelId: model.id,
              durationMs,
              outputFile,
              success: false,
              error: "Timeout - model took too long to respond",
            });
          }
        }, DEFAULT_TIMEOUT_MS);

        proc.stdout.on("data", (data) => {
          const chunk = data.toString();
          outputText += chunk;
          onUpdate("receiving response...");
        });

        proc.stderr.on("data", (data) => {
          errorOutput += data.toString();
        });

        proc.on("close", async (code) => {
          if (finished) return;
          finished = true;
          clearTimeout(timeoutId);

          const durationMs = Date.now() - startTime;
          const success = code === 0;

          await Bun.write(outputFile, outputText || "(no output)");

          const status = success
            ? `done in ${(durationMs / 1000).toFixed(2)}s`
            : `failed (code ${code})`;
          onUpdate(status);

          resolve({
            model: model.name,
            modelId: model.id,
            durationMs,
            outputFile,
            success,
            error: success ? undefined : errorOutput || `Exit code: ${code}`,
          });
        });

        proc.on("error", async (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(timeoutId);

          const durationMs = Date.now() - startTime;
          await Bun.write(outputFile, `Error: ${err.message}`);
          onUpdate(`error: ${err.message}`);

          resolve({
            model: model.name,
            modelId: model.id,
            durationMs,
            outputFile,
            success: false,
            error: err.message,
          });
        });
      })
      .catch((err) => {
        const durationMs = Date.now() - startTime;
        onUpdate(`session creation failed`);
        resolve({
          model: model.name,
          modelId: model.id,
          durationMs,
          outputFile,
          success: false,
          error: `Failed to create session: ${err.message}`,
        });
      });
  });
}

async function getPrompt(): Promise<string> {
  const args = process.argv.slice(2);
  if (args.length > 0 && !args[0].startsWith("--")) {
    return args.join(" ");
  }

  console.log("Enter your prompt (press Enter when done):");
  return new Promise((resolve) => {
    process.stdin.once("data", (data) => {
      resolve(data.toString().trim());
    });
  });
}

async function main() {
  const prompt = await getPrompt();

  if (!prompt) {
    console.error("No prompt provided. Exiting.");
    process.exit(1);
  }

  // Start server first to eliminate cold boot overhead
  console.log("🔄 Starting opencode server (this eliminates cold boot overhead)...");
  const server = await startServer();
  console.log(`✅ Server ready at ${server.url}\n`);

  // Create timestamped output directory
  const timestampDir = generateTimestampDir();
  const OUTPUT_DIR = path.join(BASE_OUTPUT_DIR, timestampDir);
  await mkdir(OUTPUT_DIR, { recursive: true });

  console.log(`🚀 Benchmarking ${MODELS.length} models...`);
  console.log(`Prompt: "${prompt}"`);
  console.log(`Timeout: ${DEFAULT_TIMEOUT_MS / 1000}s per model`);
  console.log(`Note: Models are sandboxed - cannot modify files\n`);
  console.log("─".repeat(60));

  // Track status of each model
  const statuses = new Map<string, string>();
  const results: BenchmarkResult[] = [];

  function printStatus() {
    for (let i = 0; i < MODELS.length; i++) {
      process.stdout.write("\x1b[A\r\x1b[K");
    }

    for (const model of MODELS) {
      const status = statuses.get(model.name) || "waiting...";
      const icon = status.includes("done")
        ? "✅"
        : status.includes("failed") || status.includes("error")
          ? "❌"
          : status.includes("timeout")
            ? "⏱️"
            : "⏳";
      console.log(`${icon} ${model.name.padEnd(20)} ${status}`);
    }
  }

  for (const model of MODELS) {
    statuses.set(model.name, "queued");
    console.log(`${model.name.padEnd(22)} queued`);
  }

  for (let i = 0; i < MODELS.length; i++) {
    process.stdout.write("\x1b[A");
  }

  // Run all benchmarks in parallel against the attached server
  const promises = MODELS.map(async (model) => {
    const result = await runBenchmark(prompt, model, server.url, OUTPUT_DIR, (status) => {
      statuses.set(model.name, status);
      printStatus();
    });
    results.push(result);
    return result;
  });

  await Promise.all(promises);

  for (let i = 0; i < MODELS.length; i++) {
    process.stdout.write("\n");
  }

  // Final summary
  console.log("\n" + "=".repeat(60));
  console.log("SUMMARY (sorted by speed) - Pure inference time");
  console.log("=".repeat(60));

  results.sort((a, b) => a.durationMs - b.durationMs);

  for (const result of results) {
    const durationSec = (result.durationMs / 1000).toFixed(2);
    const status = result.success ? "✅" : result.error?.includes("Timeout") ? "⏱️" : "❌";
    console.log(
      `${status} ${result.model.padEnd(20)} ${durationSec.padStart(6)}s`
    );
    if (result.error) {
      console.log(`   → ${result.error}`);
    }
  }

  console.log("=".repeat(60));
  console.log(`\n📁 Results saved to: ${path.resolve(OUTPUT_DIR)}\n`);

  // Save results summary to JSON file
  const resultsSummary = {
    timestamp: new Date().toISOString(),
    prompt: prompt,
    models: MODELS.map(m => ({ name: m.name, id: m.id })),
    results: results.map(r => ({
      model: r.model,
      modelId: r.modelId,
      durationMs: r.durationMs,
      durationSec: Number((r.durationMs / 1000).toFixed(2)),
      success: r.success,
      error: r.error,
      outputFile: path.basename(r.outputFile),
    })),
  };

  const resultsFile = path.join(OUTPUT_DIR, "results.json");
  await Bun.write(resultsFile, JSON.stringify(resultsSummary, null, 2));
  console.log(`📊 Timing results: ${resultsFile}`);

  // Cleanup: stop the server
  console.log("\n🛑 Stopping server...");
  server.process.kill();
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
