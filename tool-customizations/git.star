# Git is always identified by the executable. Subcommand-specific labels
# are only descriptive; unknown aliases and arguments retain the raw title.
def phase(ctx, active, done, noun):
    state = ctx["state"]
    return noun + " failed:" if state == "error" else noun + " not completed:" if state == "incomplete" else active if state in ["running","pending"] else done

def invocation(argv):
    # Consume global options of known arity, never guessing the subcommand
    # after a global option whose argument shape is unknown.
    skip = False
    for i in range(1,len(argv)):
        arg = argv[i]
        if skip:
            skip = False
        elif arg in ["-C","-c","--git-dir","--work-tree","--namespace","--config-env"]:
            skip = True
        elif arg in ["--no-pager","-P","--paginate","-p","--bare","--no-optional-locks","--literal-pathspecs","--glob-pathspecs","--noglob-pathspecs","--icase-pathspecs"] or any([arg.startswith(x) for x in ["--git-dir=","--work-tree=","--namespace=","--config-env="]]):
            pass
        elif arg.startswith("-"):
            return []
        else:
            return argv[i:]
    return []

def render(ctx):
    f = ctx["facts"]
    argv = (ctx["args"] or {}).get("argv") or []
    r = {"icon":"git"}
    if f.get("kind") == "search":
        return {"icon":"search","label":phase(ctx,"Searching for","Searched for","Search").rstrip(":")}
    if f.get("git"):
        op = f["git"]
        r["output"] = "text" if f.get("transformed") else "git-" + op
        r["label"] = phase(ctx,"Checking Git status","Checked Git status","Git status").rstrip(":") if op == "status" else phase(ctx,"Viewing diff","Viewed diff","Git diff").rstrip(":")
        return r
    if f.get("partial"):
        r["hint"] = "Git"
        return r
    args = invocation(argv)
    if not args or any([x in ["--help","-h","--version"] for x in args]):
        return r
    op = args[0]
    operands = args[1:]
    actions = {
        "show":["Viewing Git object","Viewed Git object","Git object"],
        "log":["Viewing Git history","Viewed Git history","Git history"],
        "reflog":["Viewing Git reflog","Viewed Git reflog","Git reflog"],
        "shortlog":["Summarizing Git history","Summarized Git history","Git history summary"],
        "blame":["Viewing Git blame","Viewed Git blame","Git blame"],
        "rev-parse":["Resolving Git reference","Resolved Git reference","Git reference"],
        "rev-list":["Listing Git revisions","Listed Git revisions","Git revision list"],
        "ls-files":["Listing Git files","Listed Git files","Git file list"],
        "ls-tree":["Listing Git tree","Listed Git tree","Git tree"],
        "ls-remote":["Listing remote Git references","Listed remote Git references","Remote Git references"],
        "show-ref":["Listing Git references","Listed Git references","Git references"],
        "for-each-ref":["Listing Git references","Listed Git references","Git references"],
        "cat-file":["Inspecting Git object","Inspected Git object","Git object"],
        "describe":["Describing Git revision","Described Git revision","Git revision description"],
        "merge-base":["Finding Git merge base","Found Git merge base","Git merge base"],
        "check-ignore":["Checking Git ignore rules","Checked Git ignore rules","Git ignore check"],
        "check-attr":["Checking Git attributes","Checked Git attributes","Git attribute check"],
        "status":["Checking Git status","Checked Git status","Git status"],
        "diff":["Viewing diff","Viewed diff","Git diff"],
        "add":["Staging","Staged","Git stage"],
        "restore":["Restoring","Restored","Git restore"],
        "reset":["Resetting Git state","Reset Git state","Git reset"],
        "commit":["Committing","Committed","Git commit"],
        "fetch":["Fetching Git changes","Fetched Git changes","Git fetch"],
        "pull":["Pulling Git changes","Pulled Git changes","Git pull"],
        "push":["Pushing Git changes","Pushed Git changes","Git push"],
        "clone":["Cloning repository","Cloned repository","Git clone"],
        "switch":["Switching Git branch","Switched Git branch","Git switch"],
        "checkout":["Checking out","Checked out","Git checkout"],
        "merge":["Merging","Merged","Git merge"],
        "rebase":["Rebasing","Rebased","Git rebase"],
        "cherry-pick":["Cherry-picking","Cherry-picked","Git cherry-pick"],
        "revert":["Reverting","Reverted","Git revert"],
        "rm":["Removing tracked files","Removed tracked files","Git remove"],
        "mv":["Moving tracked files","Moved tracked files","Git move"],
        "init":["Initializing repository","Initialized repository","Git init"],
        "archive":["Archiving Git tree","Archived Git tree","Git archive"],
        "format-patch":["Formatting Git patches","Formatted Git patches","Git patch format"],
        "fsck":["Checking Git objects","Checked Git objects","Git object check"],
        "gc":["Cleaning Git objects","Cleaned Git objects","Git maintenance"],
        "repack":["Repacking Git objects","Repacked Git objects","Git repack"],
    }
    # Branch/tag/config/stash/remote/worktree/submodule can each read *or*
    # mutate depending on options; keep a neutral label unless proven.
    neutral = {"branch":"branches","tag":"tags","config":"configuration","stash":"stash","worktree":"worktrees","remote":"remotes","submodule":"submodules","bisect":"bisect","symbolic-ref":"symbolic references","clean":"clean","apply":"patch application","am":"patch application","maintenance":"maintenance","cherry":"cherry comparison"}
    if op in ["branch","tag","remote","worktree"] and (not operands or operands in [["-a"],["--list"],["-r"],["-v"],["list"],["--show-current"]]):
        return {"icon":"git","label":phase(ctx,"Listing Git " + neutral[op],"Listed Git " + neutral[op],"Git " + neutral[op]),"hint":" ".join(operands)}
    dry_run = "--dry-run" in operands or (op in ["add","rm","mv","push","fetch","clean"] and "-n" in operands)
    workflow = op in ["merge","rebase","cherry-pick","revert"] and any([x in ["--abort","--continue","--skip","--quit","--edit-todo","--no-commit"] for x in operands])
    if op in neutral or op in actions and (dry_run or workflow or (op == "reflog" and operands and operands[0] in ["expire","delete","drop","write"])):
        return {"icon":"git","label":ctx["phase"] + " Git " + op,"hint":" ".join(operands)}
    if op in actions:
        verbs = actions[op]
        return {"icon":"git","label":phase(ctx,verbs[0],verbs[1],verbs[2]),"hint":" ".join(operands)}
    return r
