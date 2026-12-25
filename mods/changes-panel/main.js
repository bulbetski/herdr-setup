// Changes (Herdr redesign, picked 2026-12-21): GitHub Desktop + GitLab for the focused space's repos.
// props.part "side": branch bar with one sync button and Push, tabs Изменения / Коммиты / MR / Ревью (side.js).
// props.part "main" (variant ia-n3, the only part in the layout now): one space's repo full width in the centre, opened
// by the branch chip on a row in Spaces (shared `changes.target`): header with branch, unpushed, files, MR and Push,
// the changed files as a foldable tree like GitLab's, the picked file's diff with the MR's threads, a commit selector (center.js).
// Git runs on the space's machine; GitLab and GitHub are read through glab and gh there (helper.py). Writes happen
// only on a click: Push (never forced), «Подтянуть main» (the task's executor, or fetch + rebase after a confirm),
// re-run a pipeline, a thread handed to the agent.
import { View } from "gpui-kit";
import { props, checking } from "herdr";
import { Side } from "./side.js";
import { Center } from "./center.js";

export default class ChangesPanel extends View {
  init(_props, cx) {
    this.part = props()?.part === "main" ? new Center(cx) : new Side(cx, checking());
  }
  render(cx) { return this.part.render(cx); }
}
