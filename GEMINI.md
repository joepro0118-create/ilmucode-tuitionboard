# Workspace Rules

## Mandatory Gemini Review After ILMU Execution

Whenever ILMU (`claude -p` / the `ilmu-agent` skill) executes a task—such as writing or editing files, running commands, or producing an implementation—you (Gemini) **must** verify its work before reporting completion to the user:

1. **Inspect Changes:** Check what ILMU created or modified (via `git status` / `git diff` or reading the affected files directly).
2. **Review Quality & Safety:** Verify correctness, edge cases, adherence to the user's request, and ensure no secrets or unintended changes were introduced.
3. **Run Checks:** Execute relevant tests, linters, typechecks, or smoke commands if applicable to confirm the changes actually work.
4. **Report First (Do Not Auto-Fix):** If you find any issues, bugs, or concerns, **do not** modify the files yourself—report the findings clearly to the user first (along with a summary of what ILMU did and what you checked) and wait for the user to decide what to do next.
