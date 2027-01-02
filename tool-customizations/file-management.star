# Present only literal, unambiguous invocations. Raw commands and output remain
# available through the ordinary tool details.
def render(ctx):
    facts = ctx["facts"]
    app = facts.get("executable", "")
    argv = facts.get("argv") or []
    result = {"icon": "folder"}
    if not argv:
        if facts.get("partial"):
            result["hint"] = app
        return result
    allowed = {
        "mv": ["-f", "-i", "-n", "-v", "--force", "--interactive", "--no-clobber", "--verbose"],
        "cp": ["-f", "-i", "-n", "-v", "-r", "-R", "-a", "--force", "--interactive", "--no-clobber", "--verbose", "--recursive", "--archive"],
        "mkdir": ["-p", "-v", "--parents", "--verbose"],
        "touch": ["-a", "-m", "-c", "--no-create"],
        "rm": ["-f", "-i", "-r", "-R", "-v", "-d", "--force", "--interactive", "--recursive", "--verbose", "--dir"],
        "rmdir": ["-p", "-v", "--parents", "--verbose", "--ignore-fail-on-non-empty"],
        "ln": ["-s", "-f", "-i", "-n", "-v", "--symbolic", "--force", "--interactive", "--no-dereference", "--verbose"],
    }
    paths = []
    symbolic = False
    options = True
    for arg in argv[1:]:
        if options and arg == "--":
            options = False
        elif options and arg.startswith("-") and arg != "-":
            valid = arg in allowed[app] or not arg.startswith("--") and all(["-" + c in allowed[app] for c in arg[1:].elems()])
            if not valid:
                return result
            if app == "ln" and (arg == "--symbolic" or not arg.startswith("--") and "s" in arg[1:]):
                symbolic = True
        else:
            paths.append(arg)
    if not paths or app in ["mv", "cp", "ln"] and len(paths) < 2:
        return result
    verbs = {
        "mv": ["Moving", "Moved", "Move"],
        "cp": ["Copying", "Copied", "Copy"],
        "mkdir": ["Creating directory", "Created directory", "Directory creation"],
        "touch": ["Touching", "Touched", "Touch"],
        "rm": ["Removing", "Removed", "Removal"],
        "rmdir": ["Removing directory", "Removed directory", "Directory removal"],
        "ln": ["Creating link", "Created link", "Link creation"],
    }
    v = verbs[app]
    if app == "ln" and symbolic:
        v = ["Creating symbolic link", "Created symbolic link", "Symbolic link creation"]
    state = ctx["state"]
    result["label"] = v[2] + " failed:" if state == "error" else v[2] + " not completed:" if state == "incomplete" else v[0] if state in ["pending", "running"] else v[1]
    result["hint"] = ", ".join(paths[:-1]) + " → " + paths[-1] if app in ["mv", "cp", "ln"] else ", ".join(paths)
    return result
