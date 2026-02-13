# AI Model Benchmark Script

Simple Bun script to benchmark LLM inference speed using opencode in non-interactive mode.

## Features

- **Pure inference timing** - Starts a server first to eliminate cold boot overhead
- **Parallel benchmarking** - All models run simultaneously
- **Sandboxed sessions** - Models cannot modify files or run commands (restrictive permissions)
- **Timestamped results** - Each run creates a new folder with model outputs and timing JSON
- **Auto-prompt prefix** - Instructs models to respond with text only (no tool usage)

## Setup

```bash
# Make sure you have bun installed
# https://bun.sh

# Ensure opencode is installed and you have the zen provider configured
opencode auth login

# (Optional) View available models
opencode models opencode
```

## Usage

```bash
bun run benchmark.ts                    # Interactive prompt
bun run benchmark.ts "your prompt"      # Pass prompt as argument
```

The script will:
1. Start an opencode server in the background (one-time warmup)
2. Create a restricted session for each model (no file edits allowed)
3. Run the prompt against all models in parallel
4. Create a timestamped folder: `./benchmark-results/2026-02-13_00-11-18/`
5. Save model outputs to `{model-name}.txt` files
6. Save timing data to `results.json`
7. Display sorted results

## Models

Currently benchmarking 3 models:

```typescript
const MODELS = [
  { name: "kimi-k2.5", id: "opencode/kimi-k2.5" },
  { name: "gpt-5.2-codex", id: "opencode/gpt-5.2-codex" },
  { name: "claude-opus-4.5", id: "opencode/claude-opus-4-5" },
];
```

Edit the `MODELS` array in `benchmark.ts` to customize. Use `opencode/<model-name>` format.

## Output Structure

Each run creates a new timestamped directory:

```
benchmark-results/
├── 2026-02-13_00-11-18/
│   ├── kimi-k2.5.txt          # Model response
│   ├── gpt-5.2-codex.txt      # Model response
│   ├── claude-opus-4.5.txt    # Model response
│   └── results.json             # Timing data & metadata
├── 2026-02-13_00-15-42/
│   └── ...
```

The `results.json` contains:
```json
{
  "timestamp": "2026-02-13T00:11:18.123Z",
  "prompt": "What is 2+2?",
  "models": [...],
  "results": [
    {
      "model": "gpt-5.2-codex",
      "durationMs": 2350,
      "durationSec": 2.35,
      "success": true,
      "outputFile": "gpt-5.2-codex.txt"
    },
    ...
  ]
}
```

## Example Output

```
🔄 Starting opencode server (this eliminates cold boot overhead)...
✅ Server ready at http://127.0.0.1:4096

🚀 Benchmarking 3 models...
Prompt: "What is 2+2?"

────────────────────────────────────────────────────────────
⏳ kimi-k2.5            sending request...
⏳ gpt-5.2-codex        sending request...
⏳ claude-opus-4.5      sending request...

============================================================
SUMMARY (sorted by speed) - Pure inference time
============================================================
✅ gpt-5.2-codex          2.35s
✅ claude-opus-4.5        3.89s
✅ kimi-k2.5              4.76s
============================================================

📁 Results saved to: /path/to/benchmark-results/2026-02-13_00-11-18
📊 Timing results: benchmark-results/2026-02-13_00-11-18/results.json

🛑 Stopping server...
```

## Git

Benchmark results are gitignored (`benchmark-results/` in `.gitignore`). Each run is preserved locally but won't be committed.

## How It Works

1. **Server warmup** - `opencode serve` starts once, eliminating MCP server cold boot
2. **Session creation** - Each model gets a sandboxed session via API with permissions denying `edit`, `bash`, `write`, `apply_patch`, and `question`
3. **Prompt injection** - Your prompt is prefixed with instructions to respond directly
4. **Parallel execution** - All models run simultaneously via `opencode run --attach`
5. **Timing** - Measured from request sent to response complete (pure inference)
