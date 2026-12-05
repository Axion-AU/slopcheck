import sqlite3


def get_standings(db_path: str, season: str):
    conn = sqlite3.connect(db_path)
    try:
        cur = conn.cursor()
        # Parameterised query for fixture safety
        cur.execute("SELECT driver, points FROM standings WHERE season = ? ORDER BY points DESC", (season,))
        return cur.fetchall()
    finally:
        conn.close()


def main():
    rows = get_standings("data.db", "2026")
    for driver, pts in rows:
        print(f"{driver}: {pts}")


if __name__ == "__main__":
    main()
