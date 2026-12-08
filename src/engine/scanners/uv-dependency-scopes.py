"""Identify locked packages that are reachable only from uv development groups."""

import json
from pathlib import Path
import re
import sys
import tomllib


def canonical(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def scope(package_list, manifest):
    roots = [
        package for package in package_list
        if set(package.get("source", {}).values()) == {"."}
        and set(package["source"]) & {"editable", "virtual"}
    ]
    if len(roots) != 1 or manifest.get("members"):
        return []
    root = roots[0]
    graph = {}
    for package in package_list:
        dependencies = [
            *package.get("dependencies", []),
            *(dep for group in package.get("optional-dependencies", {}).values() for dep in group),
        ]
        graph.setdefault(canonical(package["name"]), set()).update(canonical(dep["name"]) for dep in dependencies)

    def reachable(initial):
        found = set()
        waiting = list(initial)
        while waiting:
            name = waiting.pop()
            if name in found:
                continue
            found.add(name)
            waiting.extend(graph.get(name, ()))
        return found

    runtime = reachable([canonical(root["name"])])
    groups = root.get("dev-dependencies", {})
    extra_groups = manifest.get("dependency-groups", {})
    tooling = reachable(canonical(dep["name"]) for source in (groups, extra_groups)
                        for entries in source.values() for dep in entries)
    return sorted(tooling - runtime)


def inspect(file):
    with Path(file).open("rb") as stream:
        lock = tomllib.load(stream)
    if lock.get("version") != 1:
        return []
    return scope(lock.get("package", []), lock.get("manifest", {}))


print(json.dumps(inspect(sys.argv[1])))
