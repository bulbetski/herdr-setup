# The Changes panel's reader, run on the space's machine (python3 -c <this> <cmd> <json>); prints JSON.
# state: the repos of a folder (a task's worktrees from its meta.json, else the git repo it is in): branch, ahead/behind
#        the base, what is unpushed, the working tree and the files and commits the branch has against the base.
# mr:    the merge request of a branch (GitLab through glab, GitHub through gh), read only: pipeline, approvals, threads.
# review: open MRs where the person is a reviewer, and the person's own open ones.
# retry: re-run a failed pipeline (the one write here, only on the owner's click).
import json, os, re, shutil, subprocess, sys, time, urllib.parse

HOME = os.path.expanduser("~")
READ = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotepath=false"]
BOT = re.compile(r"(^project_\d+_bot|_bot_|bot$|\[bot\]$|^ghost$)", re.I)


def git(wt, *a, timeout=60):
    try:
        p = subprocess.run(READ + list(a), cwd=wt, capture_output=True, text=True, timeout=timeout, errors="replace")
        return p.returncode, p.stdout, p.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, "", str(e)


def out(wt, *a):
    c, o, _ = git(wt, *a)
    return o.strip() if c == 0 else ""


def tool(name):
    for p in (shutil.which(name), os.path.join(HOME, ".local/bin", name), "/opt/homebrew/bin/" + name, "/usr/local/bin/" + name, "/usr/bin/" + name):
        if p and os.path.exists(p):
            return p
    return None


def parse_remote(url):
    m = re.match(r"^(?:[\w+.-]+://)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?/?$", url or "")
    return (m.group(1).lower(), m.group(2)) if m else (None, None)


def provider(host):
    return "github" if host and "github" in host else "gitlab" if host else None


def find_task(cwd):
    d = os.path.abspath(cwd)
    while d and d != "/" and d != HOME:
        f = os.path.join(d, "meta.json")
        if os.path.isfile(f):
            try:
                with open(f) as h:
                    m = json.load(h)
                if isinstance(m, dict) and isinstance(m.get("repos"), list):
                    return d, m
            except (OSError, ValueError):
                pass
        d = os.path.dirname(d)
    return None, None


