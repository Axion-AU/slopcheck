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


def inspect(root):
    candidates = []
    skipped = []
    for file in sorted(root.rglob("*.py")):
        path = file.relative_to(root).as_posix()
        try:
            module = ast.parse(file.read_bytes(), filename=path)
        except (OSError, SyntaxError, ValueError, RecursionError):
            skipped.append(path)
            continue
        for node in ast.walk(module):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                candidates.extend({**candidate, "path": path} for candidate in overwritten_results(node))
        for cls in module.body:
            if not isinstance(cls, ast.ClassDef) or cls.decorator_list or len(cls.bases) != 1 or cls.keywords:
                continue
            for method in cls.body:
                if forwarding_override(method):
                    candidates.append({
                        "kind": "redundant-override", "path": path, "line": method.lineno, "name": f"{cls.name}.{method.name}"
                    })
    return {"version": ".".join(map(str, sys.version_info[:3])), "candidates": candidates, "skipped": skipped}


print(json.dumps(inspect(Path(sys.argv[1]))))
