# Shell parsing and identity are supplied as facts; this file alone selects
# the presentation for recognized commands.
def render(ctx):
    f = ctx["facts"]
    a = ctx["args"] or {}
    argv = a.get("argv") or []
    literal = f.get("argv") or []
    app = f.get("executable", "")
    if not app and len(argv):
        app = argv[0].replace("\\", "/").split("/")[-1].lower()
    first = argv[1] if len(argv) > 1 else ""
    second = argv[2] if len(argv) > 2 else ""
    kind = f["kind"]
    state = ctx["state"]
    working = state in ["pending","running"]
    r = {}
    # Known output grammar, independent of the headline.
    if not f.get("compoundRead"):
        if app == "nl":
            r["output"] = "numbered-lines"
        elif app in ["rg","grep"]:
            r["output"] = "search-results"
        elif app == "jq":
            r["output"] = "json"
    if f.get("git"):
        r["output"] = "git-" + f["git"]
    if f.get("transformed") and r.get("output"):
        r["output"] = "text"
    # Log format only for literal invocations and non-JSON options.
    if literal and not any([x in ["--help","--version","--format=json","--format","--report"] or x.startswith("--message-format") or x.startswith("--error-format") or x.startswith("--report=") for x in literal[1:]]):
        op = literal[1] if len(literal) > 1 else ""
        if app == "cargo" and op in ["build","check","test","clippy","doc","bench","install","update","fetch","clean"]:
            r["log"] = "cargo"
        elif app == "rustc":
            r["log"] = "rustc"
        elif f.get("compiler") == "cpp" and not app.startswith("cl-") and not app.startswith("clang-cl") and app != "cl":
            r["log"] = "compiler"
        else:
            pip = literal[1:] if app.startswith("pip") and (app == "pip" or app[3:4] == "3") else literal[3:] if a.get("python") and literal[1:3] == ["-m","pip"] else []
            if pip and pip[0] in ["install","uninstall","download","wheel","check","show","list","freeze"]:
                r["log"] = "pip"
    if a.get("inlinePython"):
        r["input"] = "python"
    elif a.get("inlineNode"):
        r["input"] = "javascript"
    if f.get("sleep"):
        label = "Sleep failed" if state == "error" else "Sleep not completed" if state == "incomplete" else ("Sleeping for" if f["requestedSleep"] else "Sleeping") if working else "Sleep"
        r.update({"icon":"sleep","label":label,"hint":f["requestedSleep"]})
        return r
    if kind in ["read","edit","list","search"]:
        r["icon"] = {"read":"file","edit":"edit","list":"folder","search":"search"}[kind]
        if kind == "search":
            r["label"] = "Search failed" if state == "error" else "Search not completed" if state == "incomplete" else "Searching for" if working else "Searched for"
        return r
    operation = f.get("inspection")
    if operation in ["status","diff"]:
        r["icon"] = "git"
        labels = ["Checking Git status","Checked Git status","Git status"] if operation == "status" else ["Viewing diff","Viewed diff","Git diff"]
        r["label"] = labels[2] + " failed" if state == "error" else labels[2] + " not completed" if state == "incomplete" else labels[0] if working else labels[1]
        return r
    icon = ""
    if a.get("python"):
        icon = "python"
    elif a.get("sqlite"):
        icon = "sqlite"
    elif app == "git":
        icon = "git"
    elif app in ["node","nodejs"]:
        icon = "node"
    elif app in ["java","javac","jshell","jar","javap","javadoc"]:
        icon = "java"
    elif app in ["npm","npx"] or app == "corepack" and first in ["npm","npx"]:
        icon = "npm"
    elif f.get("compiler"):
        icon = f["compiler"]
    elif f.get("partial"):
        if app in ["rg","grep","which","whereis","locate","plocate","mlocate","fd","fdfind","get-command"]:
            icon = "search"
        elif app in ["ls","dir","get-childitem","gci"]:
            icon = "folder"
        elif app in ["cat","nl","head","tail","get-content"]:
            icon = "file"
        elif app in ["sleep","start-sleep"]:
            icon = "sleep"
    if icon:
        r["icon"] = icon
    if f.get("partial") and icon == "search":
        r["label"] = "Search failed" if state == "error" else "Search not completed" if state == "incomplete" else "Searching" if working else "Searched"
        r["hint"] = ""
        return r
    hint = ""
    compile_phase = False
    if a.get("python"):
        hint = "Python module " + a["pythonModule"] if a.get("pythonModule") else "Python script " + a["pythonScript"] if a.get("pythonScript") else "Python"
    elif a.get("sqlite"):
        hint = "SQLite on " + a["sqliteDatabase"] if a.get("sqliteDatabase") else "SQLite"
    elif not any([x in ["--help","--version","-h","-V"] for x in argv[1:]]):
        if app in ["java","javac"] and a.get("javaTarget"):
            hint = a["javaTarget"]
            compile_phase = app == "javac"
        elif app == "jshell" and not first.startswith("-") and first.endswith(".jsh"):
            hint = "JShell script " + first
        elif app == "cargo":
            hint = {"test":"Rust tests","build":"Rust build","check":"Rust checks","clippy":"Clippy lint checks","fmt":"Rust formatter","run":"Rust program"}.get(first,"")
        elif app == "npm":
            hint = "npm script: " + second if first == "run" and second and not second.startswith("-") else {"ci":"npm clean install","install":"npm dependency install"}.get(first,"")
        elif app in ["node","nodejs"]:
            hint = "JavaScript" if a.get("inlineNode") or first in ["-e","--eval","-p","--print"] and second else "Node.js script " + first if not first.startswith("-") and any([first.endswith(x) for x in [".js",".mjs",".cjs"]]) else ""
        elif first and not first.startswith("-") and not any([x in ["-E","-M","-MM","-fsyntax-only","/E","/EP","/P","/Zs"] for x in argv]):
            if app == "rustc" and first.endswith(".rs") or f.get("compiler") == "cpp" and any([first.endswith(x) for x in [".cpp",".cc",".cxx"]]):
                hint = first
                compile_phase = True
    if hint:
        r["hint"] = hint
        r["label"] = ("Compilation failed:" if state == "error" else "Compilation not completed:" if state == "incomplete" else "Compiling" if working else "Compiled") if compile_phase else ctx["phase"] + (":" if state in ["error","incomplete"] else "")
    elif f.get("partial") and icon:
        r["hint"] = {"python":"Python","sqlite":"SQLite","git":"Git","node":"Node.js","npm":"npm","rust":"Rust","cpp":"C++","java":"Java"}.get(icon, app)
    return r
