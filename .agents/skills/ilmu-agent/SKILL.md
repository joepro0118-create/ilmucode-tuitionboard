---
name: ilmu-agent
description: >-
  Delegate coding, analysis, or review tasks to the ILMU coding agent (ilmu-glm-5.3)
  via the Claude Code CLI (`claude -p`). Use this skill when the user asks to
  use ILMU, ILMUcode, or `ilmu-glm-5.3` as an agent, second opinion, or worker
  in this workspace.
---

# ILMU Agent (via Claude Code CLI)

Claude Code CLI is configured in `~/.claude/settings.json` to route requests to
ILMU (`https://api.ilmu.ai/anthropic`, model `ilmu-glm-5.3`).

## Usage

### 1. Read-only / Q&A / Code Review (Safe Default)
Run `claude` in print/headless mode without edit permissions:

```powershell
claude -p "Your prompt here" --output-format text
```

### 2. Autonomous Coding / File Edits
When the user explicitly wants ILMU to edit files or run commands in the
workspace, pass `--permission-mode acceptEdits` (or `--allowedTools` as needed):

```powershell
claude -p "Your coding task here" --permission-mode acceptEdits --output-format text
```

### 3. Using the Fast Model (`ilmu-glm-5.3-flash`)
For quick, lightweight tasks:

```powershell
claude -p "Your prompt here" --model ilmu-glm-5.3-flash --output-format text
```

## Notes
- Do not hardcode or duplicate `ANTHROPIC_API_KEY` into workspace files; it is
  already stored in `~/.claude/settings.json`.
- Always run from the workspace root so ILMU has access to the project context.
