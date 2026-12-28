# Package and count presentation. Unknown options leave the literal command
# visible; a semantic label never implies success before the native result.
def phase(ctx, active, done, noun):
    state = ctx["state"]
    return noun + " failed:" if state == "error" else noun + " not completed:" if state == "incomplete" else active if state in ["running", "pending"] else done

def count(ctx, argv):
    r = {"icon":"file"}
    if not argv:
        return {"icon":"file","hint":"wc"} if ctx["facts"].get("partial") else r
    modes = {"l":"lines","w":"words","c":"bytes","m":"characters","L":"maximum line length"}
    long_modes = {"--lines":"lines","--words":"words","--bytes":"bytes","--chars":"characters","--max-line-length":"maximum line length"}
    selected = []
    files = []
    options = True
    for arg in argv[1:]:
        if options and arg == "--":
            options = False
        elif options and arg in long_modes:
            selected.append(long_modes[arg])
        elif options and arg.startswith("-") and arg != "-":
            if len(arg) < 2 or not all([c in modes for c in arg[1:].elems()]):
                return r
            selected.extend([modes[c] for c in arg[1:].elems()])
        else:
            files.append(arg)
    what = ", ".join(selected) if selected else "lines, words and bytes"
    label = phase(ctx,"Counting","Counted","Count")
    return {"icon":"file","label":label + (" " + what + " in" if files else ""),"hint":", ".join(files) if files else what}

def packages(ctx, app, argv):
    r = {"icon":"tool"}
    if not argv:
        return {"icon":"tool","hint":app} if ctx["facts"].get("partial") else r
    options = ["-y","--yes","--assume-yes","-q","-qq","--quiet","--no-install-recommends","--reinstall","--cask","--formula","--force","--refresh","--installed","--all","--dry-run","--simulate","-s"]
    args = argv[1:]
    if any([x in ["--help","--version","-h","-V","--dry-run","--simulate","-s"] for x in args]):
        return r
    if app == "rpm":
        if not args:
            return r
        first = args[0]
        op = ""
        if first in ["--query","-q"] or first.startswith("-q") and all([c in "aiflpR" for c in first[2:].elems()]):
            op = "query"
        elif first in ["--install","-i"] or first.startswith("-i") and all([c in "vh" for c in first[2:].elems()]):
            op = "install"
        elif first in ["--upgrade","-U"] or first.startswith("-U") and all([c in "vh" for c in first[2:].elems()]):
            op = "upgrade"
        elif first in ["--erase","-e"]:
            op = "remove"
        args = args[1:]
        if first == "-qa" and not args or op == "query" and args == ["--all"]:
            return {"icon":"search","label":phase(ctx,"Listing","Listed","List"),"hint":"installed packages"}
    else:
        # Options with separate operands are deliberately not guessed.
        args = [x for x in args if x not in options]
        op = args[0] if args else ""
        args = args[1:]
    if any([x.startswith("-") for x in args]):
        return r
    verbs = {"install":["Installing","Installed","Install"],"reinstall":["Reinstalling","Reinstalled","Reinstall"],"upgrade":["Upgrading","Upgraded","Upgrade"],"dist-upgrade":["Upgrading","Upgraded","Upgrade"],"full-upgrade":["Upgrading","Upgraded","Upgrade"],"update":["Updating","Updated","Update"],"remove":["Removing","Removed","Remove"],"purge":["Purging","Purged","Purge"],"uninstall":["Uninstalling","Uninstalled","Uninstall"],"autoremove":["Removing","Removed","Remove"],"download":["Downloading","Downloaded","Download"],"search":["Searching for","Searched for","Search"],"query":["Querying","Queried","Query"],"info":["Inspecting","Inspected","Inspection"],"show":["Inspecting","Inspected","Inspection"],"list":["Listing","Listed","List"],"policy":["Checking","Checked","Check"],"clean":["Cleaning","Cleaned","Clean"],"makecache":["Refreshing","Refreshed","Refresh"]}
    if op not in verbs:
        return r
    if not args and op in ["install","reinstall","remove","purge","uninstall","download","search","query","info","show"]:
        return r
    names = ", ".join(args) if args else "package metadata" if op == "makecache" or op == "update" and app in ["apt","apt-get","brew"] else "package cache" if op == "clean" else "packages"
    icon = "search" if op in ["search","query","info","show","policy","list"] else "tool"
    v = verbs[op]
    return {"icon":icon,"label":phase(ctx,v[0],v[1],v[2]),"hint":names}

def render(ctx):
    facts = ctx["facts"]
    argv = (ctx["args"] or {}).get("argv") or []
    app = facts.get("executable", "")
    if app == "wc":
        return count(ctx, argv)
    if app in ["readlink","realpath"]:
        r = {"icon":"search"}
        if not argv:
            return {"icon":"search","hint":app} if facts.get("partial") else r
        paths = []
        options = True
        for arg in argv[1:]:
            if options and arg == "--":
                options = False
            elif options and (arg in ["--canonicalize","--canonicalize-existing","--canonicalize-missing","--no-newline","--quiet","--silent","--verbose","--zero","--logical","--physical","--no-symlinks"] or arg.startswith("-") and not arg.startswith("--") and len(arg) > 1 and all([c in "femnqsvzLP" for c in arg[1:].elems()])):
                pass
            elif options and arg.startswith("-"):
                return r
            else:
                paths.append(arg)
        return {"icon":"search","label":phase(ctx,"Resolving","Resolved","Path resolution"),"hint":", ".join(paths)} if paths else r
    return packages(ctx, app, argv)
