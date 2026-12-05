class Menu:
    def choice(self):
        return input()


class Results(Menu):
    def choice(self):
        return super().choice()


class Settings(Menu):
    def choice(self):
        return super().choice().strip()


def open_results():
    try:
        results = fetch_standings()
    except ValueError:
        return None
    results = fetch_races()
    return results


def open_reports():
    try:
        data = fetch_standings()
    except ValueError:
        record_failure()
    data = fetch_races(data)
    return data
