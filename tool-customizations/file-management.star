# Present only literal, unambiguous invocations. Raw commands and output remain
# available through the ordinary tool details.
def powershell(ctx, app):
    aliases = {
        "move-item":"move", "mi":"move", "move":"move", "mv":"move",
        "copy-item":"copy", "cpi":"copy", "copy":"copy", "cp":"copy",
        "remove-item":"remove", "ri":"remove", "del":"remove", "erase":"remove", "rd":"remove", "rm":"remove", "rmdir":"remove",
        "rename-item":"rename", "rni":"rename", "ren":"rename",
        "new-item":"new", "ni":"new", "mkdir":"mkdir", "md":"mkdir",
    }
    kind = aliases[app]
    result = {"icon":"folder"}
    argv = (ctx["args"] or {}).get("argv") or []
    if not argv:
        if ctx["facts"].get("partial"):
            result["hint"] = app
        return result
    positional = []
    named = {}
    switches = {"-force":True, "-recurse":kind in ["copy", "remove"], "-verbose":True}
    parameters = {"-path":"path", "-literalpath":"path"}
    if kind in ["move", "copy"]:
        parameters["-destination"] = "destination"
    if kind == "rename":
        parameters["-newname"] = "destination"
    if kind == "new":
        parameters["-itemtype"] = "type"
    waiting = ""
    for arg in argv[1:]:
        lower = arg.lower()
        if waiting:
            if arg.startswith("-") or waiting in named:
                return result
            named[waiting] = arg
            waiting = ""
        elif lower in switches and switches[lower]:
            pass
        elif lower in parameters:
            waiting = parameters[lower]
        elif arg.startswith("-") or any([c in arg for c in [",", "*", "?", "@", "[", "]"]]):
            return result
        else:
            positional.append(arg)
    if waiting or any([any([c in v for c in [",", "*", "?", "@", "[", "]"]]) for v in named.values()]):
        return result
    if "type" in named and kind != "new" or "destination" in named and kind not in ["move", "copy", "rename"]:
        return result
    if "path" in named and positional:
        return result
    source = named.get("path", positional[0] if positional else "")
    rest = positional[1:] if positional else []
    destination = named.get("destination", rest[0] if rest else "")
    if not source or len(rest) > 1 or "destination" in named and rest:
        return result
    if kind in ["move", "copy", "rename"]:
        if not destination:
            return result
    elif rest:
        return result
    verbs = {
        "move":["Moving", "Moved", "Move"], "copy":["Copying", "Copied", "Copy"],
        "remove":["Removing", "Removed", "Removal"], "rename":["Renaming", "Renamed", "Rename"],
        "mkdir":["Creating directory", "Created directory", "Directory creation"],
    }
    if kind == "new":
        item = named.get("type", "").lower()
        if item not in ["file", "directory"]:
            return result
        verbs["new"] = ["Creating " + item, "Created " + item, item.capitalize() + " creation"]
    v = verbs[kind]
    state = ctx["state"]
    result["label"] = v[2] + " failed:" if state == "error" else v[2] + " not completed:" if state == "incomplete" else v[0] if state in ["pending", "running"] else v[1]
    result["hint"] = source + " → " + destination if destination else source
    return result

def render(ctx):
    facts = ctx["facts"]
    app = facts.get("executable", "")
    ps = ["move-item", "mi", "move", "copy-item", "cpi", "copy", "remove-item", "ri", "del", "erase", "rd", "rename-item", "rni", "ren", "new-item", "ni", "md"]
    ps_options = ["-force", "-recurse", "-path", "-literalpath", "-destination"]
    args = (ctx["args"] or {}).get("argv") or []
    if app in ps or app in ["mv", "cp", "rm", "rmdir", "mkdir"] and (ctx["name"] == "powershell" or any([x.lower() in ps_options for x in args[1:]])):
        return powershell(ctx, app)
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
