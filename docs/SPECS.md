# Specs

This page is under **Show all tools**.

1. Open **Work > Specs**. You need a project with builds set up in Projects first; the spec files are saved in that project's folder under `.kiro/specs/<name>/`.
2. Under **New spec**, pick the project, name the change in a few words, and choose a type: Feature (new), Bug (broken) or Quick (small, no design).
3. Describe the idea in plain words (what should change, and for whom), then press **Create**. A chat with the spec agent opens on the left.
4. Answer the agent in the chat, or click an answer on a question card on the right. Your click is saved and sent to the agent.
5. The agent writes `requirements.md` first. Read it in its tab, then press **Approve**, or tell the agent in the chat what to change.
6. It then writes `design.md` (skipped for Quick) and `tasks.md`. Approve each one. **Un-approve** sends a file back for changes.
7. When every file is approved, **Start building** turns on. It queues one build that follows `tasks.md`.
8. Press **Open the build in Projects** to watch it. Nothing is merged until you press Accept there.
9. **Archive** hides a spec from the list. **Remove from list** deletes the entry only. Either way the files stay in the project folder.
10. The files are plain Markdown, so you can also open the same spec folder in Kiro IDE or Kiro CLI.
