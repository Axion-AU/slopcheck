import sqlite3
import subprocess


def read_runtime_version() -> str:
    result = subprocess.run(["python3", "--version"], capture_output=True, text=True, check=True)
    return result.stdout.strip()


def fetch_order(conn: sqlite3.Connection, order_id: str):
    cursor = conn.cursor()
    cursor.execute("SELECT id, status FROM orders WHERE id = ?", (order_id,))
    return cursor.fetchone()
