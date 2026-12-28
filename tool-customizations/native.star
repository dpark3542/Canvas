def render(ctx):
    facts = ctx["facts"]
    kind = facts["kind"]
    icons = {"read":"file", "search":"search", "list":"folder", "edit":"edit", "write":"edit", "sleep":"sleep"}
    result = {"icon": icons.get(kind, "tool")}
    if kind == "sleep":
        state = ctx["state"]
        result["label"] = "Sleep failed" if state == "error" else "Sleep not completed" if state == "incomplete" else ("Sleeping for" if facts["requestedSleep"] else "Sleeping") if state in ["running", "pending"] else "Sleep"
        result["hint"] = facts["requestedSleep"]
    return result