def base_of(wt):
    ref = out(wt, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    if ref.startswith("origin/"):
        return ref[7:]
    for b in ("main", "master"):
        if git(wt, "rev-parse", "--verify", "--quiet", "origin/" + b)[0] == 0:
            return b
    return "main"


def numstat(text):
    """`git diff --numstat -z --no-renames` as {path: (added, deleted, binary)}."""
    res = {}
    for e in text.split("\0"):
        parts = e.split("\t", 2)
        if len(parts) == 3:
            a, d, p = parts
            res[p] = (int(a) if a.isdigit() else 0, int(d) if d.isdigit() else 0, a == "-")
    return res


def repo_state(r):
    wt = r["wt"]
    s = {"name": r["name"], "wt": wt}
    if not os.path.isdir(wt) or git(wt, "rev-parse", "--git-dir")[0] != 0:
        s["missing"] = True
        return s
    base = r.get("base") or base_of(wt)
    ob = "origin/" + base
    s["base"] = base
    s["branch"] = out(wt, "branch", "--show-current")
    s["head"] = out(wt, "rev-parse", "--short", "HEAD")
    url = out(wt, "remote", "get-url", "origin")
    host, project = parse_remote(url)
    s["host"], s["project"] = r.get("host") or host, r.get("project") or project
    s["provider"] = provider(s["host"])
    has_ob = git(wt, "rev-parse", "--verify", "--quiet", ob)[0] == 0
    s["has_base"] = has_ob
    s["ahead"] = s["behind"] = 0
    mb = ""
    if has_ob:
        lr = out(wt, "rev-list", "--left-right", "--count", ob + "...HEAD").split()
        if len(lr) == 2:
            s["behind"], s["ahead"] = int(lr[0]), int(lr[1])
        mb = out(wt, "merge-base", "HEAD", ob)
    s["mb"] = mb
    up = out(wt, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
    s["upstream"] = up or None
    if up:
        s["unpushed"] = int(out(wt, "rev-list", "--count", up + "..HEAD") or 0)
        s["remote_only"] = int(out(wt, "rev-list", "--count", "HEAD.." + up) or 0)
    else:
        s["unpushed"] = int(out(wt, "rev-list", "--count", "HEAD", "--not", "--remotes") or 0) if s["branch"] else 0
        s["remote_only"] = 0
    fh = out(wt, "rev-parse", "--git-path", "FETCH_HEAD")
    try:
        s["fetched_at"] = int(os.path.getmtime(os.path.join(wt, fh)) * 1000) if fh else 0
    except OSError:
        s["fetched_at"] = 0
    # The working tree: what is not committed yet.
    c, st, _ = git(wt, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames")
    work = []
    if c == 0:
        ns = numstat(git(wt, "diff", "HEAD", "--numstat", "-z", "--no-renames")[1])
        for e in [x for x in st.split("\0") if x][:500]:
            xy, path = e[:2], e[3:]
            a, d, binary = ns.get(path, (0, 0, False))
            kind = "U" if ("U" in xy or xy in ("AA", "DD")) else "?" if xy == "??" else "D" if "D" in xy else "A" if "A" in xy else "M"
            work.append({"path": path, "st": kind, "a": a, "d": d, "bin": binary, "staged": xy[0] not in (" ", "?")})
    s["work"] = work
    # The branch against its base: files and commits.
    files, commits, behind_list = [], [], []
    if mb:
        ns = numstat(git(wt, "diff", "--numstat", "-z", "--no-renames", mb, "HEAD")[1])
        kinds = {}
        parts = git(wt, "diff", "--name-status", "-z", "--no-renames", mb, "HEAD")[1].split("\0")
        for i in range(0, len(parts) - 1, 2):
            kinds[parts[i + 1]] = parts[i][:1]
        for p, (a, d, binary) in ns.items():
            files.append({"path": p, "st": kinds.get(p, "M"), "a": a, "d": d, "bin": binary})
        log = git(wt, "log", "-n", "200", "--shortstat", "--format=%x1e%h%x1f%H%x1f%an%x1f%at%x1f%s", ob + "..HEAD")[1]
        for chunk in log.split("\x1e")[1:]:
            head, _, rest = chunk.partition("\n")
            h = head.split("\x1f")
            if len(h) < 5:
                continue
            m = re.search(r"(\d+) files? changed", rest)
            commits.append({"h": h[0], "sha": h[1], "who": h[2], "at": int(h[3]) * 1000, "s": h[4], "files": int(m.group(1)) if m else 0})
        if s["behind"]:
            for line in out(wt, "log", "-n", "30", "--format=%h%x1f%an%x1f%at%x1f%s", "HEAD.." + ob).splitlines():
                h = line.split("\x1f")
                if len(h) == 4:
                    behind_list.append({"h": h[0], "who": h[1], "at": int(h[2]) * 1000, "s": h[3]})
    s["files"] = sorted(files, key=lambda f: f["path"])
    # Everything the branch and the working copy change together: the merge-base (HEAD without one) against the
    # files on disk, the untracked ones with their line counts. This is what Changes shows by default.
    every = []
    ref = mb or ("HEAD" if s["head"] else "")
    if ref:
        ns = numstat(git(wt, "diff", "--numstat", "-z", "--no-renames", ref)[1])
        kinds = {}
        parts = git(wt, "diff", "--name-status", "-z", "--no-renames", ref)[1].split("\0")
        for i in range(0, len(parts) - 1, 2):
            kinds[parts[i + 1]] = parts[i][:1]
        for p, (a, d, binary) in ns.items():
            every.append({"path": p, "st": kinds.get(p, "M"), "a": a, "d": d, "bin": binary})
    for w in work:
        if w["st"] != "?":
            continue
        n, binary = 0, False
        try:
            f = os.path.join(wt, w["path"])
            if os.path.getsize(f) <= 1 << 20:
                with open(f, "rb") as h:
                    body = h.read()
                binary = b"\0" in body
                n = 0 if binary else body.count(b"\n") + (0 if body.endswith(b"\n") or not body else 1)
        except OSError:
            pass
        every.append({"path": w["path"], "st": "?", "a": n, "d": 0, "bin": binary})
    s["all"] = sorted(every, key=lambda f: f["path"])
    s["commits"] = commits
    s["behind_list"] = behind_list
    return s


def cmd_state(a):
    cwd = a.get("cwd") or HOME
    if not os.path.isdir(cwd):
        cwd = HOME
    d, meta = find_task(cwd)
    res = {"cwd": cwd, "task": None, "repos": []}
    if meta:
        res["task"] = {k: meta.get(k) for k in ("key", "title", "dir", "ns", "branch", "url")}
        res["task"]["dir"] = res["task"]["dir"] or d
        try:
            with open(os.path.join(d, "team.json")) as h:
                team = json.load(h)
            res["executor"] = (team.get("impl") or {}).get("address")
        except (OSError, ValueError):
            res["executor"] = None
        repos = [x for x in meta["repos"] if x.get("wt")]
        # The repo the focused terminal is in goes first.
        repos.sort(key=lambda x: 0 if (cwd + "/").startswith(x["wt"].rstrip("/") + "/") else 1)
        for r in repos:
            res["repos"].append(repo_state({"name": r.get("name") or os.path.basename(r["wt"]), "wt": r["wt"], "base": r.get("base"),
                                            "host": r.get("host"), "project": r.get("project")}))
        return res
    c, top, _ = git(cwd, "rev-parse", "--show-toplevel")
    if c == 0 and top.strip():
        top = top.strip()
        res["repos"].append(repo_state({"name": os.path.basename(top), "wt": top}))
    return res


# ---- GitLab and GitHub, read only ----

def gl(host, path, method=None):
    glab = tool("glab")
    if not glab:
        raise ValueError("glab не установлен")
    args = [glab, "api", "--hostname", host] + (["-X", method] if method else []) + [path]
    p = subprocess.run(args, capture_output=True, text=True, timeout=40)
    if p.returncode != 0:
        raise ValueError((p.stderr or p.stdout).strip().splitlines()[-1][:200] if (p.stderr or p.stdout).strip() else "glab: exit %d" % p.returncode)
    return json.loads(p.stdout or "null")


def gh(args, host=None):
    ghp = tool("gh")
    if not ghp:
        raise ValueError("gh не установлен")
    env = dict(os.environ)
    if host and host != "github.com":
        env["GH_HOST"] = host
    p = subprocess.run([ghp] + args, capture_output=True, text=True, timeout=40, env=env)
    if p.returncode != 0:
        raise ValueError((p.stderr or p.stdout).strip()[:200])
    return json.loads(p.stdout or "null")


def short_ref(full, iid, sep="!"):
    proj = (full or "").split(sep)[0]
    return "%s%s%s" % (proj.split("/")[-1], sep, iid)


def gl_threads(host, enc, iid, me):
    ds = []
    for page in (1, 2, 3):
        part = gl(host, "projects/%s/merge_requests/%s/discussions?per_page=100&page=%d" % (enc, iid, page)) or []
        ds += part
        if len(part) < 100:
            break
    out = []
    for x in ds:
        notes = [n for n in x.get("notes") or [] if not n.get("system")]
        if not notes or not notes[0].get("resolvable"):
            continue
        first = notes[0]
        pos = first.get("position") or {}
        who = (first.get("author") or {}).get("username") or ""
        resolved = all(n.get("resolved") for n in notes if n.get("resolvable"))
        out.append({"id": x.get("id"), "note": first.get("id"), "who": who, "bot": bool(BOT.search(who)), "resolved": resolved,
                    "path": pos.get("new_path") or pos.get("old_path"), "line": pos.get("new_line"), "old_line": pos.get("old_line"),
                    "replied": (notes[-1].get("author") or {}).get("username") == me and len(notes) > 1,
                    "notes": [{"who": (n.get("author") or {}).get("username") or "", "at": n.get("created_at"), "body": (n.get("body") or "")[:3000]} for n in notes[:12]]})
    return out


def cmd_mr(a):
    host, project, branch = a.get("host"), a.get("project"), a.get("branch")
    if not (host and project and branch):
        return {"mr": None}
    if provider(host) == "github":
        return {"mr": gh_mr(host, project, branch)}
    enc = urllib.parse.quote(project, safe="")
    me = (gl(host, "user") or {}).get("username")
    mrs = gl(host, "projects/%s/merge_requests?source_branch=%s&state=all&per_page=5&order_by=updated_at" % (enc, urllib.parse.quote(branch, safe=""))) or []
    mr = next((x for x in mrs if x.get("state") == "opened"), None) or next((x for x in mrs if x.get("state") != "closed"), mrs[0] if mrs else None)
    if not mr:
        return {"mr": None, "me": me}
    iid = mr["iid"]
    full = gl(host, "projects/%s/merge_requests/%s" % (enc, iid)) or mr
    res = {"provider": "gitlab", "host": host, "project": project, "iid": iid, "id": "!%s" % iid, "ref": short_ref(project, iid),
           "title": full.get("title"), "url": full.get("web_url"), "state": {"opened": "open"}.get(full.get("state"), full.get("state")),
           "created": full.get("created_at"), "author": (full.get("author") or {}).get("username"), "target": full.get("target_branch"),
           "source": full.get("source_branch"), "draft": bool(full.get("draft") or full.get("work_in_progress")),
           "merge_status": full.get("detailed_merge_status"), "conflicts": bool(full.get("has_conflicts")),
           "reviewers": [x.get("username") for x in full.get("reviewers") or []], "me": me}
    p = full.get("head_pipeline") or full.get("pipeline")
    if p:
        res["pipeline"] = {"id": p.get("id"), "status": p.get("status"), "url": p.get("web_url"), "at": p.get("updated_at")}
        if p.get("status") in ("failed", "canceled"):
            try:
                jobs = gl(host, "projects/%s/pipelines/%s/jobs?scope[]=failed&per_page=20" % (enc, p["id"])) or []
                res["pipeline"]["failed"] = sorted(set(j.get("name") for j in jobs if j.get("name")))[:6]
            except ValueError:
                pass
    try:
        ap = gl(host, "projects/%s/merge_requests/%s/approvals" % (enc, iid)) or {}
        res["approvals"] = {"by": [(x.get("user") or {}).get("username") for x in ap.get("approved_by") or []],
                            "required": ap.get("approvals_required") or 0, "left": ap.get("approvals_left") or 0, "approved": bool(ap.get("approved"))}
    except ValueError as e:
        res["approvals_error"] = str(e)
    try:
        res["threads"] = gl_threads(host, enc, iid, me)
    except ValueError as e:
        res["threads"], res["threads_error"] = [], str(e)
    return {"mr": res}


def gh_mr(host, project, branch):
    prs = gh(["pr", "list", "-R", project, "--head", branch, "--state", "all", "--limit", "5", "--json",
              "number,title,url,state,createdAt,author,reviewDecision,statusCheckRollup,latestReviews,reviewRequests,baseRefName,headRefName,mergeable,isDraft"], host)
    pr = next((x for x in prs if x.get("state") == "OPEN"), None) or (prs[0] if prs else None)
    if not pr:
        return None
    n = pr["number"]
    res = {"provider": "github", "host": host, "project": project, "iid": n, "id": "#%s" % n, "ref": "%s#%s" % (project.split("/")[-1], n),
           "title": pr.get("title"), "url": pr.get("url"), "state": pr["state"].lower(), "created": pr.get("createdAt"),
           "author": (pr.get("author") or {}).get("login"), "target": pr.get("baseRefName"), "source": pr.get("headRefName"),
           "draft": bool(pr.get("isDraft")), "merge_status": "conflict" if pr.get("mergeable") == "CONFLICTING" else (pr.get("reviewDecision") or "").lower(),
           "conflicts": pr.get("mergeable") == "CONFLICTING",
           "reviewers": [x.get("login") for x in pr.get("reviewRequests") or [] if isinstance(x, dict) and x.get("login")]}
    checks = pr.get("statusCheckRollup") or []
    concl = [(c.get("conclusion") or c.get("state") or "").upper() for c in checks]
    stat = [(c.get("status") or "").upper() for c in checks]
    if checks:
        failed = [c for c, k in zip(checks, concl) if k in ("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED")]
        running = any(s in ("IN_PROGRESS", "QUEUED", "PENDING", "WAITING") for s in stat) or any(k == "PENDING" for k in concl)
        runs = sorted(set(m.group(1) for c in failed for m in [re.search(r"/actions/runs/(\d+)", c.get("detailsUrl") or "")] if m))
        res["pipeline"] = {"status": "failed" if failed else "running" if running else "success", "url": pr.get("url") + "/checks",
                           "failed": [c.get("name") or c.get("context") for c in failed][:6], "runs": runs}
    revs = pr.get("latestReviews") or []
    res["approvals"] = {"by": [r.get("author", {}).get("login") for r in revs if r.get("state") == "APPROVED"], "required": 0, "left": 0,
                        "approved": pr.get("reviewDecision") == "APPROVED"}
    owner, _, name = project.partition("/")
    q = ("query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{"
         "id isResolved path line originalLine comments(first:12){nodes{databaseId author{login} body createdAt url}}}}}}}")
    try:
        d = gh(["api", "graphql", "-f", "query=" + q, "-F", "o=" + owner, "-F", "r=" + name, "-F", "n=%d" % n], host)
        nodes = (((d.get("data") or {}).get("repository") or {}).get("pullRequest") or {}).get("reviewThreads", {}).get("nodes") or []
        me = (gh(["api", "user"], host) or {}).get("login")
        res["me"] = me
        ths = []
        for t in nodes:
            cs = (t.get("comments") or {}).get("nodes") or []
            if not cs:
                continue
            who = (cs[0].get("author") or {}).get("login") or ""
            ths.append({"id": t.get("id"), "note": cs[0].get("databaseId"), "url": cs[0].get("url"), "who": who, "bot": bool(BOT.search(who)),
                        "resolved": bool(t.get("isResolved")), "path": t.get("path"), "line": t.get("line") or t.get("originalLine"),
                        "replied": (cs[-1].get("author") or {}).get("login") == me and len(cs) > 1,
                        "notes": [{"who": (c.get("author") or {}).get("login") or "", "at": c.get("createdAt"), "body": (c.get("body") or "")[:3000]} for c in cs]})
        res["threads"] = ths
    except ValueError as e:
        res["threads"], res["threads_error"] = [], str(e)
    return res


def cmd_review(a):
    res = {"review": [], "mine": [], "errors": []}
    for h in a.get("hosts") or []:
        host = h.get("host")
        try:
            if provider(host) == "github":
                for kind, flag in (("review", "--review-requested=@me"), ("mine", "--author=@me")):
                    for x in gh(["search", "prs", flag, "--state=open", "--limit", "50", "--json", "number,title,url,repository,author,createdAt,updatedAt,isDraft"], host) or []:
                        repo = (x.get("repository") or {}).get("nameWithOwner") or ""
                        res[kind].append({"host": host, "provider": "github", "project": repo, "iid": x["number"], "ref": "%s#%s" % (repo.split("/")[-1], x["number"]),
                                          "title": x.get("title"), "url": x.get("url"), "author": (x.get("author") or {}).get("login"),
                                          "created": x.get("createdAt"), "updated": x.get("updatedAt"), "draft": x.get("isDraft"), "status": None})
                continue
            me = (gl(host, "user") or {}).get("username")
            if not me:
                continue
            for kind, q in (("review", "reviewer_username"), ("mine", "author_username")):
                for x in gl(host, "merge_requests?scope=all&state=opened&%s=%s&per_page=50&order_by=updated_at" % (q, urllib.parse.quote(me))) or []:
                    author = (x.get("author") or {}).get("username")
                    if kind == "review" and author == me:
                        continue
                    full = (x.get("references") or {}).get("full") or ""
                    res[kind].append({"host": host, "provider": "gitlab", "project": full.split("!")[0], "iid": x["iid"], "ref": short_ref(full, x["iid"]),
                                      "title": x.get("title"), "url": x.get("web_url"), "author": author, "created": x.get("created_at"),
                                      "updated": x.get("updated_at"), "draft": bool(x.get("draft")), "conflicts": bool(x.get("has_conflicts")),
                                      "status": x.get("detailed_merge_status"), "notes": x.get("user_notes_count") or 0,
                                      "source": x.get("source_branch"), "target": x.get("target_branch")})
        except (ValueError, OSError, subprocess.TimeoutExpired) as e:
            res["errors"].append("%s: %s" % (host, str(e)[:160]))
    return res


def cmd_retry(a):
    host, project = a["host"], a["project"]
    if provider(host) == "github":
        done = []
        for run in a.get("runs") or []:
            ghp = tool("gh")
            env = dict(os.environ, **({"GH_HOST": host} if host != "github.com" else {}))
            p = subprocess.run([ghp, "run", "rerun", str(run), "--failed", "-R", project], capture_output=True, text=True, timeout=60, env=env)
            if p.returncode != 0:
                raise ValueError((p.stderr or p.stdout).strip()[:200])
            done.append(run)
        return {"ok": True, "runs": done}
    p = gl(host, "projects/%s/pipelines/%s/retry" % (urllib.parse.quote(project, safe=""), a["pipeline"]), method="POST") or {}
    return {"ok": True, "status": p.get("status"), "url": p.get("web_url")}


def main():
    cmd = sys.argv[1]
    a = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    try:
        r = {"state": cmd_state, "mr": cmd_mr, "review": cmd_review, "retry": cmd_retry}[cmd](a)
    except (ValueError, OSError, subprocess.TimeoutExpired, KeyError) as e:
        r = {"error": str(e)[:300]}
    print(json.dumps(r, ensure_ascii=False))


if __name__ == "__main__":
    main()
