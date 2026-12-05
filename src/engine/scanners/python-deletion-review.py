"""Find unchanged super() forwarding in Python files without importing them."""

import ast
import json
from pathlib import Path
import sys


def forwarding_override(method):
    if (
        not isinstance(method, ast.FunctionDef)
        or method.decorator_list
        or method.returns
        or method.name.startswith("__")
        or len(method.body) != 1
        or not isinstance(method.body[0], ast.Return)
    ):
        return False
    params = method.args
    if (
        not params.args
        or params.posonlyargs
        or params.vararg
        or params.kwonlyargs
        or params.kwarg
        or params.defaults
        or any(arg.annotation for arg in params.args)
    ):
        return False
    call = method.body[0].value
    return (
        isinstance(call, ast.Call)
        and isinstance(call.func, ast.Attribute)
        and call.func.attr == method.name
        and isinstance(call.func.value, ast.Call)
        and isinstance(call.func.value.func, ast.Name)
        and call.func.value.func.id == "super"
        and not call.func.value.args
        and not call.func.value.keywords
        and not call.keywords
        and len(call.args) == len(params.args) - 1
        and all(isinstance(arg, ast.Name) and arg.id == param.arg
                for arg, param in zip(call.args, params.args[1:]))
    )


def overwritten_results(function):
    for previous, following in zip(function.body, function.body[1:]):
        if (
            not isinstance(previous, ast.Try)
            or previous.orelse
            or previous.finalbody
            or not previous.handlers
            or not all(isinstance(handler.body[-1], (ast.Return, ast.Raise))
                       for handler in previous.handlers)
        ):
            continue
        earlier = previous.body[-1]
        if not all(
            isinstance(item, ast.Assign)
            and len(item.targets) == 1
            and isinstance(item.targets[0], ast.Name)
            and isinstance(item.value, ast.Call)
            for item in (earlier, following)
        ):
            continue
        name = earlier.targets[0].id
        if name == following.targets[0].id and not any(
            isinstance(node, ast.Name) and node.id == name for node in ast.walk(following.value)
        ):
            yield {"kind": "overwritten-result", "line": earlier.lineno,
                   "nextLine": following.lineno, "name": name}


def silent_except_blocks(function):
    for node in ast.walk(function):
        if isinstance(node, ast.ExceptHandler):
            if len(node.body) == 1 and isinstance(node.body[0], ast.Pass):
                if node.type is None or (isinstance(node.type, ast.Name) and node.type.id in ("Exception", "BaseException")):
                    yield {
                        "kind": "silent-catch-block",
                        "line": node.lineno,
                        "name": node.type.id if isinstance(node.type, ast.Name) else "bare-except",
                    }


def unused_private_functions(module):
    names_used = set()
    for node in ast.walk(module):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            names_used.add(node.id)
        elif isinstance(node, ast.Attribute):
            names_used.add(node.attr)
    all_list = set()
    for stmt in module.body:
        if isinstance(stmt, ast.Assign):
            for tgt in stmt.targets:
                if isinstance(tgt, ast.Name) and tgt.id == "__all__" and isinstance(stmt.value, (ast.List, ast.Tuple, ast.Set)):
                    for elt in stmt.value.elts:
                        if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                            all_list.add(elt.value)
    for stmt in module.body:
        if (
            isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
            and stmt.name.startswith("_")
            and not stmt.name.startswith("__")
            and not stmt.decorator_list
            and stmt.name not in names_used
            and stmt.name not in all_list
        ):
            yield {"kind": "unused-private-function", "line": stmt.lineno, "name": stmt.name}


def normalized_body_dump(fn):
    if len(fn.body) < 4:
        return None
    body_nodes = fn.body
    if isinstance(body_nodes[0], ast.Expr) and isinstance(body_nodes[0].value, ast.Constant) and isinstance(body_nodes[0].value.value, str):
        body_nodes = body_nodes[1:]
    if len(body_nodes) < 4:
        return None
    return json.dumps([fn.name, len(fn.args.args), [ast.dump(s, include_attributes=False) for s in body_nodes]])


def inspect(root):
    candidates = []
    skipped = []
    helper_dumps = {}
    for file in sorted(root.rglob("*.py")):
        path = file.relative_to(root).as_posix()
        try:
            module = ast.parse(file.read_bytes(), filename=path)
        except (OSError, SyntaxError, ValueError, RecursionError):
            skipped.append(path)
            continue
        for c in unused_private_functions(module):
            candidates.append({**c, "path": path})
        for stmt in module.body:
            if isinstance(stmt, ast.FunctionDef) and not stmt.decorator_list:
                dump = normalized_body_dump(stmt)
                if dump:
                    helper_dumps.setdefault(dump, []).append({"path": path, "line": stmt.lineno, "name": stmt.name})
        for node in ast.walk(module):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                candidates.extend({**candidate, "path": path} for candidate in overwritten_results(node))
                candidates.extend({**candidate, "path": path} for candidate in silent_except_blocks(node))
        for cls in module.body:
            if not isinstance(cls, ast.ClassDef) or cls.decorator_list or len(cls.bases) != 1 or cls.keywords:
                continue
            for method in cls.body:
                if forwarding_override(method):
                    candidates.append({
                        "kind": "redundant-override", "path": path, "line": method.lineno, "name": f"{cls.name}.{method.name}"
                    })
    for sites in helper_dumps.values():
        distinct_paths = {s["path"] for s in sites}
        if len(distinct_paths) >= 2:
            candidates.append({
                "kind": "duplicate-implementation",
                "path": sites[0]["path"],
                "line": sites[0]["line"],
                "name": sites[0]["name"],
                "related": [{"path": s["path"], "startLine": s["line"]} for s in sites[1:6]],
            })
    return {"version": ".".join(map(str, sys.version_info[:3])), "candidates": candidates, "skipped": skipped}


print(json.dumps(inspect(Path(sys.argv[1]))))
